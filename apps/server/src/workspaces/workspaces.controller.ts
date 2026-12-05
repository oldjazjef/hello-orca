import { Controller, Delete, Get, HttpCode, Param, Patch, Post, UseGuards } from "@nestjs/common";
import {
  CreateWorkspaceRequest,
  type OkResponse,
  UpdateMemberRoleRequest,
  type WorkspaceDetail,
  type WorkspaceListResponse,
  type WorkspaceMember,
  type WorkspaceSummary,
} from "@orca/protocol";
import { CurrentUser } from "../auth/current-user.decorator.js";
import type { AuthenticatedUser } from "../auth/request-user.js";
import { UuidPipe } from "../common/uuid.pipe.js";
import { ZodBody } from "../common/zod-validation.pipe.js";
import { MANAGER_ROLES, Membership, RequireRole, WorkspaceAccessGuard, type WorkspaceMembership } from "./workspace-access.guard.js";
import { WorkspacesService } from "./workspaces.service.js";

@Controller("workspaces")
export class WorkspacesController {
  constructor(private readonly workspaces: WorkspacesService) {}

  /** Workspaces, in denen der angemeldete Benutzer Mitglied ist. */
  @Get()
  async list(@CurrentUser() user: AuthenticatedUser): Promise<WorkspaceListResponse> {
    return { workspaces: await this.workspaces.listFor(user.id) };
  }

  @Post()
  create(@CurrentUser() user: AuthenticatedUser, @ZodBody(CreateWorkspaceRequest) body: CreateWorkspaceRequest): Promise<WorkspaceSummary> {
    return this.workspaces.create(user.id, body.name);
  }

  @Get(":workspaceId")
  @UseGuards(WorkspaceAccessGuard)
  detail(@Membership() membership: WorkspaceMembership): Promise<WorkspaceDetail> {
    return this.workspaces.detail(membership);
  }

  @Patch(":workspaceId/members/:userId")
  @UseGuards(WorkspaceAccessGuard)
  @RequireRole(...MANAGER_ROLES)
  changeRole(
    @Membership() membership: WorkspaceMembership,
    @Param("userId", UuidPipe) userId: string,
    @ZodBody(UpdateMemberRoleRequest) body: UpdateMemberRoleRequest,
  ): Promise<WorkspaceMember> {
    return this.workspaces.changeRole(membership, userId, body.role);
  }

  @Delete(":workspaceId/members/:userId")
  @HttpCode(200)
  @UseGuards(WorkspaceAccessGuard)
  @RequireRole(...MANAGER_ROLES)
  removeMember(@Membership() membership: WorkspaceMembership, @Param("userId", UuidPipe) userId: string): Promise<OkResponse> {
    return this.workspaces.removeMember(membership, userId);
  }
}
