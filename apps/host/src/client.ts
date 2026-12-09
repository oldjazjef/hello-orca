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
  /** Anteil Zufall (0–1) auf die Wartezeit, damit nicht alle Hosts gleichzeitig verbinden. */
  readonly jitter: number;
}

export const DEFAULT_BACKOFF: BackoffOptions = { initialMs: 1000, maxMs: 60_000, factor: 2, jitter: 0.2 };

/** Wartezeit vor dem Versuch Nr. `attempt` (ab 0): exponentiell, gedeckelt, mit Jitter. `random` liefert 0–1. */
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
  /** Wie lange auf `welcome` gewartet wird. */
  readonly welcomeTimeoutMs?: number;
  /** Ausführung der Jobs; Standard ist der Platzhalter `JobExecutorStub`. */
  readonly jobs?: JobExecutor;
  /** Wie viele Job-Nachrichten während einer Unterbrechung gepuffert werden. */
  readonly outboxLimit?: number;
  /** Werkzeugkanal der Jobs (Runner-MCP); ohne ihn gibt es keine Werkzeugaufrufe. */
  readonly agents?: AgentRelay;
  /** Change Sets (FR-MERGE-03, FR-CHAT-06): PR-Stand abfragen und mergen; ohne ihn melden Merges einen Fehler. */
  readonly changeSets?: ChangeSetExecutor;
  /** Anmeldungen der CLIs (Status und Anmelden aus hello-orca); ohne sie meldet der Host keinen Anmeldestatus. */
  readonly logins?: { readonly store: LoginStore; readonly flows: LoginFlowManager };
  /** Wie oft der Anmeldestatus neu bestimmt wird (Login auf dem Rechner erneuert, Ablauf naht). */
  readonly loginPollMs?: number;
}

/** Standard: Anmeldestatus alle 30 Sekunden neu bestimmen; gesendet wird nur bei einer Änderung. */
const DEFAULT_LOGIN_POLL_MS = 30_000;

/** `reject`-Gründe, bei denen ein erneuter Verbindungsversuch nichts ändert; der Daemon endet mit einer Meldung. */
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

/** URL des WebSocket-Endpunkts zu einer Server-URL (http -> ws, https -> wss). */
export function connectUrl(serverUrl: string): string {
  const url = new URL(HOST_CONNECT_PATH, serverUrl);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.toString();
}

/**
 * Hält die ausgehende Verbindung zum Server (FR-SRV-08/09): verbindet, authentifiziert per `hello`, sendet Heartbeats,
 * reicht `startRunner`/`stopRunner` an den `RunnerManager` und verbindet bei Abbruch mit exponentiellem Backoff neu.
 * Reicht `assignJob`/`cancelJob` an den `JobExecutor` weiter. Jede empfangene Nachricht wird mit `ServerToHostMessage` geparst.
 */
export class HostClient {
  private socket: WebSocket | undefined;
  private connected = false;
  private readonly backoff: BackoffOptions;
  private readonly jobs: JobExecutor;
  private readonly changeSets: ChangeSetExecutor | undefined;
  private readonly outbox: Outbox;
  /** Zuletzt gesendeter Anmeldestatus (JSON), damit nur Änderungen rausgehen. */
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

  /** Sendet den Anmeldestatus, wenn er sich seit dem letzten Senden geändert hat (oder `force`). */
  private reportLogins(force: boolean): void {
    const logins = this.options.logins;
    if (logins === undefined || !this.connected) {
      return;
    }
    let statuses;
    try {
      statuses = logins.store.statuses();
    } catch (error) {
      this.options.logger.warn(`Anmeldestatus nicht lesbar: ${errorText(error)}`);
      return;
    }
    const json = JSON.stringify(statuses);
    if (!force && json === this.lastLogins) {
      return;
    }
    this.lastLogins = json;
    this.send({ type: "agentLogins", logins: statuses });
  }

