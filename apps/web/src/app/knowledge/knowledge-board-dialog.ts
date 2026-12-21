import { ChangeDetectionStrategy, Component, DestroyRef, inject, input, type OnInit, output, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { type BoardSummary, type KnowledgeEntry, unionBounds } from "@orca/protocol";
import { switchMap } from "rxjs";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";
import { t } from "../i18n/i18n";
import { Dialog } from "../ui/dialog";
import { Toasts } from "../ui/toasts";

/** Space between the existing content of a board and a new card. */
const GAP = 48;

/** "Place on board": choose a board of the project; a knowledge card with the entry is added to the right of what is there. */
@Component({
  selector: "orca-knowledge-board-dialog",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Dialog],
  template: `
    <orca-dialog [heading]="t('knowledge.board.heading')" (closed)="closed.emit()">
      <form class="form" (submit)="$event.preventDefault(); place()" data-testid="board-dialog">
        <p class="hint">{{ t("knowledge.board.description", { title: entry().title }) }}</p>
        @if (boards(); as list) {
          <label>
            {{ t("knowledge.board.choose") }}
            <select (change)="onChoose($event)" data-testid="board-choose">
              @for (board of list; track board.id) {
                <option [value]="board.id" [selected]="board.id === boardId()">{{ board.name }} ({{ board.elementCount }})</option>
              }
            </select>
          </label>
        } @else if (error() === null) {
          <p class="hint" role="status">{{ t("knowledge.list.loading") }}</p>
        }
        @if (error(); as message) {
          <p class="field-error" role="alert" data-testid="board-dialog-error">{{ message }}</p>
        }
        <div class="inline-actions">
          <button type="submit" class="btn btn-primary" [disabled]="busy() || boardId() === ''" data-testid="board-place">{{ busy() ? t("knowledge.board.placing") : t("knowledge.board.place") }}</button>
          <button type="button" class="btn btn-ghost" (click)="closed.emit()">{{ t("knowledge.form.cancel") }}</button>
        </div>
      </form>
    </orca-dialog>
  `,
  styles: `
    .form {
      display: grid;
      gap: calc(var(--spacing) * 4);
    }
    label {
      display: grid;
      gap: calc(var(--spacing) * 1.5);
    }
  `,
})
export class KnowledgeBoardDialog implements OnInit {
  private readonly api = inject(ApiClient);
  private readonly toasts = inject(Toasts);
  private readonly destroyRef = inject(DestroyRef);

  readonly workspaceId = input.required<string>();
  readonly projectId = input.required<string>();
  readonly entry = input.required<Pick<KnowledgeEntry, "id" | "kind" | "title">>();
  readonly closed = output();
  readonly placed = output<string>();

  protected readonly t = t;
  protected readonly boards = signal<readonly BoardSummary[] | undefined>(undefined);
  protected readonly boardId = signal("");
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);

  ngOnInit(): void {
    this.api
      .listBoards(this.workspaceId(), this.projectId())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (response) => {
          this.boards.set(response.boards);
          this.boardId.set(response.boards[0]?.id ?? "");
        },
        error: (error: unknown) => {
          this.error.set(apiErrorMessage(error, t("knowledge.board.loadFailed")));
        },
      });
  }

  protected onChoose(event: Event): void {
    const target = event.target;
    this.boardId.set(target instanceof HTMLSelectElement ? target.value : "");
  }

  protected place(): void {
    const boardId = this.boardId();
    if (boardId === "") {
      return;
    }
    const entry = this.entry();
    this.busy.set(true);
    this.error.set(null);
    this.api
      .getBoard(this.workspaceId(), this.projectId(), boardId)
      .pipe(
        switchMap((board) => {
          const bounds = unionBounds(board.elements.filter((element) => element.data.kind !== "comment").map((element) => element.data));
          const at = bounds === undefined ? { x: 0, y: 0 } : { x: Math.round(bounds.x + bounds.w + GAP), y: Math.round(bounds.y) };
          return this.api.applyBoardOps(this.workspaceId(), this.projectId(), boardId, [
            { op: "create", element: { kind: "knowledge", x: at.x, y: at.y, w: 260, h: 84, entryId: entry.id, entryKind: entry.kind, title: entry.title.slice(0, 200) } },
          ]);
        }),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: () => {
          this.busy.set(false);
          const name = this.boards()?.find((board) => board.id === boardId)?.name ?? "";
          this.toasts.show(t("knowledge.board.placed", { board: name }), { label: t("knowledge.board.open"), commands: ["/w", this.workspaceId(), "p", this.projectId()], queryParams: { tab: "board", board: boardId } });
          this.placed.emit(boardId);
        },
        error: (error: unknown) => {
          this.busy.set(false);
          this.error.set(apiErrorMessage(error, t("knowledge.board.placeFailed")));
        },
      });
  }
}
