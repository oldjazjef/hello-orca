import { randomUUID } from "node:crypto";
import { connect, type Socket } from "node:net";
import { type AgentSocketCall, type AgentSocketOutcome, AgentSocketResponse, type AgentSocketRequest, parseWireMessage } from "@orca/protocol";

/** Message when the host's socket is not reachable (the host is not running or the job has ended). */
export const HOST_UNREACHABLE = "The hello-orca host is not reachable. The tool call was not executed.";
/** Message when the connection drops while waiting for the response. */
export const CONNECTION_LOST = "The connection to the hello-orca host was interrupted before a response arrived.";

/** What the MCP server needs: execute a tool call and receive the result. Tests inject a fake. */
export interface AgentCaller {
  call(call: AgentSocketCall): Promise<AgentSocketOutcome>;
}

/**
 * Talks to the host over the Unix socket (one JSON line per message, FR-MCP-01). Every request gets a
 * `requestId`; the response is matched via this ID so that several calls can run at the same time. The
 * socket is opened on the first call and reopened on the next call after an abort.
 *
 * Transport errors are returned as a result with `ok: false` and an English message, never as an exception:
 * Claude should see an error as the tool's response.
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

  /** Closes the connection; open calls get the message about the abort. */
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
