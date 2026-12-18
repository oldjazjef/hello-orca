import { computed, DestroyRef, inject, Injectable, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import type { BoardSummary } from "@orca/protocol";
import { filter, type Observable, tap } from "rxjs";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";
import { t } from "../i18n/i18n";
import { ProjectStream } from "../realtime/project-stream";

/** Key in `localStorage` under which the last opened board of a project is kept. */
export function lastBoardKey(projectId: string): string {
  return `orca.board.last.${projectId}`;
}

function storage(): Storage | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

/**
 * The boards of a project and which one is open (per board view). The choice is remembered per browser; if the
 * open board is deleted (also by someone else), the view switches to the first board. Reloads on `boardsChanged`.
 */
@Injectable()
export class BoardList {
  private readonly api = inject(ApiClient);
  private readonly stream = inject(ProjectStream);
  private readonly destroyRef = inject(DestroyRef);
  private workspaceId = "";
  private projectId = "";

  readonly boards = signal<readonly BoardSummary[]>([]);
  readonly currentId = signal<string | null>(null);
  readonly error = signal<string | null>(null);
  readonly current = computed(() => this.boards().find((board) => board.id === this.currentId()));

  start(workspaceId: string, projectId: string): void {
    this.workspaceId = workspaceId;
    this.projectId = projectId;
    const release = this.stream.follow(projectId);
    this.destroyRef.onDestroy(release);
    this.stream.events
      .pipe(
        filter((event) => event.projectId === projectId && event.type === "boardsChanged"),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe(() => {
        this.reload();
      });
    this.reload();
  }

  /** Opens a board and remembers it for the project. */
  open(boardId: string): void {
    this.currentId.set(boardId);
    storage()?.setItem(lastBoardKey(this.projectId), boardId);
  }

  create(name: string): Observable<BoardSummary> {
    return this.api.createBoard(this.workspaceId, this.projectId, { name }).pipe(
      tap((board) => {
        this.upsert(board);
        this.open(board.id);
      }),
    );
  }

  rename(boardId: string, name: string): Observable<BoardSummary> {
    return this.api.renameBoard(this.workspaceId, this.projectId, boardId, { name }).pipe(
      tap((board) => {
        this.upsert(board);
      }),
    );
  }

  remove(boardId: string): Observable<void> {
    return this.api.deleteBoard(this.workspaceId, this.projectId, boardId).pipe(
      tap(() => {
        this.boards.update((current) => current.filter((board) => board.id !== boardId));
        this.ensureCurrent();
      }),
    );
  }

  private reload(): void {
    this.api
      .listBoards(this.workspaceId, this.projectId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (response) => {
          this.boards.set(response.boards);
          this.error.set(null);
          this.ensureCurrent();
        },
        error: (error: unknown) => {
          this.error.set(apiErrorMessage(error, t("board.store.loadFailed")));
        },
      });
  }

  /** Keeps the open board if it still exists; otherwise the remembered one or the first. */
  private ensureCurrent(): void {
    const boards = this.boards();
    if (boards.length === 0 || boards.some((board) => board.id === this.currentId())) {
      return;
    }
    const remembered = storage()?.getItem(lastBoardKey(this.projectId));
    const next = boards.find((board) => board.id === remembered) ?? boards[0];
    if (next !== undefined) {
      this.currentId.set(next.id);
    }
  }

  private upsert(board: BoardSummary): void {
    this.boards.update((current) => {
      const index = current.findIndex((existing) => existing.id === board.id);
      return index === -1 ? [...current, board] : current.map((existing) => (existing.id === board.id ? board : existing));
    });
  }
}
