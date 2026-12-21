import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { type BeforeApplicationShutdown, Inject, Injectable, Logger, type OnApplicationBootstrap } from "@nestjs/common";
import { type ProjectEvent, PROJECT_STREAM_PATH, type ProjectServerMessage, ProjectClientMessage, parseWireMessage, type PubSubEvent } from "@orca/protocol";
import { and, eq, gt, inArray } from "drizzle-orm";
import { readCookie, SESSION_COOKIE_NAME } from "../auth/session-cookie.service.js";
import { SessionService } from "../auth/session.service.js";
import { ChatService } from "../chat/chat.service.js";
import { DATABASE, type Database } from "../db/database.module.js";
import { instanceSettings, projects, sessions, workspaceMembers } from "../db/schema.js";
import { CONFIG } from "../config/config.module.js";
import type { AppConfig } from "../config/env.js";
import { JobsService } from "../jobs/jobs.service.js";
import { RunnersService } from "../hosts/runners.service.js";
import { isAllowedOrigin, originsOf } from "./origin.js";
import { PUBSUB, type PubSub } from "./pubsub.js";
import { rejectUpgrade, UpgradeRouter } from "./upgrade-router.js";
import { WebSocket, WebSocketServer } from "ws";

/** Largest client message (subscription lists are small). */
const MAX_PAYLOAD_BYTES = 64 * 1024;
/** Close code when the stream's session is no longer valid (sign-out, expiry). */
export const STREAM_SESSION_ENDED_CODE = 4401;

/** State of a browser stream: whom it belongs to, with which session, what it subscribed to and when it was last checked. */
interface StreamState {
  readonly userId: string;
  readonly sessionId: string;
  readonly projectIds: Set<string>;
  checkedAt: number;
}

/**
 * Browser stream `/api/projects/stream` (FR-CHAT-01, FR-SRV-04b). The connection needs a valid session
 * (cookie) and an allowed origin. Only projects in whose workspace the user is a member can be subscribed to.
 *
 * Events arrive as IDs via pub/sub; this server loads the data from the database and sends it only to the
 * locally subscribed sockets.
 */
