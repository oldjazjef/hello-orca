import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, HostListener, inject, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { NgIcon, provideIcons } from "@ng-icons/core";
import { lucideCheck, lucideChevronDown, lucideLayers, lucidePencil, lucidePlus, lucideTrash2 } from "@ng-icons/lucide";
import { BoardName, type BoardInfo } from "@orca/protocol";
import { apiErrorMessage } from "../api/error-message";
import { t } from "../i18n/i18n";
import { Dialog } from "../ui/dialog";
import { BoardList } from "./board-list";

/** What the picker's panel shows besides the list. */
type Mode = "list" | "create" | "rename";

/**
 * Picks the open board of a project and manages the boards: create, rename, delete. A button with the board's name
 * in the top left of the board; the panel lists all boards with their number of elements.
 */
@Component({
  selector: "orca-board-picker",
  imports: [NgIcon, Dialog],
  providers: [provideIcons({ lucideCheck, lucideChevronDown, lucideLayers, lucidePencil, lucidePlus, lucideTrash2 })],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <button
      type="button"
      class="btn btn-sm trigger"
      aria-haspopup="menu"
      [attr.aria-expanded]="open()"
      [attr.title]="t('board.picker.switch')"
      data-testid="board-picker"
      (click)="toggle()"
    >
      <ng-icon name="lucideLayers" aria-hidden="true" />
      <span class="name">{{ list.current()?.name ?? t("board.picker.label") }}</span>
      @if (list.boards().length > 1) {
        <span class="count">{{ list.boards().length }}</span>
      }
      <ng-icon name="lucideChevronDown" size="14" aria-hidden="true" />
    </button>

    @if (open()) {
      <div class="panel" role="menu" [attr.aria-label]="t('board.picker.label')" data-testid="board-picker-panel">
        <ul class="boards">
          @for (board of list.boards(); track board.id) {
            <li>
              <button
                type="button"
                role="menuitemradio"
                class="entry"
                [class.current]="board.id === list.currentId()"
                [attr.aria-checked]="board.id === list.currentId()"
                [attr.data-testid]="'board-entry'"
                (click)="pick(board)"
              >
                <span class="check">
                  @if (board.id === list.currentId()) {
                    <ng-icon name="lucideCheck" size="14" aria-hidden="true" />
                  }
                </span>
                <span class="entry-name">{{ board.name }}</span>
                <span class="entry-count">{{ t("board.picker.elements", { count: board.elementCount }) }}</span>
              </button>
            </li>
          }
        </ul>

        @switch (mode()) {
          @case ("create") {
            <form class="name-form" (submit)="submitCreate($event, createInput.value)">
              <input #createInput type="text" [attr.aria-label]="t('board.picker.newName')" [placeholder]="t('board.picker.newName')" maxlength="80" data-testid="board-new-name" />
              <div class="row">
                <button type="button" class="btn btn-sm btn-ghost" (click)="mode.set('list')">{{ t("board.picker.cancel") }}</button>
                <button type="submit" class="btn btn-sm btn-primary" [disabled]="busy()" data-testid="board-create">{{ t("board.picker.create") }}</button>
              </div>
            </form>
          }
          @case ("rename") {
            <form class="name-form" (submit)="submitRename($event, renameInput.value)">
              <input #renameInput type="text" [attr.aria-label]="t('board.picker.renameLabel')" [value]="list.current()?.name ?? ''" maxlength="80" data-testid="board-rename-name" />
              <div class="row">
                <button type="button" class="btn btn-sm btn-ghost" (click)="mode.set('list')">{{ t("board.picker.cancel") }}</button>
                <button type="submit" class="btn btn-sm btn-primary" [disabled]="busy()" data-testid="board-rename-save">{{ t("board.picker.save") }}</button>
              </div>
            </form>
          }
          @default {
            <div class="actions">
              <button type="button" role="menuitem" class="action" data-testid="board-new" (click)="startMode('create')">
                <ng-icon name="lucidePlus" size="16" aria-hidden="true" />{{ t("board.picker.newBoard") }}
              </button>
              @if (list.current(); as current) {
                <button type="button" role="menuitem" class="action" data-testid="board-rename" (click)="startMode('rename')">
                  <ng-icon name="lucidePencil" size="16" aria-hidden="true" />{{ t("board.picker.rename") }}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  class="action danger"
                  data-testid="board-delete"
                  [disabled]="list.boards().length <= 1"
                  [attr.title]="list.boards().length <= 1 ? t('board.picker.lastBoard') : null"
                  (click)="askDelete(current)"
                >
                  <ng-icon name="lucideTrash2" size="16" aria-hidden="true" />{{ t("board.picker.delete") }}
                </button>
              }
            </div>
          }
        }
        @if (error() ?? list.error(); as message) {
          <p class="error" role="alert">{{ message }}</p>
        }
      </div>
    }

    @if (deleting(); as target) {
      <orca-dialog [heading]="t('board.picker.deleteHeading')" (closed)="deleting.set(null)">
        <p>{{ t("board.picker.deleteConfirm", { name: target.name, count: target.elementCount }) }}</p>
        @if (error(); as message) {
          <p class="error" role="alert">{{ message }}</p>
        }
        <div class="save-bar">
          <button type="button" class="btn" (click)="deleting.set(null)">{{ t("board.picker.cancel") }}</button>
          <button type="button" class="btn btn-destructive" [disabled]="busy()" data-testid="board-delete-confirm" (click)="confirmDelete(target)">
            {{ t("board.picker.delete") }}
          </button>
        </div>
      </orca-dialog>
    }
  `,
  styles: `
    :host {
      position: relative;
      display: block;
    }
    .trigger {
      background: var(--card);
      max-inline-size: 16rem;
    }
    .name {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-weight: 600;
    }
    .count {
      padding-inline: calc(var(--spacing) * 1.5);
      border-radius: 999px;
      background: var(--muted);
      color: var(--muted-foreground);
      font-size: var(--text-xs);
      font-variant-numeric: tabular-nums;
    }
    .panel {
      position: absolute;
      z-index: 40;
      inset-block-start: calc(100% + var(--spacing));
      inset-inline-start: 0;
      inline-size: 18rem;
      display: grid;
      gap: calc(var(--spacing) * 1.5);
      padding: calc(var(--spacing) * 1.5);
      border: var(--border-width) solid var(--border);
      border-radius: var(--card-radius);
      background: var(--popover);
      color: var(--popover-foreground);
      box-shadow: var(--shadow-lg);
    }
    .boards {
      display: grid;
      gap: calc(var(--spacing) * 0.5);
      max-block-size: 18rem;
      overflow-y: auto;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .entry,
    .action {
      all: unset;
      box-sizing: border-box;
      display: flex;
      align-items: center;
      gap: calc(var(--spacing) * 2);
      inline-size: 100%;
      min-block-size: 2.25rem;
      padding: calc(var(--spacing) * 1.5) calc(var(--spacing) * 2);
      border-radius: var(--control-radius);
      cursor: pointer;
      font-size: var(--text-sm);
    }
    .entry:hover,
    .action:hover:not(:disabled) {
      background: var(--accent);
      color: var(--accent-foreground);
    }
    .entry:focus-visible,
    .action:focus-visible {
      outline: var(--focus-width) solid var(--ring);
    }
    .entry.current {
      font-weight: 600;
    }
    .check {
      display: inline-flex;
      inline-size: 1rem;
    }
    .entry-name {
      flex: 1;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .entry-count {
      color: var(--muted-foreground);
      font-size: var(--text-xs);
      white-space: nowrap;
    }
    .actions {
      display: grid;
      gap: calc(var(--spacing) * 0.5);
      padding-block-start: calc(var(--spacing) * 1.5);
      border-block-start: var(--border-width) solid var(--border);
    }
    .action:disabled {
      opacity: 0.5;
      cursor: not-allowed;
    }
    .action.danger {
      color: var(--danger-fg);
    }
    .name-form {
      display: grid;
      gap: calc(var(--spacing) * 2);
      padding-block-start: calc(var(--spacing) * 1.5);
      border-block-start: var(--border-width) solid var(--border);
    }
    .row {
      display: flex;
      justify-content: flex-end;
      gap: calc(var(--spacing) * 1);
    }
    .error {
      margin: 0;
      font-size: var(--text-sm);
    }
  `,
})
export class BoardPicker {
  protected readonly t = t;
  protected readonly list = inject(BoardList);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly open = signal(false);
  protected readonly mode = signal<Mode>("list");
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly deleting = signal<BoardInfo | null>(null);

  @HostListener("document:pointerdown", ["$event"])
  protected onOutside(event: PointerEvent): void {
    if (this.open() && event.target instanceof Node && !this.host.nativeElement.contains(event.target)) {
      this.close();
    }
  }

  @HostListener("keydown.escape")
  protected onEscape(): void {
    this.close();
  }

  protected toggle(): void {
    if (this.open()) {
      this.close();
    } else {
      this.open.set(true);
      this.list.reload();
    }
  }

  protected pick(board: BoardInfo): void {
    this.list.select(board.id);
    this.close();
  }

  protected startMode(mode: Mode): void {
    this.error.set(null);
    this.mode.set(mode);
    setTimeout(() => {
      this.host.nativeElement.querySelector<HTMLInputElement>(".name-form input")?.select();
    });
  }

  protected submitCreate(event: Event, value: string): void {
    event.preventDefault();
    const name = this.validName(value);
    if (name === undefined) {
      return;
    }
    this.busy.set(true);
    this.list
      .create(name)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.busy.set(false);
          this.close();
        },
        error: (error: unknown) => {
          this.busy.set(false);
          this.error.set(apiErrorMessage(error, t("board.picker.createFailed")));
        },
      });
  }

  protected submitRename(event: Event, value: string): void {
    event.preventDefault();
    const current = this.list.currentId();
    const name = this.validName(value);
    if (current === null || name === undefined) {
      return;
    }
    this.busy.set(true);
    this.list
      .rename(current, name)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.busy.set(false);
          this.mode.set("list");
        },
        error: (error: unknown) => {
          this.busy.set(false);
          this.error.set(apiErrorMessage(error, t("board.picker.renameFailed")));
        },
      });
  }

  protected askDelete(board: BoardInfo): void {
    this.error.set(null);
    this.close();
    this.deleting.set(board);
  }

  protected confirmDelete(board: BoardInfo): void {
    this.busy.set(true);
    this.list
      .remove(board.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.busy.set(false);
          this.deleting.set(null);
        },
        error: (error: unknown) => {
          this.busy.set(false);
          this.error.set(apiErrorMessage(error, t("board.picker.deleteFailed")));
        },
      });
  }

  private validName(value: string): string | undefined {
    const parsed = BoardName.safeParse(value);
    if (!parsed.success) {
      this.error.set(parsed.error.issues[0]?.message ?? t("board.picker.createFailed"));
      return undefined;
    }
    return parsed.data;
  }

  private close(): void {
    this.open.set(false);
    this.mode.set("list");
    this.error.set(null);
  }
}
