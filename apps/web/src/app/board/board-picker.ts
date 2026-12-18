import { ChangeDetectionStrategy, Component, DestroyRef, inject, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { NonNullableFormBuilder, ReactiveFormsModule } from "@angular/forms";
import { NgIcon, provideIcons } from "@ng-icons/core";
import { lucideCheck, lucideChevronDown, lucideLayoutDashboard, lucidePencil, lucidePlus, lucideTrash2 } from "@ng-icons/lucide";
import { BoardName } from "@orca/protocol";
import { apiErrorMessage } from "../api/error-message";
import { visibleError, zodValidator } from "../auth/zod-validator";
import { t } from "../i18n/i18n";
import { Dialog } from "../ui/dialog";
import { Dropdown } from "../ui/dropdown";
import { FormField } from "../ui/form-field";
import { BoardList } from "./board-list";

/** What the name dialog does. */
type NameDialog = { readonly mode: "create" } | { readonly mode: "rename"; readonly boardId: string };

/**
 * Switcher for the project's boards: shows the open board and lets you switch, create, rename and delete boards.
 * Deleting asks first; the last board cannot be deleted.
 */
@Component({
  selector: "orca-board-picker",
  imports: [Dropdown, Dialog, FormField, ReactiveFormsModule, NgIcon],
  providers: [provideIcons({ lucideCheck, lucideChevronDown, lucideLayoutDashboard, lucidePencil, lucidePlus, lucideTrash2 })],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <orca-dropdown class="picker" [label]="t('board.picker.label')" testId="board-picker">
      <span trigger class="trigger">
        <ng-icon name="lucideLayoutDashboard" aria-hidden="true" />
        <span class="name" data-testid="board-picker-current">{{ list.current()?.name ?? "…" }}</span>
        <ng-icon name="lucideChevronDown" aria-hidden="true" />
      </span>
      <p class="heading">{{ t("board.picker.heading") }}</p>
      @for (board of list.boards(); track board.id) {
        <button
          type="button"
          role="menuitemradio"
          class="menu-item"
          [attr.aria-checked]="board.id === list.currentId()"
          data-testid="board-picker-item"
          (click)="list.open(board.id)"
        >
          <span class="check">
            @if (board.id === list.currentId()) {
              <ng-icon name="lucideCheck" aria-hidden="true" />
            }
          </span>
          <span class="grow">{{ board.name }}</span>
          <span class="count">{{ board.elementCount }}</span>
        </button>
      }
      <hr class="menu-sep" />
      <button type="button" role="menuitem" class="menu-item" data-testid="board-new" (click)="openCreate()">
        <ng-icon name="lucidePlus" aria-hidden="true" />
        <span class="grow">{{ t("board.picker.create") }}</span>
      </button>
      @if (list.current(); as current) {
        <button type="button" role="menuitem" class="menu-item" data-testid="board-rename" (click)="openRename(current.id, current.name)">
          <ng-icon name="lucidePencil" aria-hidden="true" />
          <span class="grow">{{ t("board.picker.rename") }}</span>
        </button>
        @if (list.boards().length > 1) {
          <button type="button" role="menuitem" class="menu-item danger" data-testid="board-delete" (click)="openDelete(current.id, current.name)">
            <ng-icon name="lucideTrash2" aria-hidden="true" />
            <span class="grow">{{ t("board.picker.delete") }}</span>
          </button>
        }
      }
    </orca-dropdown>

    @if (nameDialog(); as dialog) {
      <orca-dialog [heading]="dialog.mode === 'create' ? t('board.picker.createHeading') : t('board.picker.renameHeading')" (closed)="nameDialog.set(null)">
        <form class="form" [formGroup]="form" (ngSubmit)="submitName(dialog)" novalidate>
          <orca-form-field [label]="t('board.picker.name')" inputId="board-name" [error]="fieldError()">
            <input id="board-name" formControlName="name" autocomplete="off" data-testid="board-name-input" />
          </orca-form-field>
          @if (actionError(); as message) {
            <p class="field-error" role="alert">{{ message }}</p>
          }
          <div class="inline-actions actions">
            <button type="button" (click)="nameDialog.set(null)">{{ t("board.picker.cancel") }}</button>
            <button type="submit" class="btn btn-primary" [disabled]="busy()" data-testid="board-name-submit">
              {{ dialog.mode === "create" ? t("board.picker.createSubmit") : t("board.picker.renameSubmit") }}
            </button>
          </div>
        </form>
      </orca-dialog>
    }

    @if (deleteTarget(); as target) {
      <orca-dialog [heading]="t('board.picker.deleteHeading')" (closed)="deleteTarget.set(null)">
        <p>{{ t("board.picker.deleteBody", { name: target.name }) }}</p>
        @if (actionError(); as message) {
          <p class="field-error" role="alert">{{ message }}</p>
        }
        <div class="inline-actions actions">
          <button type="button" class="btn btn-ghost" (click)="deleteTarget.set(null)">{{ t("board.picker.cancel") }}</button>
          <button type="button" class="btn btn-destructive" [disabled]="busy()" data-testid="board-delete-confirm" (click)="confirmDelete(target.id)">
            {{ t("board.picker.deleteConfirm") }}
          </button>
        </div>
      </orca-dialog>
    }
  `,
  styles: `
    :host {
      display: block;
    }
    .picker {
      /* The dropdown is made for the dark sidebar; on the board it uses the light colors. */
      --sidebar-hover: var(--muted);
      --sidebar-ring: var(--ring);
      border: var(--border-width) solid var(--border);
      border-radius: var(--control-radius);
      background: var(--card);
      box-shadow: var(--shadow-sm);
    }
    .trigger {
      display: flex;
      align-items: center;
      gap: calc(var(--spacing) * 1.5);
      min-inline-size: 0;
      font-size: var(--text-sm);
      font-weight: 600;
    }
    .name {
      max-inline-size: 14rem;
      overflow: hidden;
      white-space: nowrap;
      text-overflow: ellipsis;
    }
    .heading {
      margin: 0;
      padding: calc(var(--spacing) * 1) calc(var(--spacing) * 2.5);
      color: var(--muted-foreground);
      font-size: var(--text-xs);
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
    .menu-item {
      display: flex;
      align-items: center;
      gap: calc(var(--spacing) * 2.5);
      inline-size: 100%;
      min-block-size: 2.125rem;
      padding: calc(var(--spacing) * 1.5) calc(var(--spacing) * 2.5);
      border: 0;
      border-radius: calc(var(--radius) * 0.7);
      background: transparent;
      color: var(--popover-foreground);
      font: inherit;
      font-size: var(--text-sm);
      text-align: start;
      cursor: pointer;
    }
    .menu-item:hover,
    .menu-item:focus-visible {
      background: var(--accent);
      color: var(--accent-foreground);
      outline: none;
    }
    .menu-item.danger {
      color: var(--destructive);
    }
    .check {
      display: inline-grid;
      place-items: center;
      inline-size: 1rem;
    }
    .grow {
      flex: 1;
      min-inline-size: 0;
      overflow: hidden;
      white-space: nowrap;
      text-overflow: ellipsis;
    }
    .count {
      color: var(--muted-foreground);
      font-size: var(--text-xs);
      font-variant-numeric: tabular-nums;
    }
    .menu-sep {
      inline-size: 100%;
      margin: calc(var(--spacing) * 1) 0;
      border: 0;
      border-block-start: var(--border-width) solid var(--border);
    }
    .actions {
      justify-content: flex-end;
    }
  `,
})
export class BoardPicker {
  protected readonly t = t;
  protected readonly list = inject(BoardList);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly nameDialog = signal<NameDialog | null>(null);
  protected readonly deleteTarget = signal<{ readonly id: string; readonly name: string } | null>(null);
  protected readonly busy = signal(false);
  protected readonly actionError = signal<string | null>(null);
  protected readonly form = inject(NonNullableFormBuilder).group({ name: ["", zodValidator(BoardName)] });

  protected fieldError(): string | null {
    return visibleError(this.form.controls.name);
  }

  protected openCreate(): void {
    this.form.reset({ name: "" });
    this.actionError.set(null);
    this.nameDialog.set({ mode: "create" });
  }

  protected openRename(boardId: string, name: string): void {
    this.form.reset({ name });
    this.actionError.set(null);
    this.nameDialog.set({ mode: "rename", boardId });
  }

  protected openDelete(id: string, name: string): void {
    this.actionError.set(null);
    this.deleteTarget.set({ id, name });
  }

  protected submitName(dialog: NameDialog): void {
    this.form.markAllAsTouched();
    if (this.form.invalid || this.busy()) {
      return;
    }
    const name = this.form.getRawValue().name.trim();
    this.busy.set(true);
    this.actionError.set(null);
    const request = dialog.mode === "create" ? this.list.create(name) : this.list.rename(dialog.boardId, name);
    request.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: () => {
        this.busy.set(false);
        this.nameDialog.set(null);
      },
      error: (error: unknown) => {
        this.busy.set(false);
        this.actionError.set(apiErrorMessage(error, t("board.picker.saveFailed")));
      },
    });
  }

  protected confirmDelete(boardId: string): void {
    if (this.busy()) {
      return;
    }
    this.busy.set(true);
    this.actionError.set(null);
    this.list
      .remove(boardId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.busy.set(false);
          this.deleteTarget.set(null);
        },
        error: (error: unknown) => {
          this.busy.set(false);
          this.actionError.set(apiErrorMessage(error, t("board.picker.deleteFailed")));
        },
      });
  }
}
