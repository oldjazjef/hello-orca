import { Controller, Delete, Get, HttpCode, Param, Post, Put, UseGuards } from "@nestjs/common";
import { type Schedule, ScheduleInput, type ScheduleListResponse, ScheduleSettings, type SidebarScheduleListResponse } from "@orca/protocol";
import { UuidPipe } from "../common/uuid.pipe.js";
import { ZodBody } from "../common/zod-validation.pipe.js";
import { MANAGER_ROLES, Membership, RequireRole, WorkspaceAccessGuard, type WorkspaceMembership } from "../workspaces/workspace-access.guard.js";
import { SchedulesService } from "./schedules.service.js";

/** Schedules of a project: all members read, owners and admins change and start them. */
@Controller("workspaces/:workspaceId/projects/:projectId")
@UseGuards(WorkspaceAccessGuard)
export class SchedulesController {
  constructor(private readonly schedules: SchedulesService) {}

  @Get("schedules")
  list(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string): Promise<ScheduleListResponse> {
    return this.schedules.list(membership.workspaceId, projectId);
  }

  @Post("schedules")
  @RequireRole(...MANAGER_ROLES)
  create(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string, @ZodBody(ScheduleInput) body: ScheduleInput): Promise<Schedule> {
    return this.schedules.create(membership, projectId, body);
  }

  @Put("schedules/:scheduleId")
  @RequireRole(...MANAGER_ROLES)
  update(
    @Membership() membership: WorkspaceMembership,
    @Param("projectId", UuidPipe) projectId: string,
    @Param("scheduleId", UuidPipe) scheduleId: string,
    @ZodBody(ScheduleInput) body: ScheduleInput,
  ): Promise<Schedule> {
    return this.schedules.update(membership, projectId, scheduleId, body);
  }

  @Delete("schedules/:scheduleId")
  @HttpCode(204)
  @RequireRole(...MANAGER_ROLES)
  async remove(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string, @Param("scheduleId", UuidPipe) scheduleId: string): Promise<void> {
    await this.schedules.remove(membership, projectId, scheduleId);
  }

  /** Starts a run right away; the planned time stays. */
  @Post("schedules/:scheduleId/run")
  @HttpCode(200)
  @RequireRole(...MANAGER_ROLES)
  run(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string, @Param("scheduleId", UuidPipe) scheduleId: string): Promise<Schedule> {
    return this.schedules.runNow(membership, projectId, scheduleId);
  }

  @Put("schedule-settings")
  @RequireRole(...MANAGER_ROLES)
  updateSettings(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string, @ZodBody(ScheduleSettings) body: ScheduleSettings): Promise<ScheduleSettings> {
    return this.schedules.updateSettings(membership, projectId, body);
  }
}

/** Switched-on schedules of all projects of a workspace for the "Runs" sidebar; visible to all members. */
@Controller("workspaces/:workspaceId/sidebar-schedules")
@UseGuards(WorkspaceAccessGuard)
export class SidebarSchedulesController {
  constructor(private readonly schedules: SchedulesService) {}

  @Get()
  list(@Membership() membership: WorkspaceMembership): Promise<SidebarScheduleListResponse> {
    return this.schedules.listSidebar(membership.workspaceId);
  }
}
