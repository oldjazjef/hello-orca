import {
  type CanActivate,
  createParamDecorator,
  type ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  SetMetadata,
  UnauthorizedException,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { WorkspaceRole } from "@orca/protocol";
import { and, eq } from "drizzle-orm";
import type { Request } from "express";
import { z } from "zod";
import { getRequestUser } from "../auth/request-user.js";
import { DATABASE, type Database } from "../db/database.module.js";
import { workspaceMembers } from "../db/schema.js";

/** Name des Pfad-Parameters mit der Workspace-ID (`workspaces/:workspaceId/...`). */
export const WORKSPACE_PARAM = "workspaceId";

const REQUIRED_ROLES_KEY = "orca:requiredWorkspaceRoles";

/** Rollen, die Mitglieder, Einladungen und das Audit-Log verwalten dürfen. */
export const MANAGER_ROLES: readonly WorkspaceRole[] = ["owner", "admin"];

/** Die geprüfte Mitgliedschaft des angemeldeten Benutzers im Workspace der Anfrage. */
export interface WorkspaceMembership {
  readonly workspaceId: string;
  readonly userId: string;
  readonly role: WorkspaceRole;
}

const memberships = new WeakMap<Request, WorkspaceMembership>();

/**
 * Beschränkt einen Endpunkt auf die angegebenen Rollen. Ohne diesen Decorator genügt jede Mitgliedschaft.
 * Wirkt nur zusammen mit `@UseGuards(WorkspaceAccessGuard)`.
 */
export const RequireRole = (...roles: readonly WorkspaceRole[]): MethodDecorator & ClassDecorator => SetMetadata(REQUIRED_ROLES_KEY, roles);

/** Die vom `WorkspaceAccessGuard` geprüfte Mitgliedschaft als typisierter Parameter. */
export const Membership = createParamDecorator((_data: unknown, context: ExecutionContext): WorkspaceMembership => {
  const membership = memberships.get(context.switchToHttp().getRequest<Request>());
  if (membership === undefined) {
    throw new UnauthorizedException();
  }
  return membership;
});

/**
 * Prüft die Workspace-Mitgliedschaft aus `:workspaceId`. Nicht-Mitglieder (und unbekannte IDs) bekommen 404, damit die
 * Existenz fremder Workspaces nicht verraten wird; Mitglieder mit zu geringer Rolle bekommen 403.
 */
@Injectable()
export class WorkspaceAccessGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(DATABASE) private readonly db: Database,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request>();
    const user = getRequestUser(request);
    if (user === undefined) {
      throw new UnauthorizedException("Nicht angemeldet.");
    }
    const workspaceId = z.uuid().safeParse(request.params[WORKSPACE_PARAM]);
    if (!workspaceId.success) {
      throw new NotFoundException();
    }
    const [member] = await this.db
      .select({ role: workspaceMembers.role })
      .from(workspaceMembers)
      .where(and(eq(workspaceMembers.workspaceId, workspaceId.data), eq(workspaceMembers.userId, user.id)))
      .limit(1);
    if (member === undefined) {
      throw new NotFoundException();
    }
    const required = this.reflector.getAllAndOverride<readonly WorkspaceRole[] | undefined>(REQUIRED_ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (required !== undefined && !required.includes(member.role)) {
      throw new ForbiddenException("Dafür fehlt Ihnen die Berechtigung in diesem Workspace.");
    }
    memberships.set(request, { workspaceId: workspaceId.data, userId: user.id, role: member.role });
    return true;
  }
}
