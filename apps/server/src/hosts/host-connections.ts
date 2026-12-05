import { Injectable } from "@nestjs/common";
import type { ServerToHostMessage } from "@orca/protocol";
import type { WebSocket } from "ws";

/**
 * Die offenen WebSockets der Hosts dieses Prozesses.
 *
 * Das ist ausdrücklich nur ein Transport-Handle (FR-SRV-04b): Ob ein Host online ist, steht in der Datenbank
 * (`hosts.status`, `hosts.last_seen_at`). Mit mehreren Server-Replikas hält jede Replika nur die Sockets ihrer
 * eigenen Hosts; `send` müsste dann über Postgres LISTEN/NOTIFY an die Replika weitergereicht werden, die den
 * Socket besitzt. Alle Aufrufer gehen deshalb über diese Klasse und nie direkt an einen Socket.
 */
@Injectable()
export class HostConnections {
  private readonly sockets = new Map<string, WebSocket>();

  /** Registriert den Socket; eine bestehende Verbindung desselben Hosts wird mit `replacedCode` geschlossen. */
  register(hostId: string, socket: WebSocket, replacedCode: number): void {
    const previous = this.sockets.get(hostId);
    this.sockets.set(hostId, socket);
    if (previous !== undefined && previous !== socket) {
      previous.close(replacedCode, "Eine neuere Verbindung dieses Hosts hat diese ersetzt.");
    }
  }

  /** Entfernt den Socket, aber nur, wenn er noch der aktuelle ist (eine neuere Verbindung bleibt bestehen). */
  unregister(hostId: string, socket: WebSocket): void {
    if (this.sockets.get(hostId) === socket) {
      this.sockets.delete(hostId);
    }
  }

  has(hostId: string): boolean {
    return this.sockets.get(hostId)?.readyState === 1;
  }

  /** Sendet eine Nachricht; `false`, wenn der Host auf diesem Prozess nicht verbunden ist. */
  send(hostId: string, message: ServerToHostMessage): boolean {
    const socket = this.sockets.get(hostId);
    if (socket?.readyState !== 1) {
      return false;
    }
    socket.send(JSON.stringify(message));
    return true;
  }

  disconnect(hostId: string, code: number, reason: string): void {
    const socket = this.sockets.get(hostId);
    this.sockets.delete(hostId);
    socket?.close(code, reason);
  }

  closeAll(code: number, reason: string): void {
    for (const socket of this.sockets.values()) {
      socket.close(code, reason);
    }
    this.sockets.clear();
  }
}
