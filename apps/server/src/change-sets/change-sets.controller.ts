import { Controller, Get, HttpCode, Param, Post, Put, UseGuards } from "@nestjs/common";
import { type ChangeSet, type Job, type MergeSettings, UpdateMergeSettingsRequest } from "@orca/protocol";
import { UuidPipe } from "../common/uuid.pipe.js";
import { ZodBody } from "../common/zod-validation.pipe.js";
import { JobsService } from "../jobs/jobs.service.js";
import { MANAGER_ROLES, Membership, RequireRole, WorkspaceAccessGuard, type WorkspaceMembership } from "../workspaces/workspace-access.guard.js";
import { ChangeSetsService } from "./change-sets.service.js";

/**
 * Change sets of a job and merge settings of the project (FR-MERGE-01..05, FR-CHAT-06). The service checks approval and merge
 * (owner, admins or creator with `members_may_merge`); agents have no access.
 */
@Controller("workspaces/:workspaceId/projects/:projectId")
@UseGuards(WorkspaceAccessGuard)
export class ChangeSetsController {
  constructor(
    private readonly changeSets: ChangeSetsService,
    private readonly jobs: JobsService,
  ) {}

  @Post("jobs/:jobId/change-set/approve-and-merge")
  @HttpCode(200)
  approveAndMerge(
    @Membership() membership: WorkspaceMembership,
    @Param("projectId", UuidPipe) projectId: string,
    @Param("jobId", UuidPipe) jobId: string,
  ): Promise<ChangeSet> {
    return this.changeSets.approveAndMerge(membership, projectId, jobId);
  }

  /** Re-query the state of the PRs (FR-CHAT-06); the result then arrives as `jobUpdated`. */
  @Post("jobs/:jobId/change-set/refresh")
  @HttpCode(200)
  refresh(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string, @Param("jobId", UuidPipe) jobId: string): Promise<ChangeSet> {
    return this.changeSets.refresh(membership, projectId, jobId);
  }

  /** Conflict job (FR-MERGE-05): the same agent resolves the conflict on the existing branch. */
  @Post("jobs/:jobId/change-set/conflict-job")
  conflictJob(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string, @Param("jobId", UuidPipe) jobId: string): Promise<Job> {
    return this.jobs.resolveConflicts(membership, projectId, jobId);
  }

  @Get("merge-settings")
  mergeSettings(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string): Promise<MergeSettings> {
    return this.changeSets.settings(membership.workspaceId, projectId);
  }

  @Put("merge-settings")
  @RequireRole(...MANAGER_ROLES)
  updateMergeSettings(
    @Membership() membership: WorkspaceMembership,
    @Param("projectId", UuidPipe) projectId: string,
    @ZodBody(UpdateMergeSettingsRequest) body: UpdateMergeSettingsRequest,
  ): Promise<MergeSettings> {
    return this.changeSets.updateSettings(membership.workspaceId, projectId, body);
  }
}
