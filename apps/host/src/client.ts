import {
  DEFAULT_HEARTBEAT_INTERVAL_MS,
  type HelloMessage,
  HOST_CONNECT_PATH,
  HOST_PROTOCOL_VERSION,
  type HostCapability,
  type HostResources,
  type HostToServerMessage,
  type JobReportMessage,
  type MergeChangeSetMessage,
  type MergeResultMessage,
  parseWireMessage,
  type RefreshChangeSetMessage,
  ServerToHostMessage,
} from "@orca/protocol";
import { WebSocket } from "ws";
import { AgentRelay } from "./agent-relay.js";
import type { ConnectorExecutor } from "./connector-executor.js";
import { ChangeSetExecutor } from "./change-set-executor.js";
import { DEFAULT_JOB_EXECUTOR_CONFIG } from "./job-config.js";
import { errorText } from "./errors.js";
import { type JobExecutor, JobExecutorStub } from "./job-executor.js";
import type { LoginFlowManager } from "./login-flow.js";
import type { LoginStore } from "./login-store.js";
import { Outbox } from "./outbox.js";
import type { Logger, RunnerManager } from "./runner-manager.js";

export type ConnectionState = "connecting" | "connected" | "disconnected" | "stopped";

export interface StatusUpdate {
  readonly state: ConnectionState;
  readonly detail: string | undefined;
  readonly at: Date;
}

export interface BackoffOptions {
  readonly initialMs: number;
  readonly maxMs: number;
  readonly factor: number;
  /** Share of randomness (0–1) on the wait time so that not all hosts connect at the same time. */
  readonly jitter: number;
}

export const DEFAULT_BACKOFF: BackoffOptions = { initialMs: 1000, maxMs: 60_000, factor: 2, jitter: 0.2 };

/** Wait time before attempt no. `attempt` (from 0): exponential, capped, with jitter. `random` returns 0–1. */
export function backoffDelay(attempt: number, options: BackoffOptions, random: () => number = Math.random): number {
  const base = Math.min(options.maxMs, options.initialMs * options.factor ** attempt);
  const spread = base * options.jitter;
  return Math.round(Math.min(options.maxMs, Math.max(0, base - spread + random() * 2 * spread)));
}

export interface HostClientOptions {
  readonly serverUrl: string;
  readonly hostId: string;
  readonly hostToken: string;
  readonly version: string;
  readonly manager: RunnerManager;
  readonly collectCapabilities: () => Promise<HostCapability[]>;
  readonly resources: () => HostResources;
  readonly logger: Logger;
  readonly onStatus: (update: StatusUpdate) => void;
  readonly backoff?: BackoffOptions;
  /** How long to wait for `welcome`. */
  readonly welcomeTimeoutMs?: number;
  /** Execution of the jobs; default is the placeholder `JobExecutorStub`. */
  readonly jobs?: JobExecutor;
  /** How many job messages are buffered during an interruption. */
  readonly outboxLimit?: number;
  /** Tool channel of the jobs (runner MCP); without it there are no tool calls. */
  readonly agents?: AgentRelay;
  /** Change sets (FR-MERGE-03, FR-CHAT-06): query PR state and merge; without it merges report an error. */
  readonly changeSets?: ChangeSetExecutor;
  /** Knowledge connectors (they run in their own containers); without it every `runConnector` fails with a clear message. */
  readonly connectors?: ConnectorExecutor;
  /** Sign-ins of the CLIs (status and signing in from hello-orca); without them the host reports no sign-in status. */
  readonly logins?: { readonly store: LoginStore; readonly flows: LoginFlowManager };
  /** How often the sign-in status is determined again (login on the machine renewed, expiry approaching). */
  readonly loginPollMs?: number;
}

/** Default: determine the sign-in status every 30 seconds; it is sent only on a change. */
const DEFAULT_LOGIN_POLL_MS = 30_000;

/** `reject` reasons for which another connection attempt changes nothing; the daemon ends with a message. */
const FATAL_REJECTIONS: ReadonlySet<string> = new Set(["unauthorized", "revoked", "incompatible_version"]);

interface SessionOutcome {
  reason: string;
  welcomed: boolean;
  fatal: string | undefined;
}

