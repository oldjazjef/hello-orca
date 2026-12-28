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
  isCoordinatorToolName,
} from "@orca/protocol";
import { and, desc, eq, inArray, isNull, lt, or } from "drizzle-orm";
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
import { ConnectorSyncService } from "../connectors/connector-sync.service.js";
import { PUBSUB, type PubSub } from "../realtime/pubsub.js";
import { UpgradeRouter } from "../realtime/upgrade-router.js";
import { HostConnections } from "./host-connections.js";
import { HarnessService } from "../harness/harness.service.js";
import { HostLoginsService } from "./host-logins.service.js";
import { RunnersService } from "./runners.service.js";

const ACTIVE_STATES = ["starting", "running"] as const;
/** Error of runners given up because their host was silent; it also marks the ones that come back with the host. */
const HOST_LOST_ERROR = "Host no longer reachable.";
/** Largest accepted message; hello and heartbeats are small. */
const MAX_PAYLOAD_BYTES = 8 * 1024 * 1024;
const SHUTDOWN_GRACE_MS = 2000;

/** Connection state of a socket; before the `hello`, `hostId` is not set. */
interface ConnectionState {
  hostId: string | undefined;
}

/**
 * WebSocket endpoint `/api/hosts/connect` (FR-SRV-08). A raw `ws` server object (`noServer`) hangs on the
 * `upgrade` event of the Nest HTTP server; the connection thus runs on the same port as the API and passes
 * through Caddy unchanged. Every message is parsed with the Zod schemas from `@orca/protocol`.
 *
 * The database is the source of truth (FR-SRV-04b): the gateway writes status and heartbeats there; the
 * sockets themselves exist only as a transport handle in `HostConnections`.
 */
