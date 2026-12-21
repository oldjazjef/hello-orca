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
import { t } from "../i18n/i18n";

/** The part of a WebSocket the stream needs. The real WebSocket class satisfies it; tests plug in a fake. */
export interface StreamSocket {
  onopen: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent) => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export type StreamSocketFactory = (url: string) => StreamSocket;

/** Creates the socket. In tests a fake is plugged in here (see `stream-test-helpers.ts`). */
export const STREAM_SOCKET_FACTORY = new InjectionToken<StreamSocketFactory>("STREAM_SOCKET_FACTORY", {
  providedIn: "root",
  factory: () => (url: string) => new WebSocket(url),
});

export const RECONNECT_BASE_MS = 500;
export const RECONNECT_MAX_MS = 30_000;

/** Wait before attempt no. `attempt` (from 0): 0.5 s, 1 s, 2 s … at most 30 s. */
export function reconnectDelay(attempt: number): number {
  return Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** attempt);
}

/** WebSocket address for the page: `wss` for https, otherwise `ws`, always the same host and port (FR-SRV-04b). */
export function projectStreamUrl(location: Pick<Location, "protocol" | "host">): string {
  const scheme = location.protocol === "https:" ? "wss:" : "ws:";
  return `${scheme}//${location.host}${PROJECT_STREAM_PATH}`;
}

export type StreamStatus = "idle" | "connecting" | "open" | "reconnecting";

/**
 * One WebSocket connection for all projects the browser is currently watching (`/api/projects/stream`).
 * `follow(projectId)` subscribes to a project and returns the release; several views can follow the same project.
 * After a drop the service reconnects with exponential backoff and subscribes to all projects
 * again. Incoming messages are checked with the Zod schema from `@orca/protocol`; invalid ones are discarded.
 */
@Injectable({ providedIn: "root" })
export class ProjectStream {
  private readonly factory = inject(STREAM_SOCKET_FACTORY);
  private readonly location = inject(DOCUMENT).location;
  private readonly destroyRef = inject(DestroyRef);
  private readonly eventsSubject = new Subject<ProjectEvent>();
  private readonly statusSignal = signal<StreamStatus>("idle");
  /** Number of views per project; at 0 the subscription ends. */
  private readonly followers = new Map<string, number>();
  private socket: StreamSocket | undefined;
  private connected = false;
  private attempt = 0;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private destroyed = false;

  /** All events (`messageCreated`, `messageUpdated`, `jobUpdated`, `runnerUpdated`) of the watched projects. */
  readonly events: Observable<ProjectEvent> = this.eventsSubject.asObservable();
  readonly status = this.statusSignal.asReadonly();
  readonly connectionLabel = computed(() => connectionLabel(this.statusSignal()));

  constructor() {
    this.destroyRef.onDestroy(() => {
      this.shutdown();
    });
  }

  /** Watches a project. The returned function ends this watch (can be called repeatedly). */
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

  /** Takes a message from the server; only valid `ProjectEvent`s go to the observers. */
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
      case "boardsChanged":
      case "chatsChanged":
      case "schedulesChanged":
      case "knowledgeChanged":
      case "knowledgeSourcesChanged":
      case "projectDeleted":
        this.eventsSubject.next(message);
        break;
      case "subscribed":
      case "error":
        // Acknowledgements and errors for subscriptions (e.g. no access) only concern the subscription list; the views show their own errors.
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
    socket?.close(1000, "Page is closing.");
    this.eventsSubject.complete();
  }
}

function connectionLabel(status: StreamStatus): string {
  switch (status) {
    case "idle":
      return t("ui.stream.idle");
    case "connecting":
      return t("ui.stream.connecting");
    case "open":
      return t("ui.stream.open");
    case "reconnecting":
      return t("ui.stream.reconnecting");
  }
}

function chunks<T>(items: readonly T[], size: number): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    result.push(items.slice(index, index + size));
  }
  return result;
}