export class FatalHostError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FatalHostError";
  }
}

/** URL of the WebSocket endpoint for a server URL (http -> ws, https -> wss). */
export function connectUrl(serverUrl: string): string {
  const url = new URL(HOST_CONNECT_PATH, serverUrl);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.toString();
}

/**
 * Holds the outbound connection to the server (FR-SRV-08/09): connects, authenticates via `hello`, sends heartbeats,
 * passes `startRunner`/`stopRunner` to the `RunnerManager` and reconnects with exponential backoff on a drop.
 * Passes `assignJob`/`cancelJob` on to the `JobExecutor`. Every received message is parsed with `ServerToHostMessage`.
 */
export class HostClient {
  private socket: WebSocket | undefined;
  private connected = false;
  private readonly backoff: BackoffOptions;
  private readonly jobs: JobExecutor;
  private readonly changeSets: ChangeSetExecutor | undefined;
  private readonly outbox: Outbox;
  /** Most recently sent sign-in status (JSON) so that only changes go out. */
  private lastLogins: string | undefined;

  constructor(private readonly options: HostClientOptions) {
    this.backoff = options.backoff ?? DEFAULT_BACKOFF;
    this.jobs = options.jobs ?? new JobExecutorStub();
    this.changeSets = options.changeSets;
    this.outbox = new Outbox(options.outboxLimit ?? DEFAULT_JOB_EXECUTOR_CONFIG.outboxLimit);
    options.agents?.attach((message) => {
      this.send(message);
    });
    options.logins?.store.onChange(() => {
      this.reportLogins(true);
    });
  }

  /** Sends the sign-in status if it has changed since the last send (or `force`). */
  private reportLogins(force: boolean): void {
    const logins = this.options.logins;
    if (logins === undefined || !this.connected) {
      return;
    }
    let statuses;
    try {
      statuses = logins.store.statuses();
    } catch (error) {
      this.options.logger.warn(`Sign-in status not readable: ${errorText(error)}`);
      return;
    }
    const json = JSON.stringify(statuses);
    if (!force && json === this.lastLogins) {
      return;
    }
    this.lastLogins = json;
    this.send({ type: "agentLogins", logins: statuses });
  }

  /** Runs until `signal` aborts or the connection is finally rejected (then `FatalHostError`). */
  async run(signal: AbortSignal): Promise<void> {
    let attempt = 0;
    while (!isAborted(signal)) {
      this.status("connecting", undefined);
      const outcome = await this.session(signal);
      if (isAborted(signal)) {
        break;
      }
      if (outcome.fatal !== undefined) {
        this.status("stopped", outcome.fatal);
        throw new FatalHostError(outcome.fatal);
      }
      attempt = outcome.welcomed ? 0 : attempt;
      const delay = backoffDelay(attempt, this.backoff);
      attempt += 1;
      this.status("disconnected", `${outcome.reason} New attempt in ${String(Math.ceil(delay / 1000))} s.`);
      await sleep(delay, signal);
    }
    this.status("stopped", "Stopped.");
  }

  /** Merge of a change set (FR-MERGE-03); without change set execution the host reports `failed`. */
  private async mergeChangeSet(message: MergeChangeSetMessage): Promise<void> {
    if (this.changeSets === undefined) {
      this.sendJobReport(unsupportedMerge(message));
      return;
    }
    await this.changeSets.merge(message, (report) => {
      this.sendJobReport(report);
    });
  }

  /** Query of the PR state (FR-CHAT-06). */
  private async refreshChangeSet(message: RefreshChangeSetMessage): Promise<void> {
    if (this.changeSets === undefined) {
      return;
    }
    await this.changeSets.refresh(message, (report) => {
      this.sendJobReport(report);
    });
  }

