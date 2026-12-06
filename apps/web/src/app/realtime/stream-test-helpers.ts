import type { Provider } from "@angular/core";
import { STREAM_SOCKET_FACTORY, type StreamSocket } from "./project-stream";

/** WebSocket-Fake für Tests: protokolliert Gesendetes und spielt Ereignisse ein. */
export class FakeStreamSocket implements StreamSocket {
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  readonly sent: unknown[] = [];
  closed = false;

  send(data: string): void {
    this.sent.push(JSON.parse(data));
  }

  close(): void {
    this.closed = true;
  }

  /** Verbindung ist offen. */
  open(): void {
    this.onopen?.(new Event("open"));
  }

  /** Der Server sendet eine Nachricht (als JSON). */
  receive(message: unknown): void {
    this.onmessage?.(new MessageEvent("message", { data: JSON.stringify(message) }));
  }

  /** Die Verbindung bricht ab (ohne `close` vom Client). */
  drop(): void {
    this.onclose?.(new CloseEvent("close", { code: 1006 }));
  }
}

/** Providers, die `ProjectStream` auf Fake-Sockets umleiten; `sockets` listet alle erzeugten Verbindungen. */
export function fakeStreamProviders(): { readonly providers: Provider[]; readonly sockets: FakeStreamSocket[] } {
  const sockets: FakeStreamSocket[] = [];
  return {
    sockets,
    providers: [
      {
        provide: STREAM_SOCKET_FACTORY,
        useValue: () => {
          const socket = new FakeStreamSocket();
          sockets.push(socket);
          return socket;
        },
      },
    ],
  };
}
