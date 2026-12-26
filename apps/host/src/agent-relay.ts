import { randomBytes } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import {
  type AgentOutcome,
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
  type PullRequestToolCall,
  PullRequestToolName,
  reviewTextForAgent,
} from "@orca/protocol";
import type { BindMount } from "./docker.js";
import { CONTAINER_FILES_DIR } from "./file-bridge.js";
import { mcpConfigText, type ToolGroup } from "./job-plan.js";
import type { AgentChannel, AgentPaths } from "./job-executor.js";
import type { JobRepository, PullRequestBridge } from "./pull-request-bridge.js";
import type { Logger } from "./runner-manager.js";

/** Folder in the runner container under which the jobs find their socket; a host folder is mounted in for each runner. */
export const CONTAINER_JOBS_DIR = "/orca/jobs";
/** Name of the socket per job and of the MCP configuration in the job folder. */
export const AGENT_SOCKET_NAME = "agent.sock";
export const MCP_CONFIG_NAME = "mcp.json";
/** Unix socket paths are at most 108 bytes long on Linux (macOS 104); with a reserve. */
const MAX_SOCKET_PATH = 100;
/** Largest line a tool call may send over the socket: room for a 4 MB image as Base64 plus JSON. */
const MAX_LINE_BYTES = 6 * 1024 * 1024;

/** A job with its socket on the host. */
interface JobSocket {
  readonly jobId: string;
  readonly runnerId: string;
  readonly hostDir: string;
  readonly containerConfig: string;
  readonly containerSocket: string;
  /** Staging folder of Files on the host (per runner). */
  readonly stagingDir: string;
  readonly server: Server;
  readonly connections: Set<Socket>;
  /** The job's repositories (for the pull request tools). */
  readonly repositories: readonly JobRepository[];
}

/** A request that has gone to the server but has no response yet. */
interface PendingRequest {
  readonly jobId: string;
  readonly message: AgentRequestMessage;
  /** Connection of the MCP server waiting for the response; `undefined` if it has been closed in the meantime. */
  connection: Socket | undefined;
  /** For a question or review to a human: when it was asked (the job's time limit pauses while it waits). */
  readonly humanSince: number | undefined;
  /** Set once the agent's run has ended without the answer: the job itself waits for it (see `lateAnswer`). */
  onOutcome?: ((outcome: AgentOutcome) => void) | undefined;
}

/** Tools that wait for a human; their waiting time does not count towards the job's time limit. */
const HUMAN_TOOLS: ReadonlySet<string> = new Set(["ask_human", "request_review"]);

/** Executes the Files tools (`FileBridge`); tests inject a fake. */
export interface FileToolHandler {
  handle(jobId: string, stagingDir: string, call: HostToolCall): Promise<AgentSocketOutcome>;
}

/** Tools the host executes itself over HTTP: Files and Board. */
export type HostToolCall = FileToolCall | BoardToolCall;

export interface AgentRelayOptions {
  /** Host folder in which each runner has a subfolder with the job folders (`<configuration>/run`). */
  readonly runsDir: string;
  readonly logger: Logger;
  /** Files tools; without it they respond with an error. */
  readonly files?: FileToolHandler;
  /** Pull request tools (git sidecar); without it they respond with an error. */
  readonly pullRequests?: Pick<PullRequestBridge, "handle">;
}

const HOST_TOOLS: ReadonlySet<string> = new Set([...FileToolName.options, ...BoardToolName.options]);
const PULL_REQUEST_TOOLS: ReadonlySet<string> = new Set(PullRequestToolName.options);

function isHostToolCall(call: AgentToolCall | HostToolCall | PullRequestToolCall): call is HostToolCall {
  return HOST_TOOLS.has(call.tool);
}

function isPullRequestToolCall(call: AgentToolCall | HostToolCall | PullRequestToolCall): call is PullRequestToolCall {
  return PULL_REQUEST_TOOLS.has(call.tool);
}

/**
 * Relays the jobs' tool calls (FR-MCP-01..05). For each job the host listens on its own Unix socket in the runner's
 * folder; the MCP server in the container talks over this socket. The host assigns every request to the job whose
 * socket it came from and forwards it to the server as `agentRequest`. The response comes back as `agentResponse` and
 * goes to the waiting connection.
 *
 * Unanswered requests stay remembered and are sent again after every `welcome` (`resend`); the server
 * deduplicates by (job, request). This way neither a response nor a request is lost if the connection drops.
 */
