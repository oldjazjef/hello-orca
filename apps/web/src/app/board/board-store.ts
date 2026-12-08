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
import { ProjectStream } from "../realtime/project-stream";

/** Eine Aktion für Rückgängig/Wiederholen: die Operationen in beide Richtungen. */
interface HistoryEntry {
  readonly redo: readonly BoardOp[];
  readonly undo: readonly BoardOp[];
}

const HISTORY_MAX = 100;

/** Die Felder eines Patches, die zum Rückgängigmachen gemerkt werden (ohne `z`). */
const PATCH_KEYS = ["x", "y", "w", "h", "text", "color", "fill", "size", "fontSize", "points", "shape", "resolved"] as const;

/**
 * Zustand eines Boards im Browser: Elemente, Version und Verlauf. Änderungen wirken sofort (optimistisch) und gehen als
 * Operationen an den Server; die Antwort und Änderungen anderer (Live über `boardChanged`) ersetzen die lokale Fassung.
 * Rückgängig und Wiederholen gelten für die eigenen Aktionen dieser Ansicht.
 */
@Injectable()
export class BoardStore {
  private readonly api = inject(ApiClient);
  private readonly stream = inject(ProjectStream);
  private readonly auth = inject(AuthState);
  private readonly destroyRef = inject(DestroyRef);

  private workspaceId = "";
  private projectId = "";
  /** Version, bis zu der Änderungen anderer geladen sind. */
  private syncedVersion = 0;
  private syncing = false;
  private syncAgain = false;
  private readonly undoStack: HistoryEntry[] = [];
  private readonly redoStack: HistoryEntry[] = [];

  private readonly elementMap = signal<ReadonlyMap<string, BoardElement>>(new Map());
  readonly events = signal<readonly BoardEvent[]>([]);
  readonly loading = signal(true);
  readonly error = signal<string | null>(null);
  /** Hochgezählt bei jeder Änderung des Verlaufs von Rückgängig/Wiederholen (für Schaltflächen). */
  private readonly historyTick = signal(0);

  /** Alle Elemente in Zeichenreihenfolge (unten zuerst). */
  readonly elements = computed(() => [...this.elementMap().values()].sort((a, b) => a.z - b.z));
  readonly canUndo = computed(() => this.historyTick() >= 0 && this.undoStack.length > 0);
  readonly canRedo = computed(() => this.historyTick() >= 0 && this.redoStack.length > 0);

  get scope(): { readonly workspaceId: string; readonly projectId: string } {
    return { workspaceId: this.workspaceId, projectId: this.projectId };
  }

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
        if (event.type === "boardChanged" && event.version > this.syncedVersion) {
          this.sync();
        }
      });
    // Nach einem Abbruch des Streams können Ereignisse fehlen: beim Wiederverbinden nachladen.
    this.reload();
  }

  element(id: string): BoardElement | undefined {
    return this.elementMap().get(id);
  }

  /** Lädt das ganze Board neu (Start, nach Fehlern). */
  reload(): void {
    this.api
      .getBoard(this.workspaceId, this.projectId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (board) => {
          this.syncedVersion = board.version;
          this.elementMap.set(new Map(board.elements.map((element) => [element.id, element])));
          this.events.set(board.events);
          this.loading.set(false);
          this.error.set(null);
        },
        error: (error: unknown) => {
          this.loading.set(false);
          this.error.set(apiErrorMessage(error, "Das Board konnte nicht geladen werden."));
        },
      });
  }

  /** Lädt die Änderungen seit der letzten bekannten Version (gebündelt: höchstens eine Anfrage gleichzeitig). */
  sync(): void {
    if (this.syncing) {
      this.syncAgain = true;
      return;
    }
    this.syncing = true;
    this.api
      .boardChanges(this.workspaceId, this.projectId, this.syncedVersion)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (changes) => {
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
          this.syncing = false;
          this.reload();
        },
      });
  }

  // ---------------------------------------------------------------- Ändern

  /** Neues Element; liefert seine ID. */
  create(data: BoardElementData): string {
    const id = crypto.randomUUID();
    this.run([{ op: "create", id, element: data }], [{ op: "delete", id }]);
    return id;
  }

  /** Ändert Elemente (z. B. Verschieben mehrerer). Elemente, die es nicht mehr gibt, werden übergangen. */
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

  /** Antwort auf einen Kommentar (nicht rückgängig zu machen). */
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

  /** Wendet die Operationen lokal an und schickt sie an den Server. */
  private send(ops: readonly BoardOp[]): void {
    this.applyLocally(ops);
    this.api
      .applyBoardOps(this.workspaceId, this.projectId, ops)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (response) => {
          this.merge(response.elements, response.deleted);
          this.error.set(null);
          if (response.version > this.syncedVersion) {
            // Eigene Änderungen (und dazwischen liegende anderer) über die Änderungsliste nachziehen, damit der Verlauf stimmt.
            this.sync();
          }
        },
        error: (error: unknown) => {
          this.error.set(apiErrorMessage(error, "Die Änderung wurde nicht gespeichert."));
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
          // Die Antwort zeigt die Antwort des Servers.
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

/** Die bisherigen Werte der Felder, die ein Patch ändert (zum Rückgängigmachen). */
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
