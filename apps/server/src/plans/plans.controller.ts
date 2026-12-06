import { Controller, Get, HttpCode, Param, Post, Put, UseGuards } from "@nestjs/common";
import { type CoordinatorSettings, EditPlanRequest, type Plan, UpdateCoordinatorSettingsRequest } from "@orca/protocol";
import { UuidPipe } from "../common/uuid.pipe.js";
import { ZodBody } from "../common/zod-validation.pipe.js";
import { MANAGER_ROLES, Membership, RequireRole, WorkspaceAccessGuard, type WorkspaceMembership } from "../workspaces/workspace-access.guard.js";
import { PlansService } from "./plans.service.js";

/**
 * Pläne des Koordinators (FR-KOOR-03/04) und die Einstellungen des Koordinators pro Projekt (FR-KOOR-01). Alle Mitglieder
 * sehen und geben Pläne frei; Bearbeiten prüft der Dienst (Owner, Admins, Auftraggeber). Die Einstellungen ändern nur
 * Owner und Admins.
 */
@Controller("workspaces/:workspaceId/projects/:projectId")
@UseGuards(WorkspaceAccessGuard)
export class PlansController {
  constructor(private readonly plans: PlansService) {}

  @Get("plans/:planId")
  get(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string, @Param("planId", UuidPipe) planId: string): Promise<Plan> {
    return this.plans.get(membership, projectId, planId);
  }

  @Post("plans/:planId/approve")
  @HttpCode(200)
  approve(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string, @Param("planId", UuidPipe) planId: string): Promise<Plan> {
    return this.plans.approve(membership, projectId, planId);
  }

  @Post("plans/:planId/reject")
  @HttpCode(200)
  reject(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string, @Param("planId", UuidPipe) planId: string): Promise<Plan> {
    return this.plans.reject(membership, projectId, planId);
  }

  @Put("plans/:planId/tasks")
  edit(
    @Membership() membership: WorkspaceMembership,
    @Param("projectId", UuidPipe) projectId: string,
    @Param("planId", UuidPipe) planId: string,
    @ZodBody(EditPlanRequest) body: EditPlanRequest,
  ): Promise<Plan> {
    return this.plans.edit(membership, projectId, planId, body);
  }

  @Get("coordinator")
  settings(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string): Promise<CoordinatorSettings> {
    return this.plans.settings(membership.workspaceId, projectId);
  }

  @Put("coordinator")
  @RequireRole(...MANAGER_ROLES)
  updateSettings(
    @Membership() membership: WorkspaceMembership,
    @Param("projectId", UuidPipe) projectId: string,
    @ZodBody(UpdateCoordinatorSettingsRequest) body: UpdateCoordinatorSettingsRequest,
  ): Promise<CoordinatorSettings> {
    return this.plans.updateSettings(membership, projectId, body);
  }
}