export class AgentRelay implements AgentChannel {
  private send: ((message: AgentRequestMessage) => void) | undefined;
  private readonly jobs = new Map<string, JobSocket>();
  private readonly pending = new Map<string, PendingRequest>();
  /** Per job: time already spent waiting for humans in answered questions. */
  private readonly waited = new Map<string, number>();

  constructor(
    private readonly options: AgentRelayOptions,
    private readonly now: () => number = Date.now,
  ) {}

  /** How long the job has waited for humans so far, including a question that is still open. */
  humanWaitMs(jobId: string): number {
    let total = this.waited.get(jobId) ?? 0;
    for (const entry of this.pending.values()) {
      if (entry.jobId === jobId && entry.humanSince !== undefined) {
        total += Math.max(0, this.now() - entry.humanSince);
      }
    }
    return total;
  }

  /**
   * An agent can end its run while its question is still open (Codex calls tools from a script and may stop waiting).
   * The request stays pending, so the answer still arrives here; the job then continues with it instead of ending
   * unreviewed.
   */
  lateAnswer(jobId: string, signal: AbortSignal): Promise<string | undefined> {
    const entry = [...this.pending.values()].find((candidate) => candidate.jobId === jobId && candidate.humanSince !== undefined);
    if (entry === undefined || signal.aborted) {
      return Promise.resolve(undefined);
    }
    return new Promise((resolve) => {
      const onAbort = (): void => {
        entry.onOutcome = undefined;
        resolve(undefined);
      };
      signal.addEventListener("abort", onAbort, { once: true });
      entry.onOutcome = (outcome) => {
        signal.removeEventListener("abort", onAbort);
        resolve(answerText(outcome));
      };
    });
  }

  /** The client that sends requests to the server (set when the client is created). */
  attach(send: (message: AgentRequestMessage) => void): void {
    this.send = send;
  }

  /**
   * Bind mounts of a runner (creates the folders before the container starts): the job folders and the
   * staging folder of Files. The latter lies next to the runner folder so that the container cannot replace it with a
   * symlink (a mount point cannot be renamed).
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

  /** Removes the folders of a stopped runner (job sockets, MCP configurations, file staging). */
  removeRunner(runnerId: string): void {
    rmSync(join(this.options.runsDir, runnerId), { recursive: true, force: true });
    rmSync(this.stagingDirOf(runnerId), { recursive: true, force: true });
  }

  private stagingDirOf(runnerId: string): string {
    return join(this.options.runsDir, `${runnerId}.files`);
  }

  /**
   * Sets up a job's socket and writes its MCP configuration. Returns the path of the configuration in the container.
   * A second call for the same job returns the existing path.
   */
  async open(jobId: string, runnerId: string, groups?: readonly ToolGroup[], repositories: readonly JobRepository[] = [], jobNumber?: number): Promise<AgentPaths> {
    const existing = this.jobs.get(jobId);
    if (existing !== undefined) {
      return { mcpConfigPath: existing.containerConfig, socketPath: existing.containerSocket };
    }
    // A random folder name instead of the job ID keeps the path short (socket limit); the host assigns it to the job.
    const token = randomBytes(8).toString("hex");
    const hostDir = join(this.options.runsDir, runnerId, token);
    const hostSocket = join(hostDir, AGENT_SOCKET_NAME);
    if (hostSocket.length > MAX_SOCKET_PATH) {
      throw new Error(`The path of the job socket is too long (${String(hostSocket.length)} characters). Please run orca-host in a shorter folder.`);
    }
    mkdirSync(hostDir, { recursive: true, mode: 0o700 });
    const containerSocket = `${CONTAINER_JOBS_DIR}/${token}/${AGENT_SOCKET_NAME}`;
    const containerConfig = `${CONTAINER_JOBS_DIR}/${token}/${MCP_CONFIG_NAME}`;
    writeFileSync(join(hostDir, MCP_CONFIG_NAME), mcpConfigText(containerSocket, groups, jobNumber), { mode: 0o600 });

    const job: JobSocket = {
      jobId,
      runnerId,
      hostDir,
      containerConfig,
      containerSocket,
      stagingDir: this.stagingDirOf(runnerId),
      server: createServer(),
      connections: new Set(),
      repositories,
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
   * Closes a job's socket, discards its open requests and removes the job folder. An unknown job is
   * not an error.
   */
  async close(jobId: string): Promise<void> {
    const job = this.jobs.get(jobId);
    if (job === undefined) {
      return;
    }
    this.jobs.delete(jobId);
    this.waited.delete(jobId);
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

  /** After a `welcome`: send again all requests whose response is still awaited. */
  resend(): number {
    let count = 0;
    for (const entry of this.pending.values()) {
      this.send?.(entry.message);
      count += 1;
    }
    return count;
  }

  /** A response from the server: pass it on to the job's waiting connection. Unknown or duplicate responses are ignored. */
  deliver(response: AgentResponseMessage): void {
    const entry = this.pending.get(response.requestId);
    if (entry?.jobId !== response.jobId) {
      return;
    }
    this.pending.delete(response.requestId);
    if (entry.humanSince !== undefined) {
      this.waited.set(entry.jobId, (this.waited.get(entry.jobId) ?? 0) + Math.max(0, this.now() - entry.humanSince));
    }
    entry.onOutcome?.(response.outcome);
    if (entry.connection === undefined || entry.connection.destroyed) {
      return;
    }
    const line: AgentSocketResponse = { requestId: response.requestId, outcome: response.outcome };
    entry.connection.write(`${JSON.stringify(line)}\n`);
  }

  /** Number of requests whose response is awaited (for tests and logging). */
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
        this.options.logger.warn(`Job ${job.jobId}: tool call too large, connection closed.`);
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
      this.options.logger.warn(`Job ${job.jobId}: socket error: ${error.message}`);
    });
  }

