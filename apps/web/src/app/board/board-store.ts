import { computed, DestroyRef, inject, Injectable, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import {
  applyBoardPatch,
  BOARD_EVENTS_RECENT,
  type BoardElement,
  type BoardElementData,
  type BoardEvent,
  type BoardOp,
  type BoardPatch,
  type FileAuthor,
} from "@orca/protocol";
import { filter } from "rxjs";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";
import { AuthState } from "../auth/auth-state";
import { t } from "../i18n/i18n";
import { ProjectStream } from "../realtime/project-stream";

/** An action for undo/redo: the operations in both directions. */
interface HistoryEntry {
  readonly redo: readonly BoardOp[];
  readonly undo: readonly BoardOp[];
}

const HISTORY_MAX = 100;

/** The fields of a patch that are remembered for undo (without `z`). */
const PATCH_KEYS = ["x", "y", "w", "h", "text", "color", "fill", "size", "fontSize", "points", "shape", "resolved"] as const;

/**
 * State of a board in the browser: elements, version and history. Changes take effect immediately (optimistic) and go as
 * operations to the server; the response and changes by others (live via `boardChanged`) replace the local version.
 * Undo and redo apply to the own actions of this view.
 */
@Injectable()
export class BoardStore {
  private readonly api = inject(ApiClient);
  private readonly stream = inject(ProjectStream);
  private readonly auth = inject(AuthState);
  private readonly destroyRef = inject(DestroyRef);

  private workspaceId = "";
  private projectId = "";
  /** The board shown; empty until `show`. */
  private boardId = "";
  /** Incremented on every board switch; responses for an earlier board are discarded. */
  private generation = 0;
  /** Version up to which changes by others are loaded. */
  private syncedVersion = 0;
  private syncing = false;
  private syncAgain = false;
  private readonly undoStack: HistoryEntry[] = [];
  private readonly redoStack: HistoryEntry[] = [];

  private readonly elementMap = signal<ReadonlyMap<string, BoardElement>>(new Map());
  readonly events = signal<readonly BoardEvent[]>([]);
  readonly loading = signal(true);
  readonly error = signal<string | null>(null);
  /** Incremented on every change to the undo/redo history (for buttons). */
  private readonly historyTick = signal(0);

  /** All elements in drawing order (bottom first). */
  readonly elements = computed(() => [...this.elementMap().values()].sort((a, b) => a.z - b.z));
  readonly canUndo = computed(() => this.historyTick() >= 0 && this.undoStack.length > 0);
  readonly canRedo = computed(() => this.historyTick() >= 0 && this.redoStack.length > 0);

  get scope(): { readonly workspaceId: string; readonly projectId: string; readonly boardId: string } {
    return { workspaceId: this.workspaceId, projectId: this.projectId, boardId: this.boardId };
  }

  /** Follows the project's live changes; the board itself comes with `show`. */
  start(workspaceId: string, projectId: string): void {
    this.workspaceId = workspaceId;
    this.projectId = projectId;
    const release = this.stream.follow(projectId);
    this.destroyRef.onDestroy(release);
    this.stream.events
      .pipe(
        filter((event) => event.projectId === projectId && event.type === "boardChanged"),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((event) => {
        if (event.type === "boardChanged" && event.boardId === this.boardId && event.version > this.syncedVersion) {
          this.sync();
        }
      });
  }

  /** Shows a board (first time or switching): forgets the previous board, its history and undo. */
  show(boardId: string): void {
    if (boardId === this.boardId) {
      return;
    }
    this.boardId = boardId;
    this.generation += 1;
    this.syncedVersion = 0;
    this.syncing = false;
    this.syncAgain = false;
    this.undoStack.length = 0;
    this.redoStack.length = 0;
    this.historyTick.update((value) => value + 1);
    this.elementMap.set(new Map());
    this.events.set([]);
    this.error.set(null);
    this.loading.set(true);
    this.reload();
  }

  element(id: string): BoardElement | undefined {
    return this.elementMap().get(id);
  }

  /** Reloads the whole board (start, after errors). */
  reload(): void {
    if (this.boardId === "") {
      return;
    }
    const generation = this.generation;
    this.api
      .getBoard(this.workspaceId, this.projectId, this.boardId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (board) => {
          if (generation !== this.generation) {
            return;
          }
          this.syncedVersion = board.version;
          this.elementMap.set(new Map(board.elements.map((element) => [element.id, element])));
          this.events.set(board.events);
          this.loading.set(false);
          this.error.set(null);
        },
        error: (error: unknown) => {
          if (generation !== this.generation) {
            return;
          }
          this.loading.set(false);
          this.error.set(apiErrorMessage(error, t("board.store.loadFailed")));
        },
      });
  }

  /** Loads the changes since the last known version (batched: at most one request at a time). */
  sync(): void {
    if (this.syncing) {
      this.syncAgain = true;
      return;
    }
    this.syncing = true;
    const generation = this.generation;
    this.api
      .boardChanges(this.workspaceId, this.projectId, this.boardId, this.syncedVersion)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (changes) => {
          if (generation !== this.generation) {
            return;
          }
          this.syncing = false;
          if (changes.reset) {
            this.reload();
            return;
          }
          if (changes.version > this.syncedVersion) {
            this.syncedVersion = changes.version;
            this.merge(changes.elements, changes.deleted);
            this.events.update((current) => [...changes.events, ...current.filter((event) => !changes.events.some((fresh) => fresh.seq === event.seq))].slice(0, BOARD_EVENTS_RECENT));
          }
          if (this.syncAgain) {
            this.syncAgain = false;
            this.sync();
          }
        },
        error: () => {
          if (generation !== this.generation) {
            return;
          }
          this.syncing = false;
          this.reload();
        },
      });
  }

  // ---------------------------------------------------------------- Changing

  /** New element; returns its ID. */
  create(data: BoardElementData): string {
    const id = crypto.randomUUID();
    this.run([{ op: "create", id, element: data }], [{ op: "delete", id }]);
    return id;
  }

  /** Changes elements (e.g. moving several). Elements that no longer exist are skipped. */
  update(changes: readonly { readonly id: string; readonly patch: BoardPatch }[]): void {
    const redo: BoardOp[] = [];
    const undo: BoardOp[] = [];
    for (const change of changes) {
      const current = this.elementMap().get(change.id);
      if (current === undefined) {
        continue;
      }
      redo.push({ op: "update", id: change.id, patch: change.patch });
      undo.push({ op: "update", id: change.id, patch: previousValues(current.data, change.patch) });
    }
    if (redo.length > 0) {
      this.run(redo, undo.reverse());
    }
  }

  remove(ids: readonly string[]): void {
    const redo: BoardOp[] = [];
    const undo: BoardOp[] = [];
    for (const id of ids) {
      const current = this.elementMap().get(id);
      if (current === undefined) {
        continue;
      }
      redo.push({ op: "delete", id });
      undo.push({ op: "create", id, element: current.data });
    }
    if (redo.length > 0) {
      this.run(redo, undo);
    }
  }

  /** Reply to a comment (cannot be undone). */
  reply(id: string, text: string): void {
    this.send([{ op: "reply", id, text }]);
  }

  undo(): void {
    const entry = this.undoStack.pop();
    if (entry === undefined) {
      return;
    }
    this.redoStack.push(entry);
    this.historyTick.update((value) => value + 1);
    this.send(entry.undo);
  }

  redo(): void {
    const entry = this.redoStack.pop();
    if (entry === undefined) {
      return;
    }
    this.undoStack.push(entry);
    this.historyTick.update((value) => value + 1);
    this.send(entry.redo);
  }

  private run(redo: readonly BoardOp[], undo: readonly BoardOp[]): void {
    this.undoStack.push({ redo, undo });
    if (this.undoStack.length > HISTORY_MAX) {
      this.undoStack.shift();
    }
    this.redoStack.length = 0;
    this.historyTick.update((value) => value + 1);
    this.send(redo);
  }

  /** Applies the operations locally and sends them to the server. */
  private send(ops: readonly BoardOp[]): void {
    this.applyLocally(ops);
    const generation = this.generation;
    this.api
      .applyBoardOps(this.workspaceId, this.projectId, this.boardId, ops)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (response) => {
          if (generation !== this.generation) {
            return;
          }
          this.merge(response.elements, response.deleted);
          this.error.set(null);
          if (response.version > this.syncedVersion) {
            // Catch up own changes (and others in between) via the change list so the history is correct.
            this.sync();
          }
        },
        error: (error: unknown) => {
          if (generation !== this.generation) {
            return;
          }
          this.error.set(apiErrorMessage(error, t("board.store.saveFailed")));
          this.reload();
        },
      });
  }

  private applyLocally(ops: readonly BoardOp[]): void {
    const next = new Map(this.elementMap());
    const now = new Date().toISOString();
    const me = this.me();
    let top = Math.max(0, ...[...next.values()].map((element) => element.z));
    let bottom = Math.min(0, ...[...next.values()].map((element) => element.z));
    for (const op of ops) {
      switch (op.op) {
        case "create": {
          const id = op.id ?? crypto.randomUUID();
          top += 1;
          next.set(id, { id, z: top, data: op.element, createdBy: me, updatedBy: me, createdAt: now, updatedAt: now });
          break;
        }
        case "update": {
          const current = next.get(op.id);
          if (current === undefined) {
            break;
          }
          const patched = applyBoardPatch(current.data, op.patch);
          if (!patched.ok) {
            break;
          }
          let z = current.z;
          if (op.patch.z === "front") {
            top += 1;
            z = top;
          } else if (op.patch.z === "back") {
            bottom -= 1;
            z = bottom;
          }
          next.set(op.id, { ...current, z, data: patched.data, updatedBy: me, updatedAt: now });
          break;
        }
        case "delete":
          next.delete(op.id);
          break;
        case "reply":
          // The response shows the server response.
          break;
      }
    }
    this.elementMap.set(next);
  }

  private merge(elements: readonly BoardElement[], deleted: readonly string[]): void {
    if (elements.length === 0 && deleted.length === 0) {
      return;
    }
    const next = new Map(this.elementMap());
    for (const element of elements) {
      next.set(element.id, element);
    }
    for (const id of deleted) {
      next.delete(id);
    }
    this.elementMap.set(next);
  }

  private me(): FileAuthor {
    const user = this.auth.user();
    return { kind: "user", userId: user?.id ?? null, name: user?.displayName ?? "Du" };
  }
}

/** The previous values of the fields a patch changes (for undo). */
function previousValues(data: BoardElementData, patch: BoardPatch): BoardPatch {
  const source: Record<string, unknown> = data;
  const result: Record<string, unknown> = {};
  for (const key of PATCH_KEYS) {
    if (patch[key] !== undefined && key in source) {
      result[key] = source[key];
    }
  }
  return result;
}
