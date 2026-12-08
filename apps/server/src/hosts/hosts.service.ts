import { randomBytes } from "node:crypto";
import { ForbiddenException, GoneException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { type CreateRegistrationTokenResponse, type EnrollHostRequest, type EnrollHostResponse, type Host, HostCloseCode, type OkResponse, type UpdateHostRequest } from "@orca/protocol";
import { and, count, desc, eq, inArray, isNull } from "drizzle-orm";
import { AuditService } from "../audit/audit.service.js";
import { hashToken } from "../auth/session.service.js";
import { toIso } from "../common/time.js";
import { CONFIG } from "../config/config.module.js";
import type { AppConfig } from "../config/env.js";
import { DATABASE, type Database } from "../db/database.module.js";
import { hostRegistrationTokens, type Host as HostRow, hosts, instanceSettings, runners, users, workspaceMembers } from "../db/schema.js";
import type { WorkspaceMembership } from "../workspaces/workspace-access.guard.js";
import { HostConnections } from "./host-connections.js";

const HOUR_MS = 60 * 60 * 1000;
export const REGISTRATION_TOKEN_LIFETIME_MS = HOUR_MS;
const ACTIVE_RUNNER_STATES = ["starting", "running"] as const;

@Injectable()
export class HostsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly audit: AuditService,
    private readonly connections: HostConnections,
  ) {}

  /** FR-HOST-01: Der Klartext-Token steckt nur im zurückgegebenen Befehl, gespeichert wird sein SHA-256. */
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
    return { join: `orca-host join ${publicUrl}/hosts/join/${token}`, expiresAt: toIso(expiresAt) };
  }

  /** FR-HOST-02: tauscht den einmaligen Token gegen ein langlebiges Host-Token. Unbekannt 404, abgelaufen/benutzt 410. */
  async enroll(request: EnrollHostRequest): Promise<EnrollHostResponse> {
    const hostToken = randomBytes(32).toString("base64url");
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(hostRegistrationTokens)
        .where(eq(hostRegistrationTokens.tokenHash, hashToken(request.registrationToken)))
        .for("update");
      if (row === undefined) {
        throw new NotFoundException("Registrierungs-Token nicht gefunden.");
      }
      if (row.usedAt !== null) {
        throw new GoneException("Dieser Registrierungs-Token wurde bereits verwendet.");
      }
      if (row.expiresAt <= new Date()) {
        throw new GoneException("Dieser Registrierungs-Token ist abgelaufen. Bitte im Web-UI einen neuen erzeugen.");
      }
      const [member] = await tx
        .select({ userId: workspaceMembers.userId })
        .from(workspaceMembers)
        .where(and(eq(workspaceMembers.workspaceId, row.workspaceId), eq(workspaceMembers.userId, row.userId)))
        .limit(1);
      if (member === undefined) {
        throw new GoneException("Der Benutzer ist nicht mehr Mitglied dieses Workspace.");
      }
      const [host] = await tx
        .insert(hosts)
        .values({ ownerUserId: row.userId, workspaceId: row.workspaceId, name: request.name, tokenHash: hashToken(hostToken) })
        .returning({ id: hosts.id });
      if (host === undefined) {
        throw new Error("Host nicht angelegt.");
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

  /** FR-HOST-04: alle nicht widerrufenen Hosts des Workspaces mit Status und Besitzer. */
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

  /** FR-HOST-05/06: Pausieren und Runner-Limit, nur durch den Besitzer. */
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
      throw new NotFoundException("Host nicht gefunden.");
    }
    this.connections.send(hostId, { type: "settings", maxRunners: updated.maxRunners, paused: updated.status === "paused" });
    const [owner] = await this.db.select({ name: users.displayName }).from(users).where(eq(users.id, updated.ownerUserId)).limit(1);
    const active = await this.activeRunnerCounts([hostId]);
    return toHost(updated, owner?.name ?? "", active.get(hostId) ?? 0);
  }

  /** FR-HOST-06: widerruft das Token, stoppt die Runner und trennt die Verbindung. */
  async revoke(membership: WorkspaceMembership, hostId: string): Promise<OkResponse> {
    const current = await this.findOwned(membership, hostId);
    await this.db.transaction(async (tx) => {
      const now = new Date();
      await tx.update(hosts).set({ revokedAt: now, status: "offline" }).where(eq(hosts.id, hostId));
      await tx
        .update(runners)
        .set({ state: "stopped", stoppedAt: now })
        .where(and(eq(runners.hostId, hostId), inArray(runners.state, ACTIVE_RUNNER_STATES)));
      await this.audit.record(tx, {
        workspaceId: membership.workspaceId,
        actorUserId: membership.userId,
        action: "host.revoked",
        target: { hostId, name: current.name },
      });
    });
    this.connections.disconnect(hostId, HostCloseCode.revoked, "Der Host wurde entfernt, das Token ist ungültig.");
    return { ok: true };
  }

  /** `true`, wenn der letzte Heartbeat innerhalb des Offline-Timeouts liegt. */
  private isFresh(host: HostRow): boolean {
    return host.lastSeenAt !== null && Date.now() - host.lastSeenAt.getTime() < this.config.hostOfflineTimeoutMs;
  }

  /** Host im Workspace und nicht widerrufen, sonst 404; gehört er einem anderen Mitglied, 403. */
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
      throw new ForbiddenException("Das ist nicht Ihr Host. Nur der Besitzer kann ihn ändern.");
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


