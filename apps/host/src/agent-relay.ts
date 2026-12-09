import { randomBytes } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import {
  type AgentRequestMessage,
  type AgentResponseMessage,
  type AgentSocketOutcome,
  type AgentSocketResponse,
  AgentSocketRequest,
  type AgentToolCall,
  type BoardToolCall,
  BoardToolName,
  type FileToolCall,
  FileToolName,
  parseWireMessage,
} from "@orca/protocol";
import type { BindMount } from "./docker.js";
import { CONTAINER_FILES_DIR } from "./file-bridge.js";
import { mcpConfigText, type ToolGroup } from "./job-plan.js";
import type { AgentChannel, AgentPaths } from "./job-executor.js";
import type { Logger } from "./runner-manager.js";

/** Ordner im Runner-Container, unter dem die Jobs ihren Socket finden; je Runner wird ein Host-Ordner hineingemountet. */
export const CONTAINER_JOBS_DIR = "/orca/jobs";
/** Name des Sockets je Job und der MCP-Konfiguration im Job-Ordner. */
export const AGENT_SOCKET_NAME = "agent.sock";
export const MCP_CONFIG_NAME = "mcp.json";
/** Unix-Socket-Pfade sind auf Linux bis 108 Byte lang (macOS 104); mit Reserve. */
const MAX_SOCKET_PATH = 100;
/** Grösste Zeile, die ein Werkzeugaufruf über den Socket schicken darf: Platz für ein Bild von 4 MB als Base64 plus JSON. */
const MAX_LINE_BYTES = 6 * 1024 * 1024;

/** Ein Job mit seinem Socket auf dem Host. */
interface JobSocket {
  readonly jobId: string;
  readonly runnerId: string;
  readonly hostDir: string;
  readonly containerConfig: string;
  readonly containerSocket: string;
  /** Bereitstellungsordner der Ablage auf dem Host (je Runner). */
  readonly stagingDir: string;
  readonly server: Server;
  readonly connections: Set<Socket>;
}

/** Eine Anfrage, die an den Server gegangen ist, aber noch keine Antwort hat. */
interface PendingRequest {
  readonly jobId: string;
  readonly message: AgentRequestMessage;
  /** Verbindung des MCP-Servers, die auf die Antwort wartet; `undefined`, wenn sie inzwischen geschlossen ist. */
  connection: Socket | undefined;
}

/** Führt die Werkzeuge der Ablage aus (`FileBridge`); Tests setzen eine Fälschung ein. */
export interface FileToolHandler {
  handle(jobId: string, stagingDir: string, call: HostToolCall): Promise<AgentSocketOutcome>;
}

/** Werkzeuge, die der Host selbst per HTTP ausführt: Ablage und Board. */
export type HostToolCall = FileToolCall | BoardToolCall;

export interface AgentRelayOptions {
  /** Host-Ordner, in dem je Runner ein Unterordner mit den Job-Ordnern liegt (`<Konfiguration>/run`). */
  readonly runsDir: string;
  readonly logger: Logger;
  /** Werkzeuge der Ablage; ohne Angabe antworten sie mit einem Fehler. */
  readonly files?: FileToolHandler;
}

const HOST_TOOLS: ReadonlySet<string> = new Set([...FileToolName.options, ...BoardToolName.options]);

function isHostToolCall(call: AgentToolCall | HostToolCall): call is HostToolCall {
  return HOST_TOOLS.has(call.tool);
}

/**
 * Vermittelt die Werkzeugaufrufe der Jobs (FR-MCP-01..05). Je Job lauscht der Host auf einem eigenen Unix-Socket im Ordner
 * des Runners; der MCP-Server im Container spricht über diesen Socket. Der Host ordnet jede Anfrage dem Job zu, dessen
 * Socket sie kam, und leitet sie als `agentRequest` an den Server weiter. Die Antwort kommt als `agentResponse` zurück und
 * geht an die wartende Verbindung.
 *
 * Unbeantwortete Anfragen bleiben gemerkt und werden nach jedem `welcome` erneut gesendet (`resend`); der Server
 * dedupliziert über (Job, Anfrage). So geht weder eine Antwort noch eine Anfrage verloren, wenn die Verbindung abbricht.
 */
export class AgentRelay implements AgentChannel {
  private send: ((message: AgentRequestMessage) => void) | undefined;
  private readonly jobs = new Map<string, JobSocket>();
  private readonly pending = new Map<string, PendingRequest>();

