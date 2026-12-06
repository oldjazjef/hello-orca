import { randomBytes } from "node:crypto";
import { ConflictException, GoneException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import type {
  AcceptInvitationResponse,
  CreateInvitationRequest,
  CreateInvitationResponse,
  Invitation,
  InvitationListResponse,
  InvitationPreview,
  InvitationRegistration,
  InvitationStatus,
  UserProfile,
} from "@orca/protocol";
import { and, desc, eq, sql } from "drizzle-orm";
import { AuditService } from "../audit/audit.service.js";
import { PasswordService } from "../auth/password.service.js";
import { UserHandleService } from "../auth/user-handles.js";
import type { AuthenticatedUser } from "../auth/request-user.js";
import { type IssuedSession, hashToken, SessionService } from "../auth/session.service.js";
import { isUniqueViolation } from "../common/db-errors.js";
import { toIso } from "../common/time.js";
import { CONFIG } from "../config/config.module.js";
import type { AppConfig } from "../config/env.js";
import { DATABASE, type Database, type Transaction } from "../db/database.module.js";
import { instanceSettings, invitations, type Invitation as InvitationRow, users, workspaceMembers, workspaces } from "../db/schema.js";
import type { WorkspaceMembership } from "../workspaces/workspace-access.guard.js";

const DAY_MS = 24 * 60 * 60 * 1000;

const GONE_MESSAGES: Record<Exclude<InvitationStatus, "active">, string> = {
  expired: "Diese Einladung ist abgelaufen.",
  revoked: "Diese Einladung wurde widerrufen.",
  exhausted: "Diese Einladung wurde bereits verwendet.",
};

export function invitationStatus(row: Pick<InvitationRow, "revokedAt" | "useCount" | "maxUses" | "expiresAt">, now: Date): InvitationStatus {
  if (row.revokedAt !== null) {
    return "revoked";
  }
  if (row.useCount >= row.maxUses) {
    return "exhausted";
  }
  return row.expiresAt <= now ? "expired" : "active";
}

export interface AcceptResult {
  readonly response: AcceptInvitationResponse;
  /** Nur bei neu registrierten Benutzern: die frisch angelegte Session. */
  readonly session: IssuedSession | undefined;
}

@Injectable()
export class InvitationsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly audit: AuditService,
    private readonly passwords: PasswordService,
    private readonly sessions: SessionService,
    private readonly handles: UserHandleService,
  ) {}

  /** FR-SRV-07: Der Klartext-Token steckt nur im zurückgegebenen Link, gespeichert wird sein SHA-256. */
  async create(membership: WorkspaceMembership, request: CreateInvitationRequest): Promise<CreateInvitationResponse> {
    const token = randomBytes(32).toString("base64url");
    const settings = await this.settings();
    const publicUrl = settings?.publicUrl ?? `https://${this.config.publicUrl}`;
    const row = await this.db.transaction(async (tx) => {
      const [created] = await tx
        .insert(invitations)
        .values({
          workspaceId: membership.workspaceId,
          tokenHash: hashToken(token),
          role: request.role,
          createdBy: membership.userId,
          expiresAt: new Date(Date.now() + request.expiresInDays * DAY_MS),
          maxUses: request.maxUses,
        })
        .returning();
      if (created === undefined) {
        throw new Error("Einladung nicht angelegt.");
      }
      await this.audit.record(tx, {
        workspaceId: membership.workspaceId,
        actorUserId: membership.userId,
        action: "invitation.created",
        target: { invitationId: created.id, role: created.role, maxUses: created.maxUses },
      });
      return created;
    });
    const [creator] = await this.db.select({ name: users.displayName }).from(users).where(eq(users.id, membership.userId)).limit(1);
    return { invitation: toView(row, creator?.name ?? null, new Date()), link: `${publicUrl}/invite/${token}` };
  }

  async list(workspaceId: string): Promise<InvitationListResponse> {
    const rows = await this.db
      .select({ invitation: invitations, creatorName: users.displayName })
      .from(invitations)
      .leftJoin(users, eq(users.id, invitations.createdBy))
      .where(eq(invitations.workspaceId, workspaceId))
      .orderBy(desc(invitations.createdAt), desc(invitations.id));
    const now = new Date();
    return { invitations: rows.map((row) => toView(row.invitation, row.creatorName, now)) };
  }

  /** Widerruft eine Einladung; wiederholtes Widerrufen ist ein No-op ohne zweiten Audit-Eintrag. */
  async revoke(membership: WorkspaceMembership, invitationId: string): Promise<Invitation> {
    const row = await this.db.transaction(async (tx) => {
      const [current] = await tx
        .select()
        .from(invitations)
        .where(and(eq(invitations.id, invitationId), eq(invitations.workspaceId, membership.workspaceId)))
        .for("update");
      if (current === undefined) {
        throw new NotFoundException("Einladung nicht gefunden.");
      }
      if (current.revokedAt !== null) {
        return current;
      }
      const [revoked] = await tx.update(invitations).set({ revokedAt: new Date() }).where(eq(invitations.id, invitationId)).returning();
      if (revoked === undefined) {
        throw new Error("Einladung nicht widerrufen.");
      }
      await this.audit.record(tx, {
        workspaceId: membership.workspaceId,
        actorUserId: membership.userId,
        action: "invitation.revoked",
        target: { invitationId },
      });
      return revoked;
    });
    const [creator] = row.createdBy === null ? [] : await this.db.select({ name: users.displayName }).from(users).where(eq(users.id, row.createdBy)).limit(1);
    return toView(row, creator?.name ?? null, new Date());
  }

  /** Öffentliche Vorschau: unbekannter Token 404, abgelaufen/widerrufen/aufgebraucht 410. */
  async preview(token: string, user: AuthenticatedUser | undefined): Promise<InvitationPreview> {
    const [row] = await this.db
      .select({ invitation: invitations, workspaceName: workspaces.name })
      .from(invitations)
      .innerJoin(workspaces, eq(workspaces.id, invitations.workspaceId))
      .where(eq(invitations.tokenHash, hashToken(token)))
      .limit(1);
    if (row === undefined) {
      throw new NotFoundException("Einladung nicht gefunden.");
    }
    assertActive(row.invitation);
    const settings = await this.settings();
    return { instanceName: settings?.instanceName ?? "Orca", workspaceName: row.workspaceName, requiresRegistration: user === undefined };
  }

  /** Angemeldeter Benutzer tritt bei. 409, wenn er schon Mitglied ist (die Einladung wird dann nicht verbraucht). */
  async acceptAsUser(token: string, user: AuthenticatedUser): Promise<AcceptResult> {
    const response = await this.db.transaction(async (tx) => {
      const invitation = await this.lockActive(tx, token);
      await this.join(tx, invitation, user.id);
      return this.response(tx, invitation.workspaceId, toProfile(user));
    });
    return { response, session: undefined };
  }

  /** Legt ein Konto an (einziger Registrierungsweg bei `invite_only`), tritt bei und meldet an. */
  async acceptWithRegistration(token: string, registration: InvitationRegistration): Promise<AcceptResult> {
    const passwordHash = await this.passwords.hash(registration.password); // teuer, daher ausserhalb der Transaktion
    try {
      return await this.db.transaction(async (tx) => {
        const invitation = await this.lockActive(tx, token);
        const [existing] = await tx.select({ id: users.id }).from(users).where(eq(users.email, registration.email)).limit(1);
        if (existing !== undefined) {
          throw emailTaken();
        }
        const [created] = await tx
          .insert(users)
          .values({
            email: registration.email,
            displayName: registration.displayName,
            handle: await this.handles.allocate(tx, registration.displayName),
            passwordHash,
          })
          .returning();
        if (created === undefined) {
          throw new Error("Konto nicht angelegt.");
        }
        await this.join(tx, invitation, created.id);
        const session = await this.sessions.create(created.id, tx);
        const profile: UserProfile = {
          id: created.id,
          email: created.email,
          displayName: created.displayName,
          isInstanceAdmin: created.isInstanceAdmin,
        };
        return { response: await this.response(tx, invitation.workspaceId, profile), session };
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw emailTaken();
      }
      throw error;
    }
  }

  /** Sperrt die Einladungszeile bis zum Ende der Transaktion; so zählen parallele Annahmen nie über `max_uses`. */
  private async lockActive(tx: Transaction, token: string): Promise<InvitationRow> {
    const [row] = await tx.select().from(invitations).where(eq(invitations.tokenHash, hashToken(token))).for("update");
    if (row === undefined) {
      throw new NotFoundException("Einladung nicht gefunden.");
    }
    assertActive(row);
    return row;
  }

  private async join(tx: Transaction, invitation: InvitationRow, userId: string): Promise<void> {
    const [member] = await tx
      .select({ userId: workspaceMembers.userId })
      .from(workspaceMembers)
      .where(and(eq(workspaceMembers.workspaceId, invitation.workspaceId), eq(workspaceMembers.userId, userId)))
      .limit(1);
    if (member !== undefined) {
      throw new ConflictException("Sie sind bereits Mitglied dieses Workspace.");
    }
    await tx.insert(workspaceMembers).values({ workspaceId: invitation.workspaceId, userId, role: invitation.role });
    await tx
      .update(invitations)
      .set({ useCount: sql`${invitations.useCount} + 1` })
      .where(eq(invitations.id, invitation.id));
    await this.audit.record(tx, {
      workspaceId: invitation.workspaceId,
      actorUserId: userId,
      action: "invitation.accepted",
      target: { invitationId: invitation.id, role: invitation.role },
    });
  }

  private async response(tx: Transaction, workspaceId: string, user: UserProfile): Promise<AcceptInvitationResponse> {
    const [workspace] = await tx.select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1);
    return { user, workspaceId, workspaceName: workspace?.name ?? "" };
  }

  private async settings(): Promise<{ instanceName: string; publicUrl: string | null } | undefined> {
    const [row] = await this.db
      .select({ instanceName: instanceSettings.instanceName, publicUrl: instanceSettings.publicUrl })
      .from(instanceSettings)
      .limit(1);
    return row;
  }
}

function assertActive(row: InvitationRow): void {
  const status = invitationStatus(row, new Date());
  if (status !== "active") {
    throw new GoneException(GONE_MESSAGES[status]);
  }
}

function emailTaken(): ConflictException {
  return new ConflictException("Zu dieser E-Mail-Adresse gibt es schon ein Konto. Bitte melden Sie sich an und nehmen Sie die Einladung dann an.");
}

function toProfile(user: AuthenticatedUser): UserProfile {
  return { id: user.id, email: user.email, displayName: user.displayName, isInstanceAdmin: user.isInstanceAdmin };
}

function toView(row: InvitationRow, creatorName: string | null, now: Date): Invitation {
  return {
    id: row.id,
    role: row.role,
    createdByName: creatorName,
    createdAt: toIso(row.createdAt),
    expiresAt: toIso(row.expiresAt),
    maxUses: row.maxUses,
    useCount: row.useCount,
    revokedAt: row.revokedAt === null ? null : toIso(row.revokedAt),
    status: invitationStatus(row, now),
  };
}
