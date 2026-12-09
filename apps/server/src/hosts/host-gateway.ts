import { timingSafeEqual } from "node:crypto";
import { Inject, Injectable, Logger, type BeforeApplicationShutdown, type OnApplicationBootstrap } from "@nestjs/common";
import {
  HELLO_TIMEOUT_MS,
  HelloEnvelope,
  HelloMessage,
  HeartbeatMessage,
  HOST_CONNECT_PATH,
  HOST_PROTOCOL_VERSION,
  HostCloseCode,
  HostToServerMessage,
  parseWireMessage,
  type PubSubEvent,
  type RejectMessage,
  type RejectReasonCode,
  type RunnerReport,
} from "@orca/protocol";
import { and, eq, inArray, isNull, lt, or } from "drizzle-orm";
import { WebSocket, WebSocketServer } from "ws";
import { hashToken } from "../auth/session.service.js";
import { CONFIG } from "../config/config.module.js";
import type { AppConfig } from "../config/env.js";
import { DATABASE, type Database } from "../db/database.module.js";
import { type Host, hosts, runners, workspaceMembers } from "../db/schema.js";
import { AgentToolsService } from "../agent-tools/agent-tools.service.js";
import { ChangeSetsService } from "../change-sets/change-sets.service.js";
import { JobScheduler } from "../jobs/job-scheduler.js";
import { JobsService } from "../jobs/jobs.service.js";
import { CoordinatorToolsService } from "../plans/coordinator-tools.service.js";
import { PUBSUB, type PubSub } from "../realtime/pubsub.js";
import { UpgradeRouter } from "../realtime/upgrade-router.js";
import { HostConnections } from "./host-connections.js";
import { HarnessService } from "../harness/harness.service.js";
import { HostLoginsService } from "./host-logins.service.js";
import { RunnersService } from "./runners.service.js";

const ACTIVE_STATES = ["starting", "running"] as const;
/** Grösste akzeptierte Nachricht; Hello und Heartbeats sind klein. */
const MAX_PAYLOAD_BYTES = 8 * 1024 * 1024;
const SHUTDOWN_GRACE_MS = 2000;

/** Verbindungszustand eines Sockets; vor dem `hello` ist `hostId` nicht gesetzt. */
interface ConnectionState {
  hostId: string | undefined;
}

/**
 * WebSocket-Endpunkt `/api/hosts/connect` (FR-SRV-08). Ein rohes `ws`-Server-Objekt (`noServer`) hängt am
 * `upgrade`-Ereignis des Nest-HTTP-Servers; damit läuft die Verbindung auf demselben Port wie die API und geht
 * unverändert durch Caddy. Jede Nachricht wird mit den Zod-Schemas aus `@orca/protocol` geparst.
 *
 * Die Datenbank ist die Quelle der Wahrheit (FR-SRV-04b): Der Gateway schreibt Status und Heartbeats dorthin; die
 * Sockets selbst liegen nur als Transport-Handle in `HostConnections`.
 */
