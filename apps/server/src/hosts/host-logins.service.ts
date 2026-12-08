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

/** Beendete Abläufe werden nach dieser Zeit gelöscht. */
const FLOW_RETENTION_MS = 60 * 60 * 1000;

/**
 * Anmeldungen der CLIs auf einem Host: Status übernehmen, den der Host meldet, und Anmeldeabläufe zwischen Web-UI und
 * Host vermitteln. Nur der Besitzer des Hosts darf sich anmelden; die Zugangsdaten bleiben auf dem Host.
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

  /** Status vom Host; ist ein abgelaufener Login wieder gültig, laufen wartende Jobs weiter. */
  async applyLogins(hostId: string, message: AgentLoginsMessage): Promise<void> {
    const [current] = await this.db.select({ agentLogins: hosts.agentLogins }).from(hosts).where(eq(hosts.id, hostId)).limit(1);
    await this.db.update(hosts).set({ agentLogins: message.logins }).where(eq(hosts.id, hostId));
    if (renewedProviders(current?.agentLogins ?? null, message.logins).length > 0) {
      await this.jobs.scheduleHostProjects(hostId);
    }
  }

  /** Zwischenstand eines Ablaufs vom Host; Meldungen zu fremden oder beendeten Abläufen bleiben wirkungslos. */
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

  /** Startet eine Anmeldung auf dem Host (nur Besitzer, Host verbunden und aktuell genug). */
  async start(membership: WorkspaceMembership, hostId: string, provider: LoginProvider): Promise<LoginFlow> {
    const host = await this.findOwned(membership, hostId);
    if (host.agentLogins === null) {
      throw new ConflictException("Dieser Host kennt die Anmeldung aus hello-orca noch nicht. Bitte orca-host aktualisieren und neu starten.");
    }
    if (!this.isFresh(host)) {
      throw new ConflictException("Der Host ist nicht verbunden. Bitte orca-host auf dem Rechner starten.");
    }
    await this.db.delete(hostLoginFlows).where(lt(hostLoginFlows.updatedAt, new Date(Date.now() - FLOW_RETENTION_MS)));
    const [flow] = await this.db.insert(hostLoginFlows).values({ hostId, userId: membership.userId, provider, needsCode: provider === "claude" }).returning();
    if (flow === undefined) {
      throw new Error("Anmeldung nicht angelegt.");
    }
    await this.deliver(hostId, { type: "startLogin", flowId: flow.id, provider }, { type: "hostStartLogin", hostId, flowId: flow.id });
    return toFlow(flow);
  }

  async get(membership: WorkspaceMembership, hostId: string, flowId: string): Promise<LoginFlow> {
    await this.findOwned(membership, hostId);
    return toFlow(await this.findFlow(hostId, flowId));
  }

  /** Bestätigungscode von Claude an den Host weiterreichen; er wird nicht gespeichert. */
  async submitCode(membership: WorkspaceMembership, hostId: string, flowId: string, code: string): Promise<LoginFlow> {
    await this.findOwned(membership, hostId);
    const flow = await this.findFlow(hostId, flowId);
    if (!flow.needsCode || (flow.state !== "waiting" && flow.state !== "verifying")) {
      throw new ConflictException("Diese Anmeldung erwartet gerade keinen Code.");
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

  /** Anmeldungen neu prüfen (z. B. nach einer Anmeldung im Terminal): Der Host vergisst Abweisungen und meldet neu. */
  async recheck(membership: WorkspaceMembership, hostId: string): Promise<OkResponse> {
    const host = await this.findOwned(membership, hostId);
    if (!this.isFresh(host)) {
      throw new ConflictException("Der Host ist nicht verbunden. Bitte orca-host auf dem Rechner starten.");
    }
    await this.deliver(hostId, { type: "recheckLogins" }, { type: "hostRecheckLogins", hostId });
    return { ok: true };
  }

  /** Nachricht für den Socket dieser Replika zu einem Pub/Sub-Ereignis (`startLogin` liest den Anbieter aus der Datenbank). */
  async startMessage(hostId: string, flowId: string): Promise<ServerToHostMessage | undefined> {
    const [flow] = await this.db
      .select()
      .from(hostLoginFlows)
      .where(and(eq(hostLoginFlows.id, flowId), eq(hostLoginFlows.hostId, hostId)))
      .limit(1);
    return flow === undefined || isFinishedLoginFlow(flow.state) ? undefined : { type: "startLogin", flowId, provider: flow.provider };
  }

  /** Direkt senden, wenn der Host an dieser Replika hängt; sonst über Pub/Sub an die Replika mit dem Socket. */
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
      throw new NotFoundException("Host nicht gefunden.");
    }
    if (row.ownerUserId !== membership.userId) {
      throw new ForbiddenException("Anmelden kann sich nur der Besitzer des Hosts.");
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
      throw new NotFoundException("Anmeldung nicht gefunden.");
    }
    return flow;
  }
}

/** Anbieter, die vorher abgelaufen waren und jetzt nicht mehr. */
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
