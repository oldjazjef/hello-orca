import type { Provider } from "@angular/core";
import { STREAM_SOCKET_FACTORY, type StreamSocket } from "./project-stream";

/** WebSocket fake for tests: records what was sent and plays in events. */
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

  /** Connection is open. */
  open(): void {
    this.onopen?.(new Event("open"));
  }

  /** The server sends a message (as JSON). */
  receive(message: unknown): void {
    this.onmessage?.(new MessageEvent("message", { data: JSON.stringify(message) }));
  }

  /** The connection drops (without `close` from the client). */
  drop(): void {
    this.onclose?.(new CloseEvent("close", { code: 1006 }));
  }
}

/** Providers that redirect `ProjectStream` to fake sockets; `sockets` lists all created connections. */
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
