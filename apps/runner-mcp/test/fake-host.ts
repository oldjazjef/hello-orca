import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AgentOutcome, AgentSocketRequest, parseWireMessage } from "@orca/protocol";

/** Ein Anfrage-Eingang des fälschen Hosts: die geparste Anfrage und ein Weg, die Antwort auf derselben Verbindung zu schicken. */
export interface IncomingRequest {
  readonly request: AgentSocketRequest;
  respond(outcome: AgentOutcome): void;
  /** Schliesst die Verbindung, ohne zu antworten. */
  drop(): void;
}

/**
 * Ein Unix-Socket-Server, der sich wie der Host verhält: Er nimmt JSON-Zeilen an, protokolliert sie und lässt den Test
 * die Antwort wählen. Jede Zeile ist ein gültiger Werkzeugaufruf; ungültige Zeilen schlagen im Test auf.
 */
export class FakeHost {
  readonly requests: IncomingRequest[] = [];
  readonly socketPath: string;
  private readonly connections = new Set<Socket>();
  private readonly waiters: (() => void)[] = [];
  private readonly server: Server;
  private readonly dir: string;

  private constructor(dir: string, server: Server) {
    this.dir = dir;
    this.socketPath = join(dir, "agent.sock");
    this.server = server;
  }

  static async start(): Promise<FakeHost> {
    const dir = mkdtempSync(join(tmpdir(), "orca-mcp-"));
    const server = createServer();
    const host = new FakeHost(dir, server);
    server.on("connection", (connection) => {
      host.accept(connection);
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(host.socketPath, () => {
        resolve();
      });
    });
    return host;
  }

  /** Wartet, bis eine Anfrage eingegangen ist, und liefert sie. */
  async nextRequest(timeoutMs = 3000): Promise<IncomingRequest> {
    const started = Date.now();
    while (this.requests.length === 0) {
      if (Date.now() - started > timeoutMs) {
        throw new Error("Keine Anfrage am Host angekommen");
      }
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const [first] = this.requests.splice(0, 1);
    if (first === undefined) {
      throw new Error("unerreichbar");
    }
    return first;
  }

  /** Beendet alle Verbindungen (die Antworten gehen dann verloren) und schliesst den Server. */
  async stop(): Promise<void> {
    for (const connection of this.connections) {
      connection.destroy();
    }
    await new Promise<void>((resolve) => {
      this.server.close(() => {
        resolve();
      });
    });
    rmSync(this.dir, { recursive: true, force: true });
  }

  private accept(connection: Socket): void {
    this.connections.add(connection);
    connection.setEncoding("utf8");
    let buffer = "";
    connection.on("data", (chunk: string) => {
      buffer += chunk;
      let newline = buffer.indexOf("\n");
      while (newline !== -1) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf("\n");
        const request = parseWireMessage(AgentSocketRequest, line);
        if (request === undefined) {
          throw new Error(`Ungültige Anfrage vom MCP-Server: ${line}`);
        }
        this.requests.push({
          request,
          respond: (outcome) => {
            connection.write(`${JSON.stringify({ requestId: request.requestId, outcome })}\n`);
          },
          drop: () => {
            connection.destroy();
          },
        });
      }
    });
    connection.on("close", () => {
      this.connections.delete(connection);
    });
    connection.on("error", () => undefined);
  }
}
