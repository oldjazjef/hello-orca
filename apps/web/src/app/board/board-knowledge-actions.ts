import { ChangeDetectionStrategy, Component, DestroyRef, inject, input, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { Router } from "@angular/router";
import { type BoardElement, KnowledgeKind } from "@orca/protocol";
import { apiErrorMessage } from "../api/error-message";
import { t } from "../i18n/i18n";
import { KnowledgeConnectorsApi } from "../knowledge/knowledge-connectors-api";
import { kindLabel } from "../knowledge/knowledge-labels";
import { Toasts } from "../ui/toasts";
import { BoardStore } from "./board-store";

/**
 * Actions next to the selected board element: a note or text can be saved as a knowledge entry (choosing the kind), a knowledge
 * card opens its entry in the Knowledge tab.
 */
@Component({
  selector: "orca-board-knowledge-actions",
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { "(pointerdown)": "$event.stopPropagation()", "(keydown)": "$event.stopPropagation()", "(dblclick)": "$event.stopPropagation()" },
  template: `
    @let data = element().data;
    @if (data.kind === "knowledge") {
      <button type="button" class="btn btn-sm" (click)="open(data.entryId)" data-testid="board-open-entry">{{ t("board.knowledge.open") }}</button>
    } @else if (data.kind === "note" || data.kind === "text") {
      @if (!picking()) {
        <button type="button" class="btn btn-sm" (click)="picking.set(true)" data-testid="board-save-knowledge">{{ t("board.knowledge.save") }}</button>
      } @else {
        <form class="pick" (submit)="$event.preventDefault(); save()" data-testid="board-save-knowledge-form">
          <label>
            {{ t("board.knowledge.kind") }}
            <select (change)="onKind($event)" data-testid="board-save-knowledge-kind">
              @for (option of kinds; track option) {
                <option [value]="option" [selected]="option === kind()">{{ label(option) }}</option>
              }
            </select>
          </label>
          <div class="row">
            <button type="submit" class="btn btn-sm btn-primary" [disabled]="busy()" data-testid="board-save-knowledge-submit">{{ busy() ? t("board.knowledge.saving") : t("board.knowledge.saveSubmit") }}</button>
            <button type="button" class="btn btn-sm btn-ghost" (click)="picking.set(false)">{{ t("knowledge.form.cancel") }}</button>
          </div>
        </form>
      }
      @if (error(); as message) {
        <p class="field-error" role="alert" data-testid="board-save-knowledge-error">{{ message }}</p>
      }
    }
  `,
  styles: `
    :host {
      position: absolute;
      z-index: 3;
      display: grid;
      gap: 4px;
      max-inline-size: 16rem;
    }
    .pick {
      display: grid;
      gap: 6px;
      padding: 8px;
      border: 1px solid var(--border);
      border-radius: var(--control-radius);
      background: var(--popover);
      box-shadow: var(--shadow-sm);
    }
    .pick label {
      display: grid;
      gap: 4px;
      font-size: var(--text-xs);
    }
    .row {
      display: flex;
      gap: 6px;
    }
    .btn {
      background: var(--card);
      box-shadow: var(--shadow-xs);
    }
    .btn-primary {
      background: var(--primary);
    }
    .field-error {
      margin: 0;
      padding: 4px 8px;
      border-radius: var(--control-radius);
      background: var(--danger-bg);
    }
  `,
})
export class BoardKnowledgeActions {
  private readonly store = inject(BoardStore);
  private readonly api = inject(KnowledgeConnectorsApi);
  private readonly router = inject(Router);
  private readonly toasts = inject(Toasts);
  private readonly destroyRef = inject(DestroyRef);

  readonly element = input.required<BoardElement>();

  protected readonly t = t;
  protected readonly kinds = KnowledgeKind.options;
  protected readonly kind = signal<KnowledgeKind>("fact");
  protected readonly picking = signal(false);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);

  protected label(kind: KnowledgeKind): string {
    return kindLabel(kind);
  }

  protected onKind(event: Event): void {
    const target = event.target;
    const parsed = KnowledgeKind.safeParse(target instanceof HTMLSelectElement ? target.value : "");
    if (parsed.success) {
      this.kind.set(parsed.data);
    }
  }

  /** Opens the entry in the Knowledge tab of the project. */
  protected open(entryId: string): void {
    const { workspaceId, projectId } = this.store.scope;
    void this.router.navigate(["/w", workspaceId, "p", projectId], { queryParams: { tab: "knowledge", view: null, entry: entryId } });
  }

  protected save(): void {
    const { workspaceId, projectId, boardId } = this.store.scope;
    this.busy.set(true);
    this.error.set(null);
    this.api
      .fromBoardElement(workspaceId, projectId, { boardId, elementId: this.element().id, kind: this.kind() })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (entry) => {
          this.busy.set(false);
          this.picking.set(false);
          this.toasts.show(entry.status === "proposed" ? t("board.knowledge.savedProposed") : t("board.knowledge.saved"), {
            label: t("board.knowledge.openSaved"),
            commands: ["/w", workspaceId, "p", projectId],
            queryParams: { tab: "knowledge", entry: entry.id },
          });
        },
        error: (error: unknown) => {
          this.busy.set(false);
          this.error.set(apiErrorMessage(error, t("board.knowledge.saveFailed")));
        },
      });
  }
}
