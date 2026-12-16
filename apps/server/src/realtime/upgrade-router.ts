import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { type BeforeApplicationShutdown, Injectable } from "@nestjs/common";
import { HttpAdapterHost } from "@nestjs/core";

export type UpgradeHandler = (request: IncomingMessage, socket: Duplex, head: Buffer) => void;

function isHttpServer(value: unknown): value is Server {
  return typeof value === "object" && value !== null && "on" in value && "off" in value && typeof value.on === "function";
}

/**
 * Routes `upgrade` requests of the HTTP server by path to the WebSocket endpoints (hosts, browser stream).
 * Everything else is closed so that nothing stays hanging open.
 */
@Injectable()
export class UpgradeRouter implements BeforeApplicationShutdown {
  private readonly handlers = new Map<string, UpgradeHandler>();
  private server: Server | undefined;
  private readonly onUpgrade = (request: IncomingMessage, socket: Duplex, head: Buffer): void => {
    const path = new URL(request.url ?? "/", "http://localhost").pathname;
    const handler = this.handlers.get(path);
    if (handler === undefined) {
      socket.destroy();
      return;
    }
    handler(request, socket, head);
  };

  constructor(private readonly adapterHost: HttpAdapterHost) {}

  /** Registers the handler for a path; call after `app.init()` (the HTTP server must exist). */
  register(path: string, handler: UpgradeHandler): void {
    if (this.server === undefined) {
      const server: unknown = this.adapterHost.httpAdapter.getHttpServer();
      if (!isHttpServer(server)) {
        throw new Error("The HTTP server does not support upgrades.");
      }
      this.server = server;
      server.on("upgrade", this.onUpgrade);
    }
    this.handlers.set(path, handler);
  }

  beforeApplicationShutdown(): void {
    this.server?.off("upgrade", this.onUpgrade);
    this.handlers.clear();
  }
}

/** Ends a rejected upgrade request with an HTTP response. */
export function rejectUpgrade(socket: Duplex, status: 400 | 401 | 403, reason: string): void {
  socket.end(`HTTP/1.1 ${String(status)} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}
