import { ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import type { OkResponse, WorkspaceDetail, WorkspaceMember, WorkspaceRole, WorkspaceSummary } from "@orca/protocol";
import { and, asc, count, eq } from "drizzle-orm";
import { AuditService } from "../audit/audit.service.js";
import { DATABASE, type Database, type Transaction } from "../db/database.module.js";
import { users, workspaceMembers, workspaces } from "../db/schema.js";
import { HostsService, type RevokedHosts } from "../hosts/hosts.service.js";
import { PUBSUB, type PubSub } from "../realtime/pubsub.js";
import type { WorkspaceMembership } from "./workspace-access.guard.js";

@Injectable()
export class WorkspacesService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
    private readonly hosts: HostsService,
    @Inject(PUBSUB) private readonly pubsub: PubSub,
  ) {}

  async listFor(userId: string): Promise<WorkspaceSummary[]> {
    return this.db
      .select({ id: workspaces.id, name: workspaces.name, role: workspaceMembers.role })
      .from(workspaceMembers)
      .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
      .where(eq(workspaceMembers.userId, userId))
      .orderBy(asc(workspaces.name), asc(workspaces.id));
  }

  /** FR-WS-01: Der Ersteller wird Owner. */
  async create(userId: string, name: string): Promise<WorkspaceSummary> {
    return this.db.transaction(async (tx) => {
      const [workspace] = await tx.insert(workspaces).values({ name }).returning();
      if (workspace === undefined) {
        throw new Error("Workspace nicht angelegt.");
      }
      await tx.insert(workspaceMembers).values({ workspaceId: workspace.id, userId, role: "owner" });
      return { id: workspace.id, name: workspace.name, role: "owner" };
    });
  }

  async detail(membership: WorkspaceMembership): Promise<WorkspaceDetail> {
    const [workspace] = await this.db.select().from(workspaces).where(eq(workspaces.id, membership.workspaceId)).limit(1);
    if (workspace === undefined) {
      throw new NotFoundException();
    }
    const members = await this.db
      .select({ userId: users.id, email: users.email, displayName: users.displayName, handle: users.handle, role: workspaceMembers.role })
      .from(workspaceMembers)
      .innerJoin(users, eq(users.id, workspaceMembers.userId))
      .where(eq(workspaceMembers.workspaceId, membership.workspaceId))
      .orderBy(asc(users.displayName), asc(users.id));
    return { id: workspace.id, name: workspace.name, role: membership.role, members };
  }

  /**
   * FR-WS-04: Rolle ändern. Nur Owner dürfen Owner ernennen oder ändern; der letzte Owner bleibt Owner.
   * Die Sperre auf der Workspace-Zeile serialisiert parallele Änderungen, damit der Schutz nicht umgangen werden kann.
   */
  async changeRole(actor: WorkspaceMembership, targetUserId: string, role: WorkspaceRole): Promise<WorkspaceMember> {
    return this.db.transaction(async (tx) => {
      await this.lockWorkspace(tx, actor.workspaceId);
      const target = await this.findMember(tx, actor.workspaceId, targetUserId);
      if (target.role !== role) {
        if (actor.role !== "owner" && (target.role === "owner" || role === "owner")) {
          throw new ForbiddenException("Nur Owner dürfen Owner-Rollen vergeben oder ändern.");
        }
        if (target.role === "owner") {
          await this.assertAnotherOwner(tx, actor.workspaceId, "Der letzte Owner kann nicht herabgestuft werden.");
        }
        await tx
          .update(workspaceMembers)
          .set({ role })
          .where(and(eq(workspaceMembers.workspaceId, actor.workspaceId), eq(workspaceMembers.userId, targetUserId)));
        await this.audit.record(tx, {
          workspaceId: actor.workspaceId,
          actorUserId: actor.userId,
          action: "member.role_changed",
          target: { userId: targetUserId, from: target.role, to: role },
        });
      }
      return { userId: target.userId, email: target.email, displayName: target.displayName, handle: target.handle, role };
    });
  }

  /** FR-WS-04: Mitglied entfernen (auch sich selbst); der letzte Owner kann nicht entfernt werden. */
  async removeMember(actor: WorkspaceMembership, targetUserId: string): Promise<OkResponse> {
    const revoked = await this.db.transaction(async (tx): Promise<RevokedHosts> => {
      await this.lockWorkspace(tx, actor.workspaceId);
      const target = await this.findMember(tx, actor.workspaceId, targetUserId);
      if (target.role === "owner") {
        if (actor.role !== "owner") {
          throw new ForbiddenException("Nur Owner dürfen Owner entfernen.");
        }
        await this.assertAnotherOwner(tx, actor.workspaceId, "Der letzte Owner kann nicht entfernt werden.");
      }
      await tx
        .delete(workspaceMembers)
        .where(and(eq(workspaceMembers.workspaceId, actor.workspaceId), eq(workspaceMembers.userId, targetUserId)));
      await this.audit.record(tx, {
        workspaceId: actor.workspaceId,
        actorUserId: actor.userId,
        action: "member.removed",
        target: { userId: targetUserId, role: target.role },
      });
      // Die Hosts des Mitglieds verlieren mit der Mitgliedschaft ihren Zugriff (Token, Runner, Jobs).
      return this.hosts.revokeAllOfUser(tx, actor.workspaceId, targetUserId, actor.userId);
    });
    await this.hosts.finishRevocation(revoked);
    // Live-Streams des Mitglieds auf Projekte dieses Workspace enden (auf allen Replikas).
    await this.pubsub.publish({ type: "workspaceMemberRemoved", workspaceId: actor.workspaceId, userId: targetUserId });
    return { ok: true };
  }

  private async lockWorkspace(tx: Transaction, workspaceId: string): Promise<void> {
    await tx.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.id, workspaceId)).for("update");
  }

  private async findMember(tx: Transaction, workspaceId: string, userId: string): Promise<WorkspaceMember> {
    const [member] = await tx
      .select({ userId: users.id, email: users.email, displayName: users.displayName, handle: users.handle, role: workspaceMembers.role })
      .from(workspaceMembers)
      .innerJoin(users, eq(users.id, workspaceMembers.userId))
      .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)))
      .limit(1);
    if (member === undefined) {
      throw new NotFoundException("Mitglied nicht gefunden.");
    }
    return member;
  }

  /** Wirft 409, wenn der Workspace nur einen Owner hat (der gerade geändert werden soll). */
  private async assertAnotherOwner(tx: Transaction, workspaceId: string, message: string): Promise<void> {
    const [owners] = await tx
      .select({ total: count() })
      .from(workspaceMembers)
      .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.role, "owner")));
    if ((owners?.total ?? 0) <= 1) {
      throw new ConflictException(message);
    }
  }
}