  /** Läuft bis `signal` abbricht oder die Verbindung endgültig abgewiesen wird (dann `FatalHostError`). */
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
      this.status("disconnected", `${outcome.reason} Neuer Versuch in ${String(Math.ceil(delay / 1000))} s.`);
      await sleep(delay, signal);
    }
    this.status("stopped", "Beendet.");
  }

  /** Merge eines Change Sets (FR-MERGE-03); ohne Change-Set-Ausführung meldet der Host `failed`. */
  private async mergeChangeSet(message: MergeChangeSetMessage): Promise<void> {
    if (this.changeSets === undefined) {
      this.sendJobReport(unsupportedMerge(message));
      return;
    }
    await this.changeSets.merge(message, (report) => {
      this.sendJobReport(report);
    });
  }

  /** Abfrage des PR-Stands (FR-CHAT-06). */
  private async refreshChangeSet(message: RefreshChangeSetMessage): Promise<void> {
    if (this.changeSets === undefined) {
      return;
    }
    await this.changeSets.refresh(message, (report) => {
      this.sendJobReport(report);
    });
  }

  /** Sendet eine Nachricht, wenn verbunden; sonst verfällt sie (der nächste `hello` enthält den vollen Zustand). */
  send(message: HostToServerMessage): void {
    if (this.connected && this.socket?.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify(message));
    }
  }

  /**
   * Sendet eine Job-Nachricht (Status, Ausgabe, Ergebnis). Ohne Verbindung wird sie gepuffert und nach dem nächsten
   * `welcome` nachgeliefert (FR-SRV-09); der Server dedupliziert über `seq`.
   */
  sendJobReport(message: JobReportMessage): void {
    if (this.connected && this.socket?.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify(message));
      return;
    }
    const dropped = this.outbox.enqueue(message);
    if (dropped > 0) {
      this.options.logger.warn(`Puffer für Job-Nachrichten voll: ${String(dropped)} ältere Ausgabe(n) verworfen.`);
    }
  }

  private session(signal: AbortSignal): Promise<SessionOutcome> {
    return new Promise((resolve) => {
      const ws = new WebSocket(connectUrl(this.options.serverUrl), { handshakeTimeout: 15_000 });
      this.socket = ws;
      // Ein veränderliches Ergebnisobjekt: die Event-Handler unten füllen es, `close` liefert es ab.
      const outcome: SessionOutcome = { reason: "Verbindung getrennt.", welcomed: false, fatal: undefined };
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
        ws.close(1000, "Host wird beendet.");
      };
      signal.addEventListener("abort", onAbort);

      ws.on("open", () => {
        this.sendHello(ws).catch((error: unknown) => {
          outcome.reason = `hello fehlgeschlagen: ${errorText(error)}`;
          ws.close();
        });
        welcomeTimer = setTimeout(() => {
          outcome.reason = "Der Server hat nicht mit welcome geantwortet.";
          ws.terminate();
        }, this.options.welcomeTimeoutMs ?? 10_000);
      });

      ws.on("message", (data) => {
        lastMessageAt = Date.now();
        const message = parseWireMessage(ServerToHostMessage, Buffer.isBuffer(data) ? data.toString("utf8") : "");
        if (message === undefined) {
          this.options.logger.warn("Ungültige Nachricht vom Server ignoriert.");
          return;
        }
        switch (message.type) {
          case "welcome": {
            clearTimeout(welcomeTimer);
            outcome.welcomed = true;
            this.connected = true;
            this.options.manager.applySettings(message.settings);
            this.status("connected", `Verbunden (Heartbeat alle ${String(Math.round(message.heartbeatIntervalMs / 1000))} s).`);
            const resent = this.outbox.drain((item) => {
              ws.send(JSON.stringify(item));
            });
            if (resent > 0) {
              this.options.logger.info(`${String(resent)} während der Unterbrechung gepufferte Job-Nachricht(en) nachgeliefert.`);
            }
            // Werkzeugaufrufe ohne Antwort (auch offene Fragen) gehen erneut raus; der Server antwortet mit dem Gespeicherten.
            const repeated = this.options.agents?.resend() ?? 0;
            if (repeated > 0) {
              this.options.logger.info(`${String(repeated)} Werkzeugaufruf(e) ohne Antwort erneut gesendet.`);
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
            // Der Server antwortet auf jeden Heartbeat; bleibt das drei Intervalle aus, gilt die Verbindung als tot.
            watchdog = setInterval(() => {
              if (Date.now() - lastMessageAt > interval * 3) {
                outcome.reason = "Der Server antwortet nicht mehr.";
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
        outcome.reason = `Verbindungsfehler: ${error.message}`;
      });

      ws.on("close", (code, closeReason) => {
        cleanup();
        this.connected = false;
        this.socket = undefined;
        const text = closeReason.toString("utf8");
        if (outcome.fatal === undefined && text !== "" && outcome.reason === "Verbindung getrennt.") {
          outcome.reason = `Verbindung getrennt (${String(code)}: ${text}).`;
        }
        resolve(outcome);
      });
    });
  }

  private loginFlows(): LoginFlowManager | undefined {
    if (this.options.logins === undefined) {
      this.options.logger.warn("Anmeldung angefragt, aber dieser Host verwaltet keine Anmeldungen.");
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
      this.options.logger.error(`${what} fehlgeschlagen: ${errorText(error)}`);
    };
  }

  private status(state: ConnectionState, detail: string | undefined): void {
    this.options.onStatus({ state, detail, at: new Date() });
  }
}

/** `signal.aborted` als Funktion, damit TypeScript den Wert nach `await` nicht als unveränderlich annimmt. */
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
    error: "Dieser Host kann Change Sets nicht mergen.",
    repositories: [],
  };
}