  constructor(private readonly options: AgentRelayOptions) {}

  /** Der Client, der Anfragen an den Server sendet (wird beim Anlegen des Clients gesetzt). */
  attach(send: (message: AgentRequestMessage) => void): void {
    this.send = send;
  }

  /**
   * Bind-Mounts eines Runners (legt die Ordner an, bevor der Container startet): die Job-Ordner und der
   * Bereitstellungsordner der Ablage. Letzterer liegt neben dem Runner-Ordner, damit der Container ihn nicht durch einen
   * Symlink ersetzen kann (ein Mount-Punkt lässt sich nicht umbenennen).
   */
  mountsFor(runnerId: string): BindMount[] {
    const hostPath = join(this.options.runsDir, runnerId);
    mkdirSync(hostPath, { recursive: true, mode: 0o700 });
    const stagingDir = this.stagingDirOf(runnerId);
    mkdirSync(stagingDir, { recursive: true, mode: 0o700 });
    return [
      { hostPath, containerPath: CONTAINER_JOBS_DIR, readOnly: false },
      { hostPath: stagingDir, containerPath: CONTAINER_FILES_DIR, readOnly: false },
    ];
  }

  /** Entfernt die Ordner eines gestoppten Runners (Job-Sockets, MCP-Konfigurationen, Datei-Staging). */
  removeRunner(runnerId: string): void {
    rmSync(join(this.options.runsDir, runnerId), { recursive: true, force: true });
    rmSync(this.stagingDirOf(runnerId), { recursive: true, force: true });
  }

  private stagingDirOf(runnerId: string): string {
    return join(this.options.runsDir, `${runnerId}.files`);
  }

  /**
   * Richtet den Socket eines Jobs ein und schreibt seine MCP-Konfiguration. Liefert den Pfad der Konfiguration im Container.
   * Ein zweiter Aufruf für denselben Job liefert den bestehenden Pfad.
   */
  async open(jobId: string, runnerId: string, groups?: readonly ToolGroup[]): Promise<AgentPaths> {
    const existing = this.jobs.get(jobId);
    if (existing !== undefined) {
      return { mcpConfigPath: existing.containerConfig, socketPath: existing.containerSocket };
    }
    // Ein zufälliger Ordnername statt der Job-ID hält den Pfad kurz (Socket-Limit); der Host ordnet ihn dem Job zu.
    const token = randomBytes(8).toString("hex");
    const hostDir = join(this.options.runsDir, runnerId, token);
    const hostSocket = join(hostDir, AGENT_SOCKET_NAME);
    if (hostSocket.length > MAX_SOCKET_PATH) {
      throw new Error(`Der Pfad des Job-Sockets ist zu lang (${String(hostSocket.length)} Zeichen). Bitte orca-host in einem kürzeren Ordner betreiben.`);
    }
    mkdirSync(hostDir, { recursive: true, mode: 0o700 });
    const containerSocket = `${CONTAINER_JOBS_DIR}/${token}/${AGENT_SOCKET_NAME}`;
    const containerConfig = `${CONTAINER_JOBS_DIR}/${token}/${MCP_CONFIG_NAME}`;
    writeFileSync(join(hostDir, MCP_CONFIG_NAME), mcpConfigText(containerSocket, groups), { mode: 0o600 });

    const job: JobSocket = {
      jobId,
      runnerId,
      hostDir,
      containerConfig,
      containerSocket,
      stagingDir: this.stagingDirOf(runnerId),
      server: createServer(),
      connections: new Set(),
    };
    job.server.on("connection", (connection) => {
      this.accept(job, connection);
    });
    try {
      await listen(job.server, hostSocket);
    } catch (error: unknown) {
      rmSync(hostDir, { recursive: true, force: true });
      throw error;
    }
    this.jobs.set(jobId, job);
    return { mcpConfigPath: containerConfig, socketPath: containerSocket };
  }

  /**
   * Schliesst den Socket eines Jobs, verwirft seine offenen Anfragen und entfernt den Job-Ordner. Ein unbekannter Job ist
   * kein Fehler.
   */
  async close(jobId: string): Promise<void> {
    const job = this.jobs.get(jobId);
    if (job === undefined) {
      return;
    }
    this.jobs.delete(jobId);
    for (const [requestId, entry] of this.pending) {
      if (entry.jobId === jobId) {
        this.pending.delete(requestId);
      }
    }
    for (const connection of job.connections) {
      connection.destroy();
    }
    await closeServer(job.server);
    rmSync(job.hostDir, { recursive: true, force: true });
  }

