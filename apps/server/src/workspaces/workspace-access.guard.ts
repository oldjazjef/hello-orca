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

/** Name of the path parameter with the workspace ID (`workspaces/:workspaceId/...`). */
export const WORKSPACE_PARAM = "workspaceId";

const REQUIRED_ROLES_KEY = "orca:requiredWorkspaceRoles";

/** Roles that may manage members, invitations and the audit log. */
export const MANAGER_ROLES: readonly WorkspaceRole[] = ["owner", "admin"];

/** The checked membership of the signed-in user in the workspace of the request. */
export interface WorkspaceMembership {
  readonly workspaceId: string;
  readonly userId: string;
  readonly role: WorkspaceRole;
}

const memberships = new WeakMap<Request, WorkspaceMembership>();

/**
 * Restricts an endpoint to the given roles. Without this decorator any membership suffices.
 * Only works together with `@UseGuards(WorkspaceAccessGuard)`.
 */
export const RequireRole = (...roles: readonly WorkspaceRole[]): MethodDecorator & ClassDecorator => SetMetadata(REQUIRED_ROLES_KEY, roles);

/** The workspace membership checked by the `WorkspaceAccessGuard` as a typed parameter. */
export const Membership = createParamDecorator((_data: unknown, context: ExecutionContext): WorkspaceMembership => {
  const membership = memberships.get(context.switchToHttp().getRequest<Request>());
  if (membership === undefined) {
    throw new UnauthorizedException();
  }
  return membership;
});

/**
 * Checks the workspace membership from `:workspaceId`. Non-members (and unknown IDs) get 404 so that the
 * existence of foreign workspaces is not revealed; members with too low a role get 403.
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
      throw new UnauthorizedException("Not signed in.");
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
      throw new ForbiddenException("You lack the permission for this in this workspace.");
    }
    memberships.set(request, { workspaceId: workspaceId.data, userId: user.id, role: member.role });
    return true;
  }
}
