import { ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import {
  type AgentLoginsMessage,
  type AgentLoginStatus,
  isFinishedLoginFlow,
  type LoginFlow,
  type LoginFlowMessage,
  type LoginProvider,
  type OkResponse,
  type ServerToHostMessage,
} from "@orca/protocol";
import { and, eq, isNull, lt } from "drizzle-orm";
import { toIso } from "../common/time.js";
import { CONFIG } from "../config/config.module.js";
import type { AppConfig } from "../config/env.js";
import { DATABASE, type Database } from "../db/database.module.js";
import { type Host as HostRow, type HostLoginFlow, hostLoginFlows, hosts } from "../db/schema.js";
import { JobsService } from "../jobs/jobs.service.js";
import { PUBSUB, type PubSub } from "../realtime/pubsub.js";
import type { WorkspaceMembership } from "../workspaces/workspace-access.guard.js";
import { HostConnections } from "./host-connections.js";

/** Finished flows are deleted after this time. */
const FLOW_RETENTION_MS = 60 * 60 * 1000;

/**
 * Sign-ins of the CLIs on a host: take over the status the host reports, and relay sign-in flows between web UI and
 * host. Only the host's owner may sign in; the credentials stay on the host.
 */
@Injectable()
export class HostLoginsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(PUBSUB) private readonly pubsub: PubSub,
    private readonly connections: HostConnections,
    private readonly jobs: JobsService,
  ) {}

  /** Status from the host; if an expired login is valid again, waiting jobs continue. */
  async applyLogins(hostId: string, message: AgentLoginsMessage): Promise<void> {
    const [current] = await this.db.select({ agentLogins: hosts.agentLogins }).from(hosts).where(eq(hosts.id, hostId)).limit(1);
    await this.db.update(hosts).set({ agentLogins: message.logins }).where(eq(hosts.id, hostId));
    if (renewedProviders(current?.agentLogins ?? null, message.logins).length > 0) {
      await this.jobs.scheduleHostProjects(hostId);
    }
  }

  /** Intermediate state of a flow from the host; messages about foreign or finished flows have no effect. */
  async applyFlow(hostId: string, message: LoginFlowMessage): Promise<void> {
    await this.db
      .update(hostLoginFlows)
      .set({
        state: message.state,
        url: message.url ?? null,
        userCode: message.userCode ?? null,
        needsCode: message.needsCode,
        error: message.error ?? null,
        updatedAt: new Date(),
      })
      .where(and(eq(hostLoginFlows.id, message.flowId), eq(hostLoginFlows.hostId, hostId)));
  }

  /** Starts a sign-in on the host (owner only, host connected and recent enough). */
  async start(membership: WorkspaceMembership, hostId: string, provider: LoginProvider): Promise<LoginFlow> {
    const host = await this.findOwned(membership, hostId);
    if (host.agentLogins === null) {
      throw new ConflictException("This host does not yet know the sign-in from hello-orca. Please update orca-host and restart it.");
    }
    if (!this.isFresh(host)) {
      throw new ConflictException("The host is not connected. Please start orca-host on the machine.");
    }
    await this.db.delete(hostLoginFlows).where(lt(hostLoginFlows.updatedAt, new Date(Date.now() - FLOW_RETENTION_MS)));
    const [flow] = await this.db.insert(hostLoginFlows).values({ hostId, userId: membership.userId, provider, needsCode: provider === "claude" }).returning();
    if (flow === undefined) {
      throw new Error("Sign-in not created.");
    }
    await this.deliver(hostId, { type: "startLogin", flowId: flow.id, provider }, { type: "hostStartLogin", hostId, flowId: flow.id });
    return toFlow(flow);
  }

  async get(membership: WorkspaceMembership, hostId: string, flowId: string): Promise<LoginFlow> {
    await this.findOwned(membership, hostId);
    return toFlow(await this.findFlow(hostId, flowId));
  }

  /** Pass Claude's confirmation code on to the host; it is not stored. */
  async submitCode(membership: WorkspaceMembership, hostId: string, flowId: string, code: string): Promise<LoginFlow> {
    await this.findOwned(membership, hostId);
    const flow = await this.findFlow(hostId, flowId);
    if (!flow.needsCode || (flow.state !== "waiting" && flow.state !== "verifying")) {
      throw new ConflictException("This sign-in is not expecting a code right now.");
    }
    await this.deliver(hostId, { type: "loginCode", flowId, code }, { type: "hostLoginCode", hostId, flowId, code });
    const [updated] = await this.db
      .update(hostLoginFlows)
      .set({ state: "verifying", error: null, updatedAt: new Date() })
      .where(eq(hostLoginFlows.id, flowId))
      .returning();
    return toFlow(updated ?? flow);
  }

  async cancel(membership: WorkspaceMembership, hostId: string, flowId: string): Promise<LoginFlow> {
    await this.findOwned(membership, hostId);
    const flow = await this.findFlow(hostId, flowId);
    if (isFinishedLoginFlow(flow.state)) {
      return toFlow(flow);
    }
    await this.deliver(hostId, { type: "cancelLogin", flowId }, { type: "hostCancelLogin", hostId, flowId });
    const [updated] = await this.db
      .update(hostLoginFlows)
      .set({ state: "cancelled", updatedAt: new Date() })
      .where(eq(hostLoginFlows.id, flowId))
      .returning();
    return toFlow(updated ?? flow);
  }

  /** Re-check sign-ins (e.g. after a sign-in in the terminal): the host forgets rejections and reports anew. */
  async recheck(membership: WorkspaceMembership, hostId: string): Promise<OkResponse> {
    const host = await this.findOwned(membership, hostId);
    if (!this.isFresh(host)) {
      throw new ConflictException("The host is not connected. Please start orca-host on the machine.");
    }
    await this.deliver(hostId, { type: "recheckLogins" }, { type: "hostRecheckLogins", hostId });
    return { ok: true };
  }

  /** Message for this replica's socket for a pub/sub event (`startLogin` reads the provider from the database). */
  async startMessage(hostId: string, flowId: string): Promise<ServerToHostMessage | undefined> {
    const [flow] = await this.db
      .select()
      .from(hostLoginFlows)
      .where(and(eq(hostLoginFlows.id, flowId), eq(hostLoginFlows.hostId, hostId)))
      .limit(1);
    return flow === undefined || isFinishedLoginFlow(flow.state) ? undefined : { type: "startLogin", flowId, provider: flow.provider };
  }

  /** Send directly if the host is attached to this replica; otherwise via pub/sub to the replica with the socket. */
  private async deliver(hostId: string, message: ServerToHostMessage, event: Parameters<PubSub["publish"]>[0]): Promise<void> {
    if (this.connections.send(hostId, message)) {
      return;
    }
    await this.pubsub.publish(event);
  }

  private isFresh(host: HostRow): boolean {
    return host.status !== "offline" && host.lastSeenAt !== null && Date.now() - host.lastSeenAt.getTime() < this.config.hostOfflineTimeoutMs;
  }

  private async findOwned(membership: WorkspaceMembership, hostId: string): Promise<HostRow> {
    const [row] = await this.db
      .select()
      .from(hosts)
      .where(and(eq(hosts.id, hostId), eq(hosts.workspaceId, membership.workspaceId), isNull(hosts.revokedAt)))
      .limit(1);
    if (row === undefined) {
      throw new NotFoundException("Host not found.");
    }
    if (row.ownerUserId !== membership.userId) {
      throw new ForbiddenException("Only the host's owner can sign in.");
    }
    return row;
  }

  private async findFlow(hostId: string, flowId: string): Promise<HostLoginFlow> {
    const [flow] = await this.db
      .select()
      .from(hostLoginFlows)
      .where(and(eq(hostLoginFlows.id, flowId), eq(hostLoginFlows.hostId, hostId)))
      .limit(1);
    if (flow === undefined) {
      throw new NotFoundException("Sign-in not found.");
    }
    return flow;
  }
}

/** Providers that were expired before and are no longer. */
export function renewedProviders(before: readonly AgentLoginStatus[] | null, after: readonly AgentLoginStatus[]): LoginProvider[] {
  const expiredBefore = new Set((before ?? []).filter((login) => login.state === "expired").map((login) => login.provider));
  return after.filter((login) => expiredBefore.has(login.provider) && login.state !== "expired").map((login) => login.provider);
}

function toFlow(row: HostLoginFlow): LoginFlow {
  return {
    id: row.id,
    hostId: row.hostId,
    provider: row.provider,
    state: row.state,
    needsCode: row.needsCode,
    ...(row.url === null ? {} : { url: row.url }),
    ...(row.userCode === null ? {} : { userCode: row.userCode }),
    ...(row.error === null ? {} : { error: row.error }),
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  };
}
