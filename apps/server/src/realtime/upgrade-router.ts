import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { type BeforeApplicationShutdown, Injectable } from "@nestjs/common";
import { HttpAdapterHost } from "@nestjs/core";

export type UpgradeHandler = (request: IncomingMessage, socket: Duplex, head: Buffer) => void;

function isHttpServer(value: unknown): value is Server {
  return typeof value === "object" && value !== null && "on" in value && "off" in value && typeof value.on === "function";
}

/**
 * Verteilt `upgrade`-Anfragen des HTTP-Servers nach Pfad auf die WebSocket-Endpunkte (Hosts, Browser-Stream).
 * Alles andere wird geschlossen, damit nichts offen hängen bleibt.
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

  /** Registriert den Handler für einen Pfad; nach `app.init()` aufrufen (der HTTP-Server muss existieren). */
  register(path: string, handler: UpgradeHandler): void {
    if (this.server === undefined) {
      const server: unknown = this.adapterHost.httpAdapter.getHttpServer();
      if (!isHttpServer(server)) {
        throw new Error("Der HTTP-Server unterstützt keine Upgrades.");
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

/** Beendet eine abgelehnte Upgrade-Anfrage mit einer HTTP-Antwort. */
export function rejectUpgrade(socket: Duplex, status: 400 | 401 | 403, reason: string): void {
  socket.end(`HTTP/1.1 ${String(status)} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}