  /** Nach einem `welcome`: alle Anfragen, auf deren Antwort noch gewartet wird, erneut senden. */
  resend(): number {
    let count = 0;
    for (const entry of this.pending.values()) {
      this.send?.(entry.message);
      count += 1;
    }
    return count;
  }

  /** Eine Antwort des Servers: an die wartende Verbindung des Jobs weiterreichen. Unbekannte oder doppelte Antworten werden ignoriert. */
  deliver(response: AgentResponseMessage): void {
    const entry = this.pending.get(response.requestId);
    if (entry?.jobId !== response.jobId) {
      return;
    }
    this.pending.delete(response.requestId);
    if (entry.connection === undefined || entry.connection.destroyed) {
      return;
    }
    const line: AgentSocketResponse = { requestId: response.requestId, outcome: response.outcome };
    entry.connection.write(`${JSON.stringify(line)}\n`);
  }

  /** Anzahl der Anfragen, auf deren Antwort gewartet wird (für Tests und Protokoll). */
  get pendingCount(): number {
    return this.pending.size;
  }

  private accept(job: JobSocket, connection: Socket): void {
    job.connections.add(connection);
    connection.setEncoding("utf8");
    let buffer = "";
    connection.on("data", (chunk: string) => {
      buffer += chunk;
      let newline = buffer.indexOf("\n");
      while (newline !== -1) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (line.trim() !== "") {
          this.onLine(job, connection, line);
        }
        newline = buffer.indexOf("\n");
      }
      if (Buffer.byteLength(buffer) > MAX_LINE_BYTES) {
        this.options.logger.warn(`Job ${job.jobId}: Werkzeugaufruf zu gross, Verbindung geschlossen.`);
        connection.destroy();
      }
    });
    connection.on("close", () => {
      job.connections.delete(connection);
      for (const entry of this.pending.values()) {
        if (entry.connection === connection) {
          entry.connection = undefined;
        }
      }
    });
    connection.on("error", (error) => {
      this.options.logger.warn(`Job ${job.jobId}: Socket-Fehler: ${error.message}`);
    });
  }

  private onLine(job: JobSocket, connection: Socket, line: string): void {
    const request = parseWireMessage(AgentSocketRequest, line);
    if (request === undefined) {
      this.options.logger.warn(`Job ${job.jobId}: ungültiger Werkzeugaufruf verworfen.`);
      connection.destroy();
      return;
    }
    const call = request.call;
    if (isHostToolCall(call)) {
      // Werkzeuge der Ablage und des Boards führt der Host selbst aus (HTTP); sie gehen nicht über den WebSocket.
      void this.runFileTool(job, connection, request.requestId, call);
      return;
    }
    const existing = this.pending.get(request.requestId);
    if (existing !== undefined) {
      // Wiederholung desselben Aufrufs: die Antwort geht an die neue Verbindung, der Server wird nicht erneut gefragt.
      existing.connection = connection;
      return;
    }
    const message: AgentRequestMessage = { type: "agentRequest", jobId: job.jobId, requestId: request.requestId, call };
    this.pending.set(request.requestId, { jobId: job.jobId, message, connection });
    this.send?.(message);
  }

  private async runFileTool(job: JobSocket, connection: Socket, requestId: string, call: HostToolCall): Promise<void> {
    const outcome: AgentSocketOutcome =
      this.options.files === undefined
        ? { ok: false, error: "Die Ablage ist auf diesem Host nicht verfügbar." }
        : await this.options.files.handle(job.jobId, job.stagingDir, call);
    if (connection.destroyed) {
      return;
    }
    const line: AgentSocketResponse = { requestId, outcome };
    connection.write(`${JSON.stringify(line)}\n`);
  }
}

function listen(server: Server, path: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error): void => {
      reject(error);
    };
    server.once("error", onError);
    server.listen(path, () => {
      server.off("error", onError);
      resolve();
    });
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    if (!server.listening) {
      resolve();
      return;
    }
    server.close(() => {
      resolve();
    });
  });
}