  /** Sends a message if connected; otherwise it lapses (the next `hello` contains the full state). */
  send(message: HostToServerMessage): void {
    if (this.connected && this.socket?.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify(message));
    }
  }

  /**
   * Sends a job message (status, output, result). Without a connection it is buffered and delivered after the next
   * `welcome` (FR-SRV-09); the server deduplicates by `seq`.
   */
  sendJobReport(message: JobReportMessage): void {
    if (this.connected && this.socket?.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify(message));
      return;
    }
    const dropped = this.outbox.enqueue(message);
    if (dropped > 0) {
      this.options.logger.warn(`Buffer for job messages full: ${String(dropped)} older output(s) discarded.`);
    }
  }

  private session(signal: AbortSignal): Promise<SessionOutcome> {
    return new Promise((resolve) => {
      const ws = new WebSocket(connectUrl(this.options.serverUrl), { handshakeTimeout: 15_000 });
      this.socket = ws;
      // A mutable result object: the event handlers below fill it, `close` delivers it.
      const outcome: SessionOutcome = { reason: "Connection closed.", welcomed: false, fatal: undefined };
      let heartbeat: NodeJS.Timeout | undefined;
      let watchdog: NodeJS.Timeout | undefined;
      let loginPoll: NodeJS.Timeout | undefined;
      let welcomeTimer: NodeJS.Timeout | undefined;
      let lastMessageAt = Date.now();
      let queue: Promise<void> = Promise.resolve();

      const cleanup = (): void => {
        clearInterval(heartbeat);
        clearInterval(watchdog);
        clearInterval(loginPoll);
        clearTimeout(welcomeTimer);
        signal.removeEventListener("abort", onAbort);
      };
      const onAbort = (): void => {
        ws.close(1000, "Host is shutting down.");
      };
      signal.addEventListener("abort", onAbort);

      ws.on("open", () => {
        this.sendHello(ws).catch((error: unknown) => {
          outcome.reason = `hello failed: ${errorText(error)}`;
          ws.close();
        });
        welcomeTimer = setTimeout(() => {
          outcome.reason = "The server did not respond with welcome.";
          ws.terminate();
        }, this.options.welcomeTimeoutMs ?? 10_000);
      });

      ws.on("message", (data) => {
        lastMessageAt = Date.now();
        const message = parseWireMessage(ServerToHostMessage, Buffer.isBuffer(data) ? data.toString("utf8") : "");
        if (message === undefined) {
          this.options.logger.warn("Invalid message from the server ignored.");
          return;
        }
        switch (message.type) {
          case "welcome": {
            clearTimeout(welcomeTimer);
            outcome.welcomed = true;
            this.connected = true;
            this.options.manager.applySettings(message.settings);
            this.status("connected", `Connected (heartbeat every ${String(Math.round(message.heartbeatIntervalMs / 1000))} s).`);
            const resent = this.outbox.drain((item) => {
              ws.send(JSON.stringify(item));
            });
            if (resent > 0) {
              this.options.logger.info(`${String(resent)} job message(s) buffered during the interruption delivered.`);
            }
            // Tool calls without a response (also open questions) go out again; the server responds with the stored answer.
            const repeated = this.options.agents?.resend() ?? 0;
            if (repeated > 0) {
              this.options.logger.info(`${String(repeated)} tool call(s) without a response sent again.`);
            }
            this.reportLogins(true);
            if (this.options.logins !== undefined) {
              loginPoll = setInterval(() => {
                this.reportLogins(false);
              }, this.options.loginPollMs ?? DEFAULT_LOGIN_POLL_MS);
            }
            const interval = Math.max(100, message.heartbeatIntervalMs || DEFAULT_HEARTBEAT_INTERVAL_MS);
            heartbeat = setInterval(() => {
              this.send({ type: "heartbeat", runners: this.options.manager.reports() });
            }, interval);
            // The server responds to every heartbeat; if that stays out for three intervals, the connection counts as dead.
            watchdog = setInterval(() => {
              if (Date.now() - lastMessageAt > interval * 3) {
                outcome.reason = "The server no longer responds.";
                ws.terminate();
              }
            }, interval);
            break;
          }
          case "reject":
            outcome.reason = message.reason;
            if (FATAL_REJECTIONS.has(message.code)) {
              outcome.fatal = message.reason;
            }
            break;
          case "heartbeatAck":
            this.options.manager.pruneTerminal();
            break;
          case "settings":
            this.options.manager.applySettings(message);
            break;
          case "startRunner":
            queue = queue.then(() => this.options.manager.handleStart(message)).catch(this.logFailure("startRunner"));
            break;
          case "runnerLimits":
            queue = queue.then(() => this.options.manager.handleLimits(message)).catch(this.logFailure("runnerLimits"));
            break;
          case "stopRunner":
            queue = queue.then(() => this.options.manager.handleStop(message.runnerId)).catch(this.logFailure("stopRunner"));
            break;
          case "assignJob":
            queue = queue
              .then(() =>
                this.jobs.assign(message, (report) => {
                  this.sendJobReport(report);
                }),
              )
              .catch(this.logFailure("assignJob"));
            break;
          case "cancelJob":
            queue = queue.then(() => this.jobs.cancel(message)).catch(this.logFailure("cancelJob"));
            break;
          case "mergeChangeSet":
            queue = queue
              .then(() => this.mergeChangeSet(message))
              .catch(this.logFailure("mergeChangeSet"));
            break;
          case "refreshChangeSet":
            queue = queue
              .then(() => this.refreshChangeSet(message))
              .catch(this.logFailure("refreshChangeSet"));
            break;
          case "agentResponse":
            this.options.agents?.deliver(message);
            break;
          case "runConnector":
            if (this.options.connectors === undefined) {
              this.send({ type: "connectorRunStatus", runId: message.runId, status: "failed", error: "This host cannot run connectors." });
            } else {
              this.options.connectors.run(message, (report) => {
                this.send(report);
              });
            }
            break;
          case "cancelConnectorRun":
            queue = queue.then(() => this.options.connectors?.cancel(message.runId)).catch(this.logFailure("cancelConnectorRun"));
            break;
          case "startLogin":
            this.loginFlows()?.start(message.flowId, message.provider, (report) => {
              this.send(report);
            });
            break;
          case "loginCode":
            this.loginFlows()?.submitCode(message.flowId, message.code, (report) => {
              this.send(report);
            });
            break;
          case "cancelLogin":
            this.loginFlows()?.cancel(message.flowId, (report) => {
              this.send(report);
            });
            break;
          case "recheckLogins":
            this.options.logins?.store.clearRejections();
            break;
        }
      });

      ws.on("error", (error) => {
        outcome.reason = `Connection error: ${error.message}`;
      });

      ws.on("close", (code, closeReason) => {
        cleanup();
        this.connected = false;
        this.socket = undefined;
        const text = closeReason.toString("utf8");
        if (outcome.fatal === undefined && text !== "" && outcome.reason === "Connection closed.") {
          outcome.reason = `Connection closed (${String(code)}: ${text}).`;
        }
        resolve(outcome);
      });
    });
  }

  private loginFlows(): LoginFlowManager | undefined {
    if (this.options.logins === undefined) {
      this.options.logger.warn("Sign-in requested, but this host does not manage sign-ins.");
    }
    return this.options.logins?.flows;
  }

  private async sendHello(ws: WebSocket): Promise<void> {
    const hello: HelloMessage = {
      type: "hello",
      protocolVersion: HOST_PROTOCOL_VERSION,
      hostId: this.options.hostId,
      token: this.options.hostToken,
      version: this.options.version,
      capabilities: await this.options.collectCapabilities(),
      resources: this.options.resources(),
      runners: this.options.manager.reports(),
    };
    ws.send(JSON.stringify(hello));
  }

  private logFailure(what: string): (error: unknown) => void {
    return (error) => {
      this.options.logger.error(`${what} failed: ${errorText(error)}`);
    };
  }

  private status(state: ConnectionState, detail: string | undefined): void {
    this.options.onStatus({ state, detail, at: new Date() });
  }
}

/** `signal.aborted` as a function so that TypeScript does not assume the value is immutable after `await`. */
function isAborted(signal: AbortSignal): boolean {
  return signal.aborted;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done(): void {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done);
  });
}

function unsupportedMerge(message: MergeChangeSetMessage): MergeResultMessage {
  return {
    type: "mergeResult",
    jobId: message.jobId,
    changeSetId: message.changeSetId,
    status: "failed",
    error: "This host cannot merge change sets.",
    repositories: [],
  };
}
