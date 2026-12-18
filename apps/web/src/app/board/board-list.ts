import { computed, DestroyRef, inject, Injectable, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import type { BoardInfo } from "@orca/protocol";
import { filter, type Observable, tap } from "rxjs";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";
import { t } from "../i18n/i18n";
import { ProjectStream } from "../realtime/project-stream";
import { BoardStore } from "./board-store";

/** Key in `localStorage` under which the browser remembers the last opened board of a project. */
const STORAGE_PREFIX = "orca.board.";

/**
 * The boards of a project and which one is open. The list follows `boardsChanged` live (others create, rename or
 * delete boards); the open board is remembered per project and browser. If it disappears, the first board opens.
 */
@Injectable()
export class BoardList {
  private readonly api = inject(ApiClient);
  private readonly stream = inject(ProjectStream);
  private readonly store = inject(BoardStore);
  private readonly destroyRef = inject(DestroyRef);

  private workspaceId = "";
  private projectId = "";

  readonly boards = signal<readonly BoardInfo[]>([]);
  readonly currentId = signal<string | null>(null);
  readonly error = signal<string | null>(null);
  readonly current = computed(() => this.boards().find((board) => board.id === this.currentId()));

  start(workspaceId: string, projectId: string): void {
    this.workspaceId = workspaceId;
    this.projectId = projectId;
    this.stream.events
      .pipe(
        filter((event) => event.projectId === projectId && (event.type === "boardsChanged" || event.type === "boardChanged")),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((event) => {
        // Element counts change with every board change; only refresh them when another board changed.
        if (event.type === "boardsChanged" || (event.type === "boardChanged" && event.boardId !== this.currentId())) {
          this.reload();
        }
      });
    this.reload();
  }

  reload(): void {
    this.api
      .listBoards(this.workspaceId, this.projectId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: ({ boards }) => {
          this.boards.set(boards);
          this.error.set(null);
          const current = this.currentId();
          if (current === null || !boards.some((board) => board.id === current)) {
            const remembered = this.remembered();
            this.select((boards.find((board) => board.id === remembered) ?? boards[0])?.id ?? null);
          }
        },
        error: (error: unknown) => {
          this.error.set(apiErrorMessage(error, t("board.picker.loadFailed")));
        },
      });
  }

  select(boardId: string | null): void {
    this.currentId.set(boardId);
    if (boardId !== null) {
      this.store.open(boardId);
      this.remember(boardId);
    }
  }

  create(name: string): Observable<BoardInfo> {
    return this.api.createBoard(this.workspaceId, this.projectId, { name }).pipe(
      tap((board) => {
        this.boards.update((list) => [...list.filter((entry) => entry.id !== board.id), board]);
        this.select(board.id);
      }),
    );
  }

  rename(boardId: string, name: string): Observable<BoardInfo> {
    return this.api.renameBoard(this.workspaceId, this.projectId, boardId, { name }).pipe(
      tap((board) => {
        this.boards.update((list) => list.map((entry) => (entry.id === board.id ? board : entry)));
      }),
    );
  }

  remove(boardId: string): Observable<void> {
    return this.api.deleteBoard(this.workspaceId, this.projectId, boardId).pipe(
      tap(() => {
        const rest = this.boards().filter((entry) => entry.id !== boardId);
        this.boards.set(rest);
        if (this.currentId() === boardId) {
          this.select(rest[0]?.id ?? null);
        }
      }),
    );
  }

  private remembered(): string | null {
    try {
      return typeof localStorage === "undefined" ? null : localStorage.getItem(STORAGE_PREFIX + this.projectId);
    } catch {
      return null;
    }
  }

  private remember(boardId: string): void {
    try {
      if (typeof localStorage !== "undefined") {
        localStorage.setItem(STORAGE_PREFIX + this.projectId, boardId);
      }
    } catch {
      // Private mode or full storage: the board simply is not remembered.
    }
  }
}
