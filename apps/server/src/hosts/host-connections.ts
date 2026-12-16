import { Injectable } from "@nestjs/common";
import type { ServerToHostMessage } from "@orca/protocol";
import type { WebSocket } from "ws";

/**
 * The open WebSockets of this process's hosts.
 *
 * This is explicitly only a transport handle (FR-SRV-04b): whether a host is online is stored in the database
 * (`hosts.status`, `hosts.last_seen_at`). With several server replicas each replica holds only the sockets of its
 * own hosts; `send` would then have to be passed on via Postgres LISTEN/NOTIFY to the replica that owns the
 * socket. All callers therefore go through this class and never directly to a socket.
 */
@Injectable()
export class HostConnections {
  private readonly sockets = new Map<string, WebSocket>();

  /** Registers the socket; an existing connection of the same host is closed with `replacedCode`. */
  register(hostId: string, socket: WebSocket, replacedCode: number): void {
    const previous = this.sockets.get(hostId);
    this.sockets.set(hostId, socket);
    if (previous !== undefined && previous !== socket) {
      previous.close(replacedCode, "A newer connection of this host replaced this one.");
    }
  }

  /** Removes the socket, but only if it is still the current one (a newer connection stays). */
  unregister(hostId: string, socket: WebSocket): void {
    if (this.sockets.get(hostId) === socket) {
      this.sockets.delete(hostId);
    }
  }

  has(hostId: string): boolean {
    return this.sockets.get(hostId)?.readyState === 1;
  }

  /** Sends a message; `false` if the host is not connected on this process. */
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