@Injectable()
export class HostGateway implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly logger = new Logger("HostGateway");
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD_BYTES });
  private sweeper: NodeJS.Timeout | undefined;
  /** Last scheduled offline check and, after a standstill of the server itself, the time until which none is made. */
  private lastSweepAt = Date.now();
  private sweepPausedUntil = 0;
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
    private readonly connectors: ConnectorSyncService,
  ) {}

  onApplicationBootstrap(): void {
    this.upgrades.register(HOST_CONNECT_PATH, (request, socket, head) => {
      this.wss.handleUpgrade(request, socket, head, (ws) => {
        this.accept(ws);
      });
    });
    // Assignments and cancellations go to the replica that holds the host's socket (FR-SRV-04b).
    this.unsubscribe = this.pubsub.subscribe((event) => this.onPubSub(event));
    this.lastSweepAt = Date.now();
    this.sweeper = setInterval(() => {
      this.scheduledSweep().catch((error: unknown) => {
        this.logger.error(`Offline check failed: ${errorText(error)}`);
      });
    }, this.config.hostSweepIntervalMs);
    this.sweeper.unref();
  }

  /** Before closing the HTTP server: it would otherwise wait for the open WebSockets. */
  beforeApplicationShutdown(): void {
    if (this.sweeper !== undefined) {
      clearInterval(this.sweeper);
    }
    this.unsubscribe?.();
    this.connections.closeAll(1001, "Server is shutting down.");
    this.wss.close();
    // Hosts that do not answer the close are disconnected hard after a short grace period.
    const stragglers = setTimeout(() => {
      for (const client of this.wss.clients) {
        client.terminate();
      }
    }, SHUTDOWN_GRACE_MS);
    stragglers.unref();
  }

  /**
   * After a standstill of the server itself (computer asleep, virtual machine paused) every host looks silent,
   * because nobody could receive its heartbeats. The hosts then get one full timeout to report again, instead of
   * losing their runners and running jobs right at the wake-up.
   */
  async scheduledSweep(now: Date = new Date()): Promise<void> {
    const gap = now.getTime() - this.lastSweepAt;
    this.lastSweepAt = now.getTime();
    if (gap > this.config.hostSweepIntervalMs + this.config.hostOfflineTimeoutMs / 2) {
      this.sweepPausedUntil = now.getTime() + this.config.hostOfflineTimeoutMs;
      this.logger.warn(`The server stood still for about ${String(Math.round(gap / 1000))} s. Hosts get time to report again.`);
    }
    if (now.getTime() < this.sweepPausedUntil) {
      return;
    }
    await this.sweep(now);
  }

  /**
   * FR-RUN-06: hosts without a heartbeat within the offline timeout become `offline` and get no new jobs. Their
   * runners keep working in the meantime and the host buffers their messages, so runners only become `stopped` and
   * their running jobs are only rescheduled once the host has been silent for the (much longer) release timeout.
   * Otherwise a short outage would throw away work that is still going on. Runs purely via the database and is
   * therefore idempotent even with multiple replicas.
   */
  async sweep(now: Date = new Date()): Promise<void> {
    const silentFor = (timeoutMs: number) => or(isNull(hosts.lastSeenAt), lt(hosts.lastSeenAt, new Date(now.getTime() - timeoutMs)));
    await this.db.update(hosts).set({ status: "offline" }).where(and(eq(hosts.status, "online"), silentFor(this.config.hostOfflineTimeoutMs)));
    const gone = this.db.select({ id: hosts.id }).from(hosts).where(silentFor(this.config.hostReleaseTimeoutMs));
    const affected = and(inArray(runners.state, ACTIVE_STATES), inArray(runners.hostId, gone));
    const stopped = await this.db.select({ id: runners.id, projectId: runners.projectId }).from(runners).where(affected);
    await this.db.update(runners).set({ state: "stopped", stoppedAt: now, error: HOST_LOST_ERROR }).where(affected);
    for (const runner of stopped) {
      await this.pubsub.publish({ type: "runnerUpdated", projectId: runner.projectId, runnerId: runner.id });
    }
    // FR-RUN-06: running jobs of these runners are rescheduled.
    await this.jobs.releaseRunners(
      stopped.map((runner) => runner.id),
      "Host no longer reachable",
    );
  }

  /** Events from pub/sub that concern this replica's socket. */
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
      case "hostRunConnector": {
        if (!this.connections.has(event.hostId)) {
          // Not connected: the run stays queued and is sent when the host connects (see `handleHello`).
          return;
        }
        const message = await this.connectors.runMessage(event.hostId, event.runId);
        if (message !== undefined) {
          this.connections.send(event.hostId, message);
        }
        return;
      }
      case "hostCancelConnectorRun": {
        this.connections.send(event.hostId, { type: "cancelConnectorRun", runId: event.runId });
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
        this.connections.disconnect(event.hostId, HostCloseCode.revoked, "The host was removed, the token is invalid.");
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
      this.reject(ws, "protocol_violation", `No hello within ${String(HELLO_TIMEOUT_MS / 1000)} seconds.`, HostCloseCode.protocolViolation);
    }, HELLO_TIMEOUT_MS);
    // Messages of a socket are processed one after another so that e.g. heartbeat and hello do not overtake each other.
    let queue: Promise<void> = Promise.resolve();
    ws.on("error", (error) => {
      this.logger.warn(`Socket error: ${error.message}`);
    });
    ws.on("message", (data, isBinary) => {
      queue = queue
        .then(() => this.onMessage(ws, state, data, isBinary, helloTimer))
        .catch((error: unknown) => {
          this.logger.error(`Message not processed: ${errorText(error)}`);
          ws.close(1011, "Internal error.");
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
      this.reject(ws, "protocol_violation", "Only text messages (JSON) are allowed.", HostCloseCode.protocolViolation);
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
      this.reject(ws, "protocol_violation", "Invalid message.", HostCloseCode.protocolViolation);
      return;
    }
    switch (message.type) {
      case "hello":
        this.reject(ws, "protocol_violation", "hello is only allowed once.", HostCloseCode.protocolViolation);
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
      case "connectorRunStatus":
        await this.connectors.onRunStatus(state.hostId, message);
        return;
      case "agentLogins":
        await this.logins.applyLogins(state.hostId, message);
        return;
      case "loginFlow":
        await this.logins.applyFlow(state.hostId, message);
        return;
      case "agentRequest": {
        // Answer immediately, except for an open question: it comes as soon as a human has answered (`hostAgentResponse`).
        // Coordinator tools (FR-MCP-04, FR-KOOR-03) run via their own service; the others via `AgentToolsService`.
        const response = isCoordinatorToolName(message.call.tool)
            ? await this.coordinatorTools.handle(state.hostId, message)
            : await this.agents.handle(state.hostId, message);
        if (response !== undefined) {
          this.connections.send(state.hostId, response);
        } else {
          // The job now waits for a human and has given up its slot.
          await this.scheduler.scheduleForJob(message.jobId);
        }
        return;
      }
    }
  }

  /** Checks protocol version and token, registers the socket and reconciles the runners. Returns the host ID. */
  private async handleHello(ws: WebSocket, raw: string): Promise<string | undefined> {
    const envelope = parseWireMessage(HelloEnvelope, raw);
    if (envelope === undefined) {
      this.reject(ws, "protocol_violation", "The first message must be a valid hello.", HostCloseCode.protocolViolation);
      return undefined;
    }
    if (envelope.protocolVersion !== HOST_PROTOCOL_VERSION) {
      this.reject(
        ws,
        "incompatible_version",
        `Incompatible protocol version: the host speaks version ${String(envelope.protocolVersion)}, the server version ${String(HOST_PROTOCOL_VERSION)}. Please update orca-host or the server.`,
        HostCloseCode.incompatibleVersion,
      );
      return undefined;
    }
    const hello = parseWireMessage(HelloMessage, raw);
    if (hello === undefined) {
      this.reject(ws, "protocol_violation", "Invalid hello.", HostCloseCode.protocolViolation);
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
      this.reject(ws, "unauthorized", "Unknown host or invalid token. Please join again with `orca-host join`.", HostCloseCode.unauthorized);
      return undefined;
    }
    // A host whose owner is no longer a member of the workspace counts as revoked.
    if (host.revokedAt !== null || row?.ownerIsMember === null) {
      this.reject(ws, "revoked", "This host was removed. Please join again with `orca-host join`.", HostCloseCode.revoked);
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
    // Connector runs that were queued while the host was away.
    for (const run of await this.connectors.pendingMessages(host.id)) {
      this.connections.send(host.id, run);
    }
    return host.id;
  }

  private async handleHeartbeat(hostId: string, heartbeat: HeartbeatMessage): Promise<void> {
    const now = new Date();
    // A paused host stays `paused`; otherwise a host that was set `offline` in the meantime becomes `online` again.
    const returned = await this.db
      .update(hosts)
      .set({ lastSeenAt: now, status: "online" })
      .where(and(eq(hosts.id, hostId), isNull(hosts.revokedAt), eq(hosts.status, "offline")))
      .returning({ id: hosts.id });
    await this.db.update(hosts).set({ lastSeenAt: now }).where(and(eq(hosts.id, hostId), inArray(hosts.status, ["online", "paused"])));
    for (const report of heartbeat.runners) {
      await this.applyReport(hostId, report);
    }
    // Its runners were kept while it was offline: jobs queued in the meantime can start now.
    if (returned.length > 0) {
      await this.jobs.onHostOnline(hostId);
    }
    this.connections.send(hostId, { type: "heartbeatAck" });
  }

  /**
   * Reconciliation after connecting: what the host reports applies to known runners; runners whose container is gone
   * (for example after a restart of Docker) and lost start orders are started again, unknown or stopped containers are
   * stopped. Nobody stopped the runners that ended only because the host was away, so they come back as well.
   */
  private async reconcile(hostId: string, reports: readonly RunnerReport[]): Promise<void> {
    const reported = new Map(reports.map((report) => [report.runnerId, report]));
    await this.reviveLostRunners(hostId);
    const known = await this.db
      .select()
      .from(runners)
      .where(and(eq(runners.hostId, hostId), inArray(runners.state, ACTIVE_STATES)));
    for (const runner of known) {
      if (reported.has(runner.id)) {
        continue;
      }
      if (runner.state === "running") {
        await this.db.update(runners).set({ state: "starting", error: null }).where(eq(runners.id, runner.id));
        await this.pubsub.publish({ type: "runnerUpdated", projectId: runner.projectId, runnerId: runner.id });
        await this.jobs.releaseRunners([runner.id], "The container no longer exists on the host.");
      }
      this.connections.send(hostId, await this.runnersService.startMessage(runner));
    }
    for (const report of reports) {
      await this.applyReport(hostId, report);
    }
  }

  /**
   * Sets the runners that were given up during the host's silence back to `starting`: per project only the latest one,
   * none on a paused host and no more than the host's limit.
   */
  private async reviveLostRunners(hostId: string): Promise<void> {
    const revived = await this.db.transaction(async (tx) => {
      // Same row lock as for a manual start, so that both together do not exceed the limit.
      const [host] = await tx.select().from(hosts).where(eq(hosts.id, hostId)).for("update");
      if (host?.status !== "online") {
        return [];
      }
      const latest = await tx
        .selectDistinctOn([runners.projectId])
        .from(runners)
        .where(eq(runners.hostId, hostId))
        .orderBy(runners.projectId, desc(runners.createdAt), desc(runners.id));
      const active = latest.filter((runner) => runner.state === "starting" || runner.state === "running").length;
      const lost = latest
        .filter((runner) => runner.state === "stopped" && runner.error === HOST_LOST_ERROR)
        .slice(0, Math.max(0, host.maxRunners - active));
      if (lost.length > 0) {
        const ids = lost.map((runner) => runner.id);
        await tx.update(runners).set({ state: "starting", stoppedAt: null, error: null }).where(inArray(runners.id, ids));
      }
      return lost;
    });
    for (const runner of revived) {
      await this.pubsub.publish({ type: "runnerUpdated", projectId: runner.projectId, runnerId: runner.id });
    }
  }

  /** Takes over the state reported by the host; for runners that are not (or no longer) active the container is stopped. */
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
      await this.jobs.releaseRunners([runner.id], report.error ?? "Runner stopped");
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