  private onLine(job: JobSocket, connection: Socket, line: string): void {
    const request = parseWireMessage(AgentSocketRequest, line);
    if (request === undefined) {
      this.options.logger.warn(`Job ${job.jobId}: invalid tool call discarded.`);
      connection.destroy();
      return;
    }
    const call = request.call;
    if (isPullRequestToolCall(call)) {
      void this.runPullRequestTool(connection, request.requestId, call, job.repositories);
      return;
    }
    if (isHostToolCall(call)) {
      // The host executes the Files and Board tools itself (HTTP); they do not go over the WebSocket.
      void this.runFileTool(job, connection, request.requestId, call);
      return;
    }
    const existing = this.pending.get(request.requestId);
    if (existing !== undefined) {
      // Repetition of the same call: the response goes to the new connection, the server is not asked again.
      existing.connection = connection;
      return;
    }
    const message: AgentRequestMessage = { type: "agentRequest", jobId: job.jobId, requestId: request.requestId, call };
    this.pending.set(request.requestId, { jobId: job.jobId, message, connection, humanSince: HUMAN_TOOLS.has(call.tool) ? this.now() : undefined });
    this.send?.(message);
  }

  private async runPullRequestTool(connection: Socket, requestId: string, call: PullRequestToolCall, repositories: readonly JobRepository[]): Promise<void> {
    const outcome: AgentSocketOutcome =
      this.options.pullRequests === undefined
        ? { ok: false, error: "Pull requests are not available on this host." }
        : await this.options.pullRequests.handle(call, repositories);
    if (connection.destroyed) {
      return;
    }
    const line: AgentSocketResponse = { requestId, outcome };
    connection.write(`${JSON.stringify(line)}\n`);
  }

  private async runFileTool(job: JobSocket, connection: Socket, requestId: string, call: HostToolCall): Promise<void> {
    const outcome: AgentSocketOutcome =
      this.options.files === undefined
        ? { ok: false, error: "Files is not available on this host." }
        : await this.options.files.handle(job.jobId, job.stagingDir, call);
    if (connection.destroyed) {
      return;
    }
    const line: AgentSocketResponse = { requestId, outcome };
    connection.write(`${JSON.stringify(line)}\n`);
  }
}

/** The answer to a question or review as text for the agent's next run. */
function answerText(outcome: AgentOutcome): string {
  if (!outcome.ok) {
    return `No answer: ${outcome.error}`;
  }
  const { result } = outcome;
  if (result.tool === "ask_human") {
    return `Answer from ${result.author ?? "a human"}:\n${result.answer}`;
  }
  if (result.tool === "request_review") {
    return result.images === null
      ? `Answer from ${result.author ?? "a human"} (no verdicts per image):\n${result.comment ?? ""}`
      : `Verdicts from ${result.author ?? "a human"}:\n${reviewTextForAgent(result.images, result.comment)}`;
  }
  return "The question was answered; read the thread with read_messages.";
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
