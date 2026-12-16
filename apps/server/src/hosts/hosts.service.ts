import { randomBytes } from "node:crypto";
import { ForbiddenException, GoneException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { type CreateRegistrationTokenResponse, type EnrollHostRequest, type EnrollHostResponse, type Host, HostCloseCode, hostSetupCommands, type OkResponse, type UpdateHostRequest } from "@orca/protocol";
import { and, count, desc, eq, inArray, isNull } from "drizzle-orm";
import { AuditService } from "../audit/audit.service.js";
import { hashToken } from "../auth/session.service.js";
import { toIso } from "../common/time.js";
import { CONFIG } from "../config/config.module.js";
import type { AppConfig } from "../config/env.js";
import { DATABASE, type Database, type Transaction } from "../db/database.module.js";
import { hostRegistrationTokens, type Host as HostRow, hosts, instanceSettings, runners, users, workspaceMembers } from "../db/schema.js";
import { JobsService } from "../jobs/jobs.service.js";
import { PUBSUB, type PubSub } from "../realtime/pubsub.js";
import { MANAGER_ROLES, type WorkspaceMembership } from "../workspaces/workspace-access.guard.js";
import { HostConnections } from "./host-connections.js";

const HOUR_MS = 60 * 60 * 1000;
export const REGISTRATION_TOKEN_LIFETIME_MS = HOUR_MS;
const ACTIVE_RUNNER_STATES = ["starting", "running"] as const;

/** A runner stopped on revocation. */
export interface StoppedRunner {
  readonly id: string;
  readonly projectId: string;
  readonly hostId: string;
}

/** Result of `HostsService.revokeAllOfUser`, to be passed to `finishRevocation` after the commit. */
export interface RevokedHosts {
  readonly hostIds: readonly string[];
  readonly runners: readonly StoppedRunner[];
}

@Injectable()
export class HostsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly audit: AuditService,
    private readonly connections: HostConnections,
    private readonly jobs: JobsService,
    @Inject(PUBSUB) private readonly pubsub: PubSub,
  ) {}

  /** FR-HOST-01: the plaintext token is only in the returned command, its SHA-256 is stored. */
  async createRegistrationToken(membership: WorkspaceMembership): Promise<CreateRegistrationTokenResponse> {
    const token = randomBytes(32).toString("base64url");
    const expiresAt = new Date(Date.now() + REGISTRATION_TOKEN_LIFETIME_MS);
    await this.db.insert(hostRegistrationTokens).values({
      workspaceId: membership.workspaceId,
      userId: membership.userId,
      tokenHash: hashToken(token),
      expiresAt,
    });
    const [settings] = await this.db.select({ publicUrl: instanceSettings.publicUrl }).from(instanceSettings).limit(1);
    const publicUrl = (settings?.publicUrl ?? this.config.defaultBaseUrl).replace(/\/+$/, "");
    const joinUrl = `${publicUrl}/hosts/join/${token}`;
    return { join: `orca-host join ${joinUrl}`, setup: hostSetupCommands(joinUrl, this.config.version), expiresAt: toIso(expiresAt) };
  }

  /** FR-HOST-02: exchanges the one-time token for a long-lived host token. Unknown 404, expired/used 410. */
  async enroll(request: EnrollHostRequest): Promise<EnrollHostResponse> {
    const hostToken = randomBytes(32).toString("base64url");
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(hostRegistrationTokens)
        .where(eq(hostRegistrationTokens.tokenHash, hashToken(request.registrationToken)))
        .for("update");
      if (row === undefined) {
        throw new NotFoundException("Registration token not found.");
      }
      if (row.usedAt !== null) {
        throw new GoneException("This registration token has already been used.");
      }
      if (row.expiresAt <= new Date()) {
        throw new GoneException("This registration token has expired. Please create a new one in the web UI.");
      }
      const [member] = await tx
        .select({ userId: workspaceMembers.userId })
        .from(workspaceMembers)
        .where(and(eq(workspaceMembers.workspaceId, row.workspaceId), eq(workspaceMembers.userId, row.userId)))
        .limit(1);
      if (member === undefined) {
        throw new GoneException("The user is no longer a member of this workspace.");
      }
      const [host] = await tx
        .insert(hosts)
        .values({ ownerUserId: row.userId, workspaceId: row.workspaceId, name: request.name, tokenHash: hashToken(hostToken) })
        .returning({ id: hosts.id });
      if (host === undefined) {
        throw new Error("Host not created.");
      }
      await tx.update(hostRegistrationTokens).set({ usedAt: new Date() }).where(eq(hostRegistrationTokens.id, row.id));
      await this.audit.record(tx, {
        workspaceId: row.workspaceId,
        actorUserId: row.userId,
        action: "host.enrolled",
        target: { hostId: host.id, name: request.name },
      });
      return { hostId: host.id, hostToken, workspaceId: row.workspaceId };
    });
  }

  /** FR-HOST-04: all non-revoked hosts of the workspace with status and owner. */
  async list(workspaceId: string): Promise<Host[]> {
    const rows = await this.db
      .select({ host: hosts, ownerName: users.displayName })
      .from(hosts)
      .innerJoin(users, eq(users.id, hosts.ownerUserId))
      .where(and(eq(hosts.workspaceId, workspaceId), isNull(hosts.revokedAt)))
      .orderBy(desc(hosts.createdAt), desc(hosts.id));
    const active = await this.activeRunnerCounts(rows.map((row) => row.host.id));
    return rows.map((row) => toHost(row.host, row.ownerName, active.get(row.host.id) ?? 0));
  }

  /** FR-HOST-05/06: pause and runner limit, by the owner only. */
  async update(membership: WorkspaceMembership, hostId: string, request: UpdateHostRequest): Promise<Host> {
    const current = await this.findOwned(membership, hostId);
    const paused = request.paused ?? current.status === "paused";
    const status = paused ? "paused" : this.isFresh(current) ? "online" : "offline";
    const [updated] = await this.db
      .update(hosts)
      .set({ status, ...(request.maxRunners === undefined ? {} : { maxRunners: request.maxRunners }) })
      .where(eq(hosts.id, hostId))
      .returning();
    if (updated === undefined) {
      throw new NotFoundException("Host not found.");
    }
    this.connections.send(hostId, { type: "settings", maxRunners: updated.maxRunners, paused: updated.status === "paused" });
    const [owner] = await this.db.select({ name: users.displayName }).from(users).where(eq(users.id, updated.ownerUserId)).limit(1);
    const active = await this.activeRunnerCounts([hostId]);
    return toHost(updated, owner?.name ?? "", active.get(hostId) ?? 0);
  }

  /** FR-HOST-06: revokes the token, stops the runners and closes the connection. Owner, owners and admins may do that. */
  async revoke(membership: WorkspaceMembership, hostId: string): Promise<OkResponse> {
    const current = await this.findManageable(membership, hostId);
    const stopped = await this.db.transaction((tx) => this.revokeHosts(tx, [current], membership));
    await this.finishRevocation({ hostIds: [hostId], runners: stopped.flat() });
    return { ok: true };
  }

  /**
   * Revokes in the transaction all hosts of a user in the workspace (the user is being removed). The
   * result goes to `finishRevocation` after the commit.
   */
  async revokeAllOfUser(tx: Transaction, workspaceId: string, userId: string, actorUserId: string): Promise<RevokedHosts> {
    const owned = await tx
      .select()
      .from(hosts)
      .where(and(eq(hosts.workspaceId, workspaceId), eq(hosts.ownerUserId, userId), isNull(hosts.revokedAt)));
    const stopped = await this.revokeHosts(tx, owned, { workspaceId, userId: actorUserId });
    return { hostIds: owned.map((host) => host.id), runners: stopped.flat() };
  }

  /** After the commit: close the connection (also on other replicas), stop runners, reschedule jobs. */
  async finishRevocation({ hostIds, runners: stopped }: RevokedHosts): Promise<void> {
    for (const hostId of hostIds) {
      this.connections.disconnect(hostId, HostCloseCode.revoked, "The host was removed, the token is invalid.");
      await this.pubsub.publish({ type: "hostDisconnect", hostId });
    }
    for (const runner of stopped) {
      await this.pubsub.publish({ type: "hostStopRunner", hostId: runner.hostId, runnerId: runner.id });
      await this.pubsub.publish({ type: "runnerUpdated", projectId: runner.projectId, runnerId: runner.id });
    }
    await this.jobs.releaseRunners(
      stopped.map((runner) => runner.id),
      "Host removed",
    );
  }

  /** Sets `revokedAt`, stops the active runners and writes the audit log; returns the stopped runners per host. */
  private async revokeHosts(tx: Transaction, targets: readonly HostRow[], actor: Pick<WorkspaceMembership, "workspaceId" | "userId">): Promise<StoppedRunner[][]> {
    const result: StoppedRunner[][] = [];
    for (const host of targets) {
      const now = new Date();
      await tx.update(hosts).set({ revokedAt: now, status: "offline" }).where(eq(hosts.id, host.id));
      const stopped = await tx
        .update(runners)
        .set({ state: "stopped", stoppedAt: now })
        .where(and(eq(runners.hostId, host.id), inArray(runners.state, ACTIVE_RUNNER_STATES)))
        .returning({ id: runners.id, projectId: runners.projectId, hostId: runners.hostId });
      await this.audit.record(tx, {
        workspaceId: actor.workspaceId,
        actorUserId: actor.userId,
        action: "host.revoked",
        target: { hostId: host.id, name: host.name },
      });
      result.push(stopped);
    }
    return result;
  }

  /** `true` if the last heartbeat is within the offline timeout. */
  private isFresh(host: HostRow): boolean {
    return host.lastSeenAt !== null && Date.now() - host.lastSeenAt.getTime() < this.config.hostOfflineTimeoutMs;
  }

  /** Host in the workspace and not revoked, otherwise 404; if it belongs to another member, 403. */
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
      throw new ForbiddenException("This is not your host. Only the owner can change it.");
    }
    return row;
  }

  /** Like `findOwned`, but owners and admins of the workspace may also manage another member's host. */
  private async findManageable(membership: WorkspaceMembership, hostId: string): Promise<HostRow> {
    if (!MANAGER_ROLES.includes(membership.role)) {
      return this.findOwned(membership, hostId);
    }
    const [row] = await this.db
      .select()
      .from(hosts)
      .where(and(eq(hosts.id, hostId), eq(hosts.workspaceId, membership.workspaceId), isNull(hosts.revokedAt)))
      .limit(1);
    if (row === undefined) {
      throw new NotFoundException("Host not found.");
    }
    return row;
  }

  private async activeRunnerCounts(hostIds: readonly string[]): Promise<Map<string, number>> {
    if (hostIds.length === 0) {
      return new Map();
    }
    const rows = await this.db
      .select({ hostId: runners.hostId, total: count() })
      .from(runners)
      .where(and(inArray(runners.hostId, [...hostIds]), inArray(runners.state, ACTIVE_RUNNER_STATES)))
      .groupBy(runners.hostId);
    return new Map(rows.map((row) => [row.hostId, row.total]));
  }
}

function toHost(row: HostRow, ownerName: string, activeRunners: number): Host {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    name: row.name,
    ownerId: row.ownerUserId,
    ownerName,
    status: row.status,
    capabilities: row.capabilities,
    resources: row.resources,
    version: row.version,
    maxRunners: row.maxRunners,
    activeRunners,
    lastSeenAt: row.lastSeenAt === null ? null : toIso(row.lastSeenAt),
    logins: row.agentLogins,
    createdAt: toIso(row.createdAt),
  };
}