@Injectable()
export class ProjectStreamGateway implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly logger = new Logger("ProjectStream");
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD_BYTES });
  /** State per socket (including the subscribed projects). */
  private readonly subscriptions = new Map<WebSocket, StreamState>();
  /** Chain of the running re-checks (see `revalidateDue`). */
  private revalidation: Promise<void> = Promise.resolve();
  private unsubscribe: (() => void) | undefined;

  constructor(
    private readonly upgrades: UpgradeRouter,
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(PUBSUB) private readonly pubsub: PubSub,
    private readonly sessions: SessionService,
    private readonly chat: ChatService,
    private readonly jobs: JobsService,
    private readonly runners: RunnersService,
  ) {}

  onApplicationBootstrap(): void {
    this.upgrades.register(PROJECT_STREAM_PATH, (request, socket, head) => {
      this.handleUpgrade(request, socket, head).catch((error: unknown) => {
        this.logger.error(`Upgrade failed: ${error instanceof Error ? error.message : String(error)}`);
        socket.destroy();
      });
    });
    this.unsubscribe = this.pubsub.subscribe((event) => this.deliver(event));
  }

  beforeApplicationShutdown(): void {
    this.unsubscribe?.();
    for (const ws of this.subscriptions.keys()) {
      ws.close(1001, "Server is shutting down.");
    }
    this.subscriptions.clear();
    this.wss.close();
  }

  /** Check origin and session before the WebSocket is created; otherwise HTTP 403 or 401. */
  private async handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    const [settings] = await this.db.select({ publicUrl: instanceSettings.publicUrl }).from(instanceSettings).limit(1);
    if (!isAllowedOrigin(request.headers.origin, request.headers.host, originsOf(settings?.publicUrl))) {
      rejectUpgrade(socket, 403, "Forbidden");
      return;
    }
    const token = readCookie(request.headers.cookie, SESSION_COOKIE_NAME);
    const session = token === undefined ? undefined : await this.sessions.authenticate(token);
    if (session === undefined) {
      rejectUpgrade(socket, 401, "Unauthorized");
      return;
    }
    const { id: userId, sessionId } = session.user;
    this.wss.handleUpgrade(request, socket, head, (ws) => {
      this.accept(ws, userId, sessionId);
    });
  }

  private accept(ws: WebSocket, userId: string, sessionId: string): void {
    this.subscriptions.set(ws, { userId, sessionId, projectIds: new Set(), checkedAt: Date.now() });
    // Process a socket's messages one after another so that subscription and sign-out take effect in order.
    let queue: Promise<void> = Promise.resolve();
    ws.on("error", (error) => {
      this.logger.warn(`Socket error: ${error.message}`);
    });
    ws.on("message", (data, isBinary) => {
      queue = queue
        .then(() => this.onClientMessage(ws, userId, data, isBinary))
        .catch((error: unknown) => {
          this.logger.error(`Message not processed: ${error instanceof Error ? error.message : String(error)}`);
          ws.close(1011, "Internal error.");
        });
    });
    ws.on("close", () => {
      this.subscriptions.delete(ws);
    });
  }

  private async onClientMessage(ws: WebSocket, userId: string, data: unknown, isBinary: boolean): Promise<void> {
    const state = this.subscriptions.get(ws);
    if (state === undefined || ws.readyState !== WebSocket.OPEN) {
      return;
    }
    const subscribed = state.projectIds;
    const message = isBinary || !Buffer.isBuffer(data) ? undefined : parseWireMessage(ProjectClientMessage, data.toString("utf8"));
    if (message === undefined) {
      this.send(ws, { type: "error", code: "invalid_message", message: "Invalid message." });
      return;
    }
    if (message.type === "unsubscribe") {
      for (const projectId of message.projectIds) {
        subscribed.delete(projectId);
      }
    } else {
      const allowed = await this.memberProjects(userId, message.projectIds);
      const denied = message.projectIds.filter((projectId) => !allowed.has(projectId));
      for (const projectId of allowed) {
        subscribed.add(projectId);
      }
      if (denied.length > 0) {
        this.send(ws, { type: "error", code: "forbidden", message: "No access to these projects.", projectIds: denied });
      }
    }
    this.send(ws, { type: "subscribed", projectIds: [...subscribed] });
  }

  /** The projects from the list in whose workspace the user is a member. */
  private async memberProjects(userId: string, projectIds: readonly string[]): Promise<Set<string>> {
    const rows = await this.db
      .select({ id: projects.id })
      .from(projects)
      .innerJoin(workspaceMembers, and(eq(workspaceMembers.workspaceId, projects.workspaceId), eq(workspaceMembers.userId, userId)))
      .where(inArray(projects.id, [...projectIds]));
    return new Set(rows.map((row) => row.id));
  }

  /** Delivery of a pub/sub event to the locally subscribed sockets (data fresh from the database). */
  private async deliver(event: PubSubEvent): Promise<void> {
    switch (event.type) {
      case "sessionRevoked":
        this.closeWhere((state) => state.sessionId === event.sessionId);
        return;
      case "userSessionsRevoked":
        this.closeWhere((state) => state.userId === event.userId && state.sessionId !== event.exceptSessionId);
        return;
      case "workspaceMemberRemoved":
        await this.dropWorkspaceSubscriptions(event.workspaceId, event.userId);
        return;
      case "hostAssignJob":
      case "hostCancelJob":
      case "hostAgentResponse":
      case "hostMergeChangeSet":
      case "hostRefreshChangeSet":
      case "hostStartLogin":
      case "hostLoginCode":
      case "hostCancelLogin":
      case "hostRecheckLogins":
      case "hostStopRunner":
      case "hostRunnerLimits":
      case "hostRunConnector":
      case "hostCancelConnectorRun":
      case "hostDisconnect":
        return;
      default:
        break;
    }
    // Before delivery, check session and membership of the sockets whose last check was too long ago
    // (covers session expiry and removal from the workspace, even if an event was lost).
    await this.revalidateDue();
    const targets = [...this.subscriptions].filter(([, state]) => state.projectIds.has(event.projectId)).map(([ws]) => ws);
    if (targets.length === 0) {
      return;
    }
    const payload = await this.load(event);
    if (payload === undefined) {
      return;
    }
    const text = JSON.stringify(payload);
    for (const ws of targets) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(text);
      }
      if (event.type === "projectDeleted") {
        // The project no longer exists: end the subscription so that nothing orphaned is delivered any more.
        this.subscriptions.get(ws)?.projectIds.delete(event.projectId);
      }
    }
  }

  /** Closes all sockets matched by the filter (session ended). */
  private closeWhere(matches: (state: StreamState) => boolean): void {
    for (const [ws, state] of this.subscriptions) {
      if (matches(state)) {
        this.subscriptions.delete(ws);
        ws.close(STREAM_SESSION_ENDED_CODE, "The session has ended.");
      }
    }
  }

  /** Ends the user's subscriptions to projects of the workspace they were removed from. */
  private async dropWorkspaceSubscriptions(workspaceId: string, userId: string): Promise<void> {
    for (const [ws, state] of this.subscriptions) {
      if (state.userId !== userId || state.projectIds.size === 0) {
        continue;
      }
      const rows = await this.db
        .select({ id: projects.id })
        .from(projects)
        .where(and(eq(projects.workspaceId, workspaceId), inArray(projects.id, [...state.projectIds])));
      if (rows.length > 0) {
        for (const row of rows) {
          state.projectIds.delete(row.id);
        }
        this.send(ws, { type: "subscribed", projectIds: [...state.projectIds] });
      }
    }
  }

  /**
   * Checks sockets whose last check is older than `streamRevalidateMs`. Deliveries run in parallel; the checks
   * are therefore run one after another so that no delivery slips past a check that is still running.
   */
  private revalidateDue(): Promise<void> {
    const next = this.revalidation.then(() => this.revalidateNow());
    this.revalidation = next.catch(() => undefined);
    return next;
  }

  /** Session ended: close the socket; otherwise delete subscriptions without membership. */
  private async revalidateNow(): Promise<void> {
    const now = Date.now();
    for (const [ws, state] of this.subscriptions) {
      if (now - state.checkedAt < this.config.streamRevalidateMs) {
        continue;
      }
      state.checkedAt = now;
      const [session] = await this.db
        .select({ id: sessions.id })
        .from(sessions)
        .where(and(eq(sessions.id, state.sessionId), gt(sessions.expiresAt, new Date())))
        .limit(1);
      if (session === undefined) {
        this.subscriptions.delete(ws);
        ws.close(STREAM_SESSION_ENDED_CODE, "The session has ended.");
        continue;
      }
      if (state.projectIds.size > 0) {
        const allowed = await this.memberProjects(state.userId, [...state.projectIds]);
        const revoked = [...state.projectIds].filter((projectId) => !allowed.has(projectId));
        if (revoked.length > 0) {
          for (const projectId of revoked) {
            state.projectIds.delete(projectId);
          }
          this.send(ws, { type: "subscribed", projectIds: [...state.projectIds] });
        }
      }
    }
  }

  private async load(event: Extract<PubSubEvent, { projectId: string }>): Promise<ProjectEvent | undefined> {
    switch (event.type) {
      case "messageCreated": {
        const message = await this.chat.get(event.messageId);
        return message === undefined ? undefined : { type: "messageCreated", projectId: event.projectId, message };
      }
      case "messageUpdated": {
        const message = await this.chat.get(event.messageId);
        return message === undefined ? undefined : { type: "messageUpdated", projectId: event.projectId, message };
      }
      case "jobUpdated": {
        const job = await this.jobs.view(event.jobId);
        return job === undefined ? undefined : { type: "jobUpdated", projectId: event.projectId, job };
      }
      case "runnerUpdated": {
        const runner = await this.runners.get(event.runnerId).catch(() => undefined);
        return runner === undefined ? undefined : { type: "runnerUpdated", projectId: event.projectId, runner };
      }
      case "projectDeleted":
        return { type: "projectDeleted", projectId: event.projectId };
      case "chatsChanged":
        return { type: "chatsChanged", projectId: event.projectId };
      case "schedulesChanged":
        return { type: "schedulesChanged", projectId: event.projectId };
      case "knowledgeChanged":
        return { type: "knowledgeChanged", projectId: event.projectId };
      case "knowledgeSourcesChanged":
        return { type: "knowledgeSourcesChanged", projectId: event.projectId, sourceId: event.sourceId };
      case "boardChanged":
        // Only the version: the browser reloads the changes via the REST interface.
        return { type: "boardChanged", projectId: event.projectId, boardId: event.boardId, version: event.version };
      case "boardsChanged":
        return { type: "boardsChanged", projectId: event.projectId };
      case "jobOutput":
        // Only IDs: the browser reloads the blocks from its last `seq` via the REST interface.
        return { type: "jobOutput", projectId: event.projectId, jobId: event.jobId, seq: event.seq };
    }
  }

  private send(ws: WebSocket, message: ProjectServerMessage): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(message));
    }
  }
}