@Injectable()
export class HostGateway implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly logger = new Logger("HostGateway");
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD_BYTES });
  private sweeper: NodeJS.Timeout | undefined;
  private unsubscribe: (() => void) | undefined;

  constructor(
    private readonly upgrades: UpgradeRouter,
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(PUBSUB) private readonly pubsub: PubSub,
    private readonly connections: HostConnections,
    private readonly runnersService: RunnersService,
    private readonly jobs: JobsService,
    private readonly scheduler: JobScheduler,
    private readonly agents: AgentToolsService,
    private readonly coordinatorTools: CoordinatorToolsService,
    private readonly changeSets: ChangeSetsService,
    private readonly logins: HostLoginsService,
    private readonly harness: HarnessService,
  ) {}

  onApplicationBootstrap(): void {
    this.upgrades.register(HOST_CONNECT_PATH, (request, socket, head) => {
      this.wss.handleUpgrade(request, socket, head, (ws) => {
        this.accept(ws);
      });
    });
    // Zuweisungen und Abbrüche gehen an die Replika, die den Socket des Hosts hält (FR-SRV-04b).
    this.unsubscribe = this.pubsub.subscribe((event) => this.onPubSub(event));
    this.sweeper = setInterval(() => {
      this.sweep().catch((error: unknown) => {
        this.logger.error(`Offline-Prüfung fehlgeschlagen: ${errorText(error)}`);
      });
    }, this.config.hostSweepIntervalMs);
    this.sweeper.unref();
  }

  /** Vor dem Schliessen des HTTP-Servers: dieser wartet sonst auf die offenen WebSockets. */
  beforeApplicationShutdown(): void {
    if (this.sweeper !== undefined) {
      clearInterval(this.sweeper);
    }
    this.unsubscribe?.();
    this.connections.closeAll(1001, "Server wird beendet.");
    this.wss.close();
    // Hosts, die das Close nicht beantworten, werden nach kurzer Frist hart getrennt.
    const stragglers = setTimeout(() => {
      for (const client of this.wss.clients) {
        client.terminate();
      }
    }, SHUTDOWN_GRACE_MS);
    stragglers.unref();
  }

  /**
   * FR-RUN-06: Hosts ohne Heartbeat innerhalb des Timeouts werden `offline`, ihre Runner `stopped`
   * (das Neu-Einplanen laufender Jobs kommt mit den Jobs). Läuft rein über die Datenbank und ist damit
   * auch mit mehreren Replikas idempotent.
   */
  async sweep(now: Date = new Date()): Promise<void> {
    const cutoff = new Date(now.getTime() - this.config.hostOfflineTimeoutMs);
    const stale = or(isNull(hosts.lastSeenAt), lt(hosts.lastSeenAt, cutoff));
    await this.db.update(hosts).set({ status: "offline" }).where(and(eq(hosts.status, "online"), stale));
    const affected = and(inArray(runners.state, ACTIVE_STATES), inArray(runners.hostId, this.db.select({ id: hosts.id }).from(hosts).where(stale)));
    const stopped = await this.db.select({ id: runners.id, projectId: runners.projectId }).from(runners).where(affected);
    await this.db.update(runners).set({ state: "stopped", stoppedAt: now, error: "Host nicht mehr erreichbar." }).where(affected);
    for (const runner of stopped) {
      await this.pubsub.publish({ type: "runnerUpdated", projectId: runner.projectId, runnerId: runner.id });
    }
    // FR-RUN-06: laufende Jobs dieser Runner werden neu eingeplant.
    await this.jobs.releaseRunners(
      stopped.map((runner) => runner.id),
      "Host nicht mehr erreichbar",
    );
  }

  /** Ereignisse aus dem Pub/Sub, die den Socket dieser Replika betreffen. */
  private async onPubSub(event: PubSubEvent): Promise<void> {
    switch (event.type) {
      case "hostAssignJob": {
        if (!this.connections.has(event.hostId)) {
          return;
        }
        const message = await this.jobs.assignMessage(event.hostId, event.jobId);
        if (message !== undefined) {
          this.connections.send(event.hostId, message);
        }
        return;
      }
      case "hostRunnerLimits": {
        if (this.connections.has(event.hostId)) {
          this.connections.send(event.hostId, { type: "runnerLimits", runnerId: event.runnerId, limits: await this.harness.runnerLimits(event.projectId) });
        }
        return;
      }
      case "hostStopRunner": {
        if (this.connections.has(event.hostId)) {
          this.connections.send(event.hostId, { type: "stopRunner", runnerId: event.runnerId });
        }
        return;
      }
      case "hostCancelJob": {
        if (!this.connections.has(event.hostId)) {
          return;
        }
        const message = await this.jobs.cancelMessage(event.hostId, event.jobId);
        if (message !== undefined) {
          this.connections.send(event.hostId, message);
        }
        return;
      }
      case "hostMergeChangeSet": {
        if (!this.connections.has(event.hostId)) {
          return;
        }
        const message = await this.changeSets.mergeMessage(event.hostId, event.jobId, event.changeSetId);
        if (message !== undefined) {
          this.connections.send(event.hostId, message);
        }
        return;
      }
      case "hostRefreshChangeSet": {
        if (!this.connections.has(event.hostId)) {
          return;
        }
        const message = await this.changeSets.refreshMessage(event.hostId, event.jobId, event.changeSetId);
        if (message !== undefined) {
          this.connections.send(event.hostId, message);
        }
        return;
      }
      case "hostAgentResponse": {
        if (!this.connections.has(event.hostId)) {
          return;
        }
        const message = await this.agents.outcomeMessage(event.hostId, event.jobId, event.requestId);
        if (message !== undefined) {
          this.connections.send(event.hostId, message);
        }
        return;
      }
      case "hostStartLogin": {
        if (!this.connections.has(event.hostId)) {
          return;
        }
        const message = await this.logins.startMessage(event.hostId, event.flowId);
        if (message !== undefined) {
          this.connections.send(event.hostId, message);
        }
        return;
      }
      case "hostDisconnect":
        this.connections.disconnect(event.hostId, HostCloseCode.revoked, "Der Host wurde entfernt, das Token ist ungültig.");
        return;
      case "hostLoginCode":
        this.connections.send(event.hostId, { type: "loginCode", flowId: event.flowId, code: event.code });
        return;
      case "hostCancelLogin":
        this.connections.send(event.hostId, { type: "cancelLogin", flowId: event.flowId });
        return;
      case "hostRecheckLogins":
        this.connections.send(event.hostId, { type: "recheckLogins" });
        return;
      default:
        return;
    }
  }

  private accept(ws: WebSocket): void {
    const state: ConnectionState = { hostId: undefined };
    const helloTimer = setTimeout(() => {
      this.reject(ws, "protocol_violation", `Kein hello innerhalb von ${String(HELLO_TIMEOUT_MS / 1000)} Sekunden.`, HostCloseCode.protocolViolation);
    }, HELLO_TIMEOUT_MS);
    // Nachrichten eines Sockets werden nacheinander verarbeitet, damit z. B. Heartbeat und Hello sich nicht überholen.
    let queue: Promise<void> = Promise.resolve();
    ws.on("error", (error) => {
      this.logger.warn(`Socket-Fehler: ${error.message}`);
    });
    ws.on("message", (data, isBinary) => {
      queue = queue
        .then(() => this.onMessage(ws, state, data, isBinary, helloTimer))
        .catch((error: unknown) => {
          this.logger.error(`Nachricht nicht verarbeitet: ${errorText(error)}`);
          ws.close(1011, "Interner Fehler.");
        });
    });
    ws.on("close", () => {
      clearTimeout(helloTimer);
      if (state.hostId !== undefined) {
        this.connections.unregister(state.hostId, ws);
      }
    });
  }

  private async onMessage(ws: WebSocket, state: ConnectionState, data: unknown, isBinary: boolean, helloTimer: NodeJS.Timeout): Promise<void> {
    if (ws.readyState !== WebSocket.OPEN) {
      return;
    }
    if (isBinary || !Buffer.isBuffer(data)) {
      this.reject(ws, "protocol_violation", "Es sind nur Textnachrichten (JSON) erlaubt.", HostCloseCode.protocolViolation);
      return;
    }
    const raw = data.toString("utf8");
    if (state.hostId === undefined) {
      clearTimeout(helloTimer);
      state.hostId = await this.handleHello(ws, raw);
      return;
    }
    const message = parseWireMessage(HostToServerMessage, raw);
    if (message === undefined) {
      this.reject(ws, "protocol_violation", "Ungültige Nachricht.", HostCloseCode.protocolViolation);
      return;
    }
    switch (message.type) {
      case "hello":
        this.reject(ws, "protocol_violation", "hello ist nur einmal erlaubt.", HostCloseCode.protocolViolation);
        return;
      case "heartbeat":
        await this.handleHeartbeat(state.hostId, message);
        return;
      case "runnerStatus":
        await this.applyReport(state.hostId, message);
        return;
      case "jobStatus":
        await this.jobs.applyHostStatus(state.hostId, message);
        return;
      case "jobOutput":
        await this.jobs.applyOutput(state.hostId, message);
        return;
      case "jobResult":
        await this.jobs.applyResult(state.hostId, message);
        await this.changeSets.onJobResult(state.hostId, message.jobId);
        return;
      case "prStatus":
        await this.changeSets.applyPrStatus(state.hostId, message);
        return;
      case "mergeResult":
        await this.changeSets.applyMergeResult(state.hostId, message);
        return;
      case "agentLogins":
        await this.logins.applyLogins(state.hostId, message);
        return;
      case "loginFlow":
        await this.logins.applyFlow(state.hostId, message);
        return;
      case "agentRequest": {
        // Antwort sofort, außer bei einer offenen Frage: die kommt, sobald ein Mensch geantwortet hat (`hostAgentResponse`).
        // Koordinator-Werkzeuge (FR-MCP-04, FR-KOOR-03) laufen über ihren eigenen Dienst; die übrigen über `AgentToolsService`.
        const response =
          message.call.tool === "request_job" || message.call.tool === "propose_plan" || message.call.tool === "retry_job" || message.call.tool === "release_job" ||
          message.call.tool === "close_job" || message.call.tool === "close_plan" || message.call.tool === "merge_change_set" || message.call.tool === "memory_write"
            ? await this.coordinatorTools.handle(state.hostId, message)
            : await this.agents.handle(state.hostId, message);
        if (response !== undefined) {
          this.connections.send(state.hostId, response);
        }
        return;
      }
    }
  }

  /** Prüft Protokollversion und Token, registriert den Socket und gleicht die Runner ab. Liefert die Host-ID. */
  private async handleHello(ws: WebSocket, raw: string): Promise<string | undefined> {
    const envelope = parseWireMessage(HelloEnvelope, raw);
    if (envelope === undefined) {
      this.reject(ws, "protocol_violation", "Die erste Nachricht muss ein gültiges hello sein.", HostCloseCode.protocolViolation);
      return undefined;
    }
    if (envelope.protocolVersion !== HOST_PROTOCOL_VERSION) {
      this.reject(
        ws,
        "incompatible_version",
        `Inkompatible Protokollversion: Der Host spricht Version ${String(envelope.protocolVersion)}, der Server Version ${String(HOST_PROTOCOL_VERSION)}. Bitte orca-host bzw. den Server aktualisieren.`,
        HostCloseCode.incompatibleVersion,
      );
      return undefined;
    }
    const hello = parseWireMessage(HelloMessage, raw);
    if (hello === undefined) {
      this.reject(ws, "protocol_violation", "Ungültiges hello.", HostCloseCode.protocolViolation);
      return undefined;
    }
    const [row] = await this.db
      .select({ host: hosts, ownerIsMember: workspaceMembers.userId })
      .from(hosts)
      .leftJoin(workspaceMembers, and(eq(workspaceMembers.workspaceId, hosts.workspaceId), eq(workspaceMembers.userId, hosts.ownerUserId)))
      .where(eq(hosts.id, hello.hostId))
      .limit(1);
    const host = row?.host;
    if (host === undefined || !tokenMatches(host, hello.token)) {
      this.reject(ws, "unauthorized", "Unbekannter Host oder ungültiges Token. Bitte erneut mit `orca-host join` beitreten.", HostCloseCode.unauthorized);
      return undefined;
    }
    // Ein Host, dessen Besitzer nicht mehr Mitglied des Workspace ist, gilt als widerrufen.
    if (host.revokedAt !== null || row?.ownerIsMember === null) {
      this.reject(ws, "revoked", "Dieser Host wurde entfernt. Bitte erneut mit `orca-host join` beitreten.", HostCloseCode.revoked);
      return undefined;
    }
    const status = host.status === "paused" ? "paused" : "online";
    await this.db
      .update(hosts)
      .set({ status, capabilities: hello.capabilities, resources: hello.resources, version: hello.version, lastSeenAt: new Date() })
      .where(eq(hosts.id, host.id));
    this.connections.register(host.id, ws, HostCloseCode.replaced);
    this.connections.send(host.id, {
      type: "welcome",
      protocolVersion: HOST_PROTOCOL_VERSION,
      heartbeatIntervalMs: this.config.hostHeartbeatIntervalMs,
      settings: { maxRunners: host.maxRunners, paused: status === "paused" },
    });
    await this.reconcile(host.id, hello.runners);
    await this.jobs.onHostOnline(host.id);
    return host.id;
  }

  private async handleHeartbeat(hostId: string, heartbeat: HeartbeatMessage): Promise<void> {
    const now = new Date();
    // Ein pausierter Host bleibt `paused`; sonst wird ein zwischenzeitlich `offline` gesetzter Host wieder `online`.
    await this.db
      .update(hosts)
      .set({ lastSeenAt: now, status: "online" })
      .where(and(eq(hosts.id, hostId), isNull(hosts.revokedAt), inArray(hosts.status, ["online", "offline"])));
    await this.db.update(hosts).set({ lastSeenAt: now }).where(and(eq(hosts.id, hostId), eq(hosts.status, "paused")));
    for (const report of heartbeat.runners) {
      await this.applyReport(hostId, report);
    }
    this.connections.send(hostId, { type: "heartbeatAck" });
  }

  /**
   * Abgleich nach dem Verbinden: Was der Host meldet, gilt für bekannte Runner; fehlende laufende Runner gelten als
   * gestoppt, verlorene Startaufträge werden erneut gesendet, unbekannte oder bereits gestoppte Container werden gestoppt.
   */
  private async reconcile(hostId: string, reports: readonly RunnerReport[]): Promise<void> {
    const reported = new Map(reports.map((report) => [report.runnerId, report]));
    const known = await this.db
      .select()
      .from(runners)
      .where(and(eq(runners.hostId, hostId), inArray(runners.state, ACTIVE_STATES)));
    for (const runner of known) {
      if (reported.has(runner.id)) {
        continue;
      }
      if (runner.state === "starting") {
        this.connections.send(hostId, await this.runnersService.startMessage(runner));
      } else {
        const reason = "Der Container existiert auf dem Host nicht mehr.";
        await this.db.update(runners).set({ state: "stopped", stoppedAt: new Date(), error: reason }).where(eq(runners.id, runner.id));
        await this.pubsub.publish({ type: "runnerUpdated", projectId: runner.projectId, runnerId: runner.id });
        await this.jobs.releaseRunners([runner.id], reason);
      }
    }
    for (const report of reports) {
      await this.applyReport(hostId, report);
    }
  }

  /** Übernimmt den vom Host gemeldeten Zustand; für nicht (mehr) aktive Runner wird der Container gestoppt. */
  private async applyReport(hostId: string, report: RunnerReport): Promise<void> {
    const [runner] = await this.db
      .select()
      .from(runners)
      .where(and(eq(runners.id, report.runnerId), eq(runners.hostId, hostId)))
      .limit(1);
    const reportedActive = report.state === "starting" || report.state === "running";
    if (runner === undefined || (runner.state !== "starting" && runner.state !== "running")) {
      if (reportedActive) {
        this.connections.send(hostId, { type: "stopRunner", runnerId: report.runnerId });
      }
      return;
    }
    const now = new Date();
    await this.db
      .update(runners)
      .set({
        state: report.state,
        error: report.error ?? null,
        ...(reportedActive ? {} : { stoppedAt: now }),
        ...(report.state === "running" ? { lastHeartbeatAt: now } : {}),
      })
      .where(eq(runners.id, runner.id));
    if (report.state !== runner.state) {
      await this.pubsub.publish({ type: "runnerUpdated", projectId: runner.projectId, runnerId: runner.id });
    }
    if (report.state === "running" && runner.state !== "running") {
      await this.scheduler.schedule(runner.projectId);
    }
    if (!reportedActive) {
      await this.jobs.releaseRunners([runner.id], report.error ?? "Runner gestoppt");
    }
  }

  private reject(ws: WebSocket, code: RejectReasonCode, reason: string, closeCode: number): void {
    const message: RejectMessage = { type: "reject", code, reason, serverProtocolVersion: HOST_PROTOCOL_VERSION };
    ws.send(JSON.stringify(message));
    ws.close(closeCode, reason.slice(0, 120));
  }
}

function tokenMatches(host: Host, token: string): boolean {
  const expected = Buffer.from(host.tokenHash, "hex");
  const actual = Buffer.from(hashToken(token), "hex");
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
