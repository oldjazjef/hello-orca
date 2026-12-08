import { randomUUID } from "node:crypto";
import { connect, type Socket } from "node:net";
import { type AgentSocketCall, type AgentSocketOutcome, AgentSocketResponse, type AgentSocketRequest, parseWireMessage } from "@orca/protocol";

/** Meldung, wenn der Socket des Hosts nicht erreichbar ist (der Host läuft nicht oder der Job ist beendet). */
export const HOST_UNREACHABLE = "Der hello-orca-Host ist nicht erreichbar. Der Werkzeugaufruf wurde nicht ausgeführt.";
/** Meldung, wenn die Verbindung abbricht, während auf die Antwort gewartet wird. */
export const CONNECTION_LOST = "Die Verbindung zum hello-orca-Host wurde unterbrochen, bevor eine Antwort kam.";

/** Was der MCP-Server braucht: einen Werkzeugaufruf ausführen und das Ergebnis erhalten. Tests setzen eine Fälschung ein. */
export interface AgentCaller {
  call(call: AgentSocketCall): Promise<AgentSocketOutcome>;
}

/**
 * Spricht über den Unix-Socket mit dem Host (eine JSON-Zeile je Nachricht, FR-MCP-01). Jede Anfrage bekommt eine
 * `requestId`; die Antwort wird über diese ID zugeordnet, so dass mehrere Aufrufe gleichzeitig laufen können. Der
 * Socket wird beim ersten Aufruf geöffnet und nach einem Abbruch beim nächsten Aufruf neu geöffnet.
 *
 * Fehler des Transports werden als Ergebnis mit `ok: false` und einer deutschen Meldung zurückgegeben, nie als Ausnahme:
 * Claude soll einen Fehler als Antwort des Werkzeugs sehen.
 */
export class AgentSocketClient implements AgentCaller {
  private socket: Socket | undefined;
  private connecting: Promise<Socket> | undefined;
  private buffer = "";
  private readonly pending = new Map<string, (outcome: AgentSocketOutcome) => void>();

  constructor(private readonly socketPath: string) {}

  async call(call: AgentSocketCall): Promise<AgentSocketOutcome> {
    let socket: Socket;
    try {
      socket = await this.connection();
    } catch {
      return { ok: false, error: HOST_UNREACHABLE };
    }
    const requestId = randomUUID();
    const request: AgentSocketRequest = { requestId, call };
    return new Promise<AgentSocketOutcome>((resolve) => {
      this.pending.set(requestId, resolve);
      socket.write(`${JSON.stringify(request)}\n`, (error) => {
        if (error !== undefined && error !== null) {
          this.pending.delete(requestId);
          resolve({ ok: false, error: CONNECTION_LOST });
        }
      });
    });
  }

  /** Schliesst die Verbindung; offene Aufrufe bekommen die Meldung über den Abbruch. */
  close(): void {
    this.socket?.destroy();
  }

  private async connection(): Promise<Socket> {
    if (this.socket !== undefined && !this.socket.destroyed) {
      return this.socket;
    }
    this.connecting ??= this.open().finally(() => {
      this.connecting = undefined;
    });
    return this.connecting;
  }

  private open(): Promise<Socket> {
    return new Promise<Socket>((resolve, reject) => {
      const socket = connect(this.socketPath);
      let connected = false;
      socket.setEncoding("utf8");
      socket.once("connect", () => {
        connected = true;
        this.socket = socket;
        resolve(socket);
      });
      socket.on("error", (error) => {
        if (!connected) {
          reject(error);
        }
      });
      socket.on("data", (chunk: string) => {
        this.onData(chunk);
      });
      socket.on("close", () => {
        if (this.socket === socket) {
          this.socket = undefined;
        }
        this.failPending();
      });
    });
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    let newline = this.buffer.indexOf("\n");
    while (newline !== -1) {
      const line = this.buffer.slice(0, newline);
      this.buffer = this.buffer.slice(newline + 1);
      newline = this.buffer.indexOf("\n");
      if (line.trim() === "") {
        continue;
      }
      const response = parseWireMessage(AgentSocketResponse, line);
      if (response === undefined) {
        continue;
      }
      const resolve = this.pending.get(response.requestId);
      this.pending.delete(response.requestId);
      resolve?.(response.outcome);
    }
  }

  private failPending(): void {
    this.buffer = "";
    for (const resolve of this.pending.values()) {
      resolve({ ok: false, error: CONNECTION_LOST });
    }
    this.pending.clear();
  }
}
