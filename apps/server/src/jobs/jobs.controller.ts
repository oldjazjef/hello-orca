import { Controller, Get, HttpCode, Param, Post, UseGuards } from "@nestjs/common";
import type { Job, JobListResponse } from "@orca/protocol";
import { UuidPipe } from "../common/uuid.pipe.js";
import { Membership, WorkspaceAccessGuard, type WorkspaceMembership } from "../workspaces/workspace-access.guard.js";
import { JobsService } from "./jobs.service.js";

/** Jobs eines Projekts: für alle Mitglieder sichtbar (FR-JOB-11), abbrechen nach FR-JOB-08 (im Dienst geprüft). */
@Controller("workspaces/:workspaceId/projects/:projectId/jobs")
@UseGuards(WorkspaceAccessGuard)
export class JobsController {
  constructor(private readonly jobs: JobsService) {}

  @Get()
  list(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string): Promise<JobListResponse> {
    return this.jobs.list(membership.workspaceId, projectId);
  }

  @Get(":jobId")
  get(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string, @Param("jobId", UuidPipe) jobId: string): Promise<Job> {
    return this.jobs.get(membership.workspaceId, projectId, jobId);
  }

  @Post(":jobId/cancel")
  @HttpCode(200)
  cancel(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string, @Param("jobId", UuidPipe) jobId: string): Promise<Job> {
    return this.jobs.cancel(membership, projectId, jobId);
  }
}
