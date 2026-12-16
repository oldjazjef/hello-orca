import { DOCUMENT } from "@angular/common";
import { computed, DestroyRef, inject, Injectable, InjectionToken, signal } from "@angular/core";
import {
  MAX_SUBSCRIBED_PROJECTS,
  PROJECT_STREAM_PATH,
  type ProjectClientMessage,
  type ProjectEvent,
  ProjectServerMessage,
  parseWireMessage,
} from "@orca/protocol";
import { Observable, Subject } from "rxjs";

/** Der Teil eines WebSocket, den der Stream braucht. Die echte WebSocket-Klasse erfüllt ihn; Tests setzen ein Fake ein. */
export interface StreamSocket {
  onopen: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent) => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export type StreamSocketFactory = (url: string) => StreamSocket;

/** Erzeugt den Socket. In Tests wird hier ein Fake eingesetzt (siehe `stream-test-helpers.ts`). */
export const STREAM_SOCKET_FACTORY = new InjectionToken<StreamSocketFactory>("STREAM_SOCKET_FACTORY", {
  providedIn: "root",
  factory: () => (url: string) => new WebSocket(url),
});

export const RECONNECT_BASE_MS = 500;
export const RECONNECT_MAX_MS = 30_000;

/** Wartezeit vor dem Versuch Nr. `attempt` (ab 0): 0,5 s, 1 s, 2 s … höchstens 30 s. */
export function reconnectDelay(attempt: number): number {
  return Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** attempt);
}

/** WebSocket-Adresse zur Seite: `wss` bei https, sonst `ws`, immer derselbe Host und Port (FR-SRV-04b). */
export function projectStreamUrl(location: Pick<Location, "protocol" | "host">): string {
  const scheme = location.protocol === "https:" ? "wss:" : "ws:";
  return `${scheme}//${location.host}${PROJECT_STREAM_PATH}`;
}

export type StreamStatus = "idle" | "connecting" | "open" | "reconnecting";

/**
 * Eine WebSocket-Verbindung für alle Projekte, die der Browser gerade beobachtet (`/api/projects/stream`).
 * `follow(projectId)` abonniert ein Projekt und liefert die Freigabe; mehrere Ansichten können dasselbe Projekt
 * verfolgen. Nach einem Abbruch verbindet der Dienst mit exponentiellem Backoff neu und abonniert alle Projekte
 * erneut. Eingehende Nachrichten werden mit dem Zod-Schema aus `@orca/protocol` geprüft; ungültige werden verworfen.
 */
@Injectable({ providedIn: "root" })
export class ProjectStream {
  private readonly factory = inject(STREAM_SOCKET_FACTORY);
  private readonly location = inject(DOCUMENT).location;
  private readonly destroyRef = inject(DestroyRef);
  private readonly eventsSubject = new Subject<ProjectEvent>();
  private readonly statusSignal = signal<StreamStatus>("idle");
  /** Anzahl der Ansichten je Projekt; bei 0 wird das Abo beendet. */
  private readonly followers = new Map<string, number>();
  private socket: StreamSocket | undefined;
  private connected = false;
  private attempt = 0;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private destroyed = false;

  /** Alle Ereignisse (`messageCreated`, `messageUpdated`, `jobUpdated`, `runnerUpdated`) der beobachteten Projekte. */
  readonly events: Observable<ProjectEvent> = this.eventsSubject.asObservable();
  readonly status = this.statusSignal.asReadonly();
  readonly connectionLabel = computed(() => connectionLabel(this.statusSignal()));

  constructor() {
    this.destroyRef.onDestroy(() => {
      this.shutdown();
    });
  }

  /** Beobachtet ein Projekt. Die zurückgegebene Funktion beendet diese Beobachtung (mehrfach aufrufbar). */
  follow(projectId: string): () => void {
    const count = this.followers.get(projectId) ?? 0;
    this.followers.set(projectId, count + 1);
    if (count === 0) {
      this.sendSubscribe([projectId]);
    }
    this.connect();
    let released = false;
    return () => {
      if (!released) {
        released = true;
        this.release(projectId);
      }
    };
  }

  private release(projectId: string): void {
    const count = this.followers.get(projectId) ?? 0;
    if (count <= 1) {
      this.followers.delete(projectId);
      this.send({ type: "unsubscribe", projectIds: [projectId] });
    } else {
      this.followers.set(projectId, count - 1);
    }
  }

  private connect(): void {
    if (this.destroyed || this.socket !== undefined || this.followers.size === 0) {
      return;
    }
    this.statusSignal.set(this.attempt === 0 ? "connecting" : "reconnecting");
    const socket = this.factory(projectStreamUrl(this.location));
    this.socket = socket;
    socket.onopen = () => {
      this.connected = true;
      this.attempt = 0;
      this.statusSignal.set("open");
      for (const chunk of chunks([...this.followers.keys()], MAX_SUBSCRIBED_PROJECTS)) {
        this.sendSubscribe(chunk);
      }
    };
    socket.onmessage = (event) => {
      this.receive(event.data);
    };
    socket.onclose = () => {
      if (this.socket !== socket) {
        return;
      }
      this.socket = undefined;
      this.connected = false;
      this.scheduleReconnect();
    };
  }

  private scheduleReconnect(): void {
    if (this.destroyed || this.followers.size === 0) {
      this.statusSignal.set("idle");
      return;
    }
    const delay = reconnectDelay(this.attempt);
    this.attempt += 1;
    this.statusSignal.set("reconnecting");
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      this.connect();
    }, delay);
  }

  /** Nimmt eine Nachricht des Servers entgegen; nur gültige `ProjectEvent`s gehen an die Beobachter. */
  private receive(raw: unknown): void {
    if (typeof raw !== "string") {
      return;
    }
    const message = parseWireMessage(ProjectServerMessage, raw);
    if (message === undefined) {
      return;
    }
    switch (message.type) {
      case "messageCreated":
      case "messageUpdated":
      case "jobUpdated":
      case "runnerUpdated":
      case "jobOutput":
      case "boardChanged":
      case "chatsChanged":
      case "projectDeleted":
        this.eventsSubject.next(message);
        break;
      case "subscribed":
      case "error":
        // Bestätigungen und Fehler zu Abos (z. B. kein Zugriff) betreffen nur die Abo-Liste; die Ansichten zeigen ihre eigenen Fehler.
        break;
    }
  }

  private sendSubscribe(projectIds: readonly string[]): void {
    if (projectIds.length > 0) {
      this.send({ type: "subscribe", projectIds: [...projectIds] });
    }
  }

  private send(message: ProjectClientMessage): void {
    if (this.connected && this.socket !== undefined) {
      this.socket.send(JSON.stringify(message));
    }
  }

  private shutdown(): void {
    this.destroyed = true;
    clearTimeout(this.retryTimer);
    const socket = this.socket;
    this.socket = undefined;
    this.connected = false;
    this.followers.clear();
    socket?.close(1000, "Seite wird geschlossen.");
    this.eventsSubject.complete();
  }
}

function connectionLabel(status: StreamStatus): string {
  switch (status) {
    case "idle":
      return "Keine Live-Verbindung";
    case "connecting":
      return "Verbindung wird aufgebaut …";
    case "open":
      return "Live verbunden";
    case "reconnecting":
      return "Verbindung wird wiederhergestellt …";
  }
}

function chunks<T>(items: readonly T[], size: number): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    result.push(items.slice(index, index + size));
  }
  return result;
}
