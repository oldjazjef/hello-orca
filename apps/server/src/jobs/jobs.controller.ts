import { Controller, Get, HttpCode, Param, Post, Query, UseGuards } from "@nestjs/common";
import { ArchiveJobFlowRequest, ChainDecisionRequest, type Job, type JobDetail, type JobListResponse, type JobOutputPage, JobOutputQuery, RetargetJobRequest } from "@orca/protocol";
import { UuidPipe } from "../common/uuid.pipe.js";
import { ZodBody, ZodValidationPipe } from "../common/zod-validation.pipe.js";
import { Membership, WorkspaceAccessGuard, type WorkspaceMembership } from "../workspaces/workspace-access.guard.js";
import { JobsService } from "./jobs.service.js";

/** Jobs of a project: visible to all members (FR-JOB-11), cancel per FR-JOB-08 (checked in the service). */
@Controller("workspaces/:workspaceId/projects/:projectId/jobs")
@UseGuards(WorkspaceAccessGuard)
export class JobsController {
  constructor(private readonly jobs: JobsService) {}

  @Get()
  list(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string): Promise<JobListResponse> {
    return this.jobs.list(membership.workspaceId, projectId);
  }

  /** Archive or restore a flow in the "Jobs" tab (display only, the jobs stay unchanged). */
  @Post("archive-flow")
  @HttpCode(200)
  archiveFlow(
    @Membership() membership: WorkspaceMembership,
    @Param("projectId", UuidPipe) projectId: string,
    @ZodBody(ArchiveJobFlowRequest) body: ArchiveJobFlowRequest,
  ): Promise<JobListResponse> {
    return this.jobs.archiveFlow(membership.workspaceId, projectId, body);
  }

  @Get(":jobId")
  get(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string, @Param("jobId", UuidPipe) jobId: string): Promise<JobDetail> {
    return this.jobs.get(membership, projectId, jobId);
  }

  /** Live output from `afterSeq` (FR-JOB-06); the browser reloads here after `jobOutput` events. */
  @Get(":jobId/output")
  output(
    @Membership() membership: WorkspaceMembership,
    @Param("projectId", UuidPipe) projectId: string,
    @Param("jobId", UuidPipe) jobId: string,
    @Query(new ZodValidationPipe(JobOutputQuery)) query: JobOutputQuery,
  ): Promise<JobOutputPage> {
    return this.jobs.output(membership.workspaceId, projectId, jobId, query);
  }

  @Post(":jobId/cancel")
  @HttpCode(200)
  cancel(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string, @Param("jobId", UuidPipe) jobId: string): Promise<Job> {
    return this.jobs.cancel(membership, projectId, jobId);
  }

  /** Retry of a failed or cancelled job (FR-JOB-10); returns the new job. */
  @Post(":jobId/retry")
  retry(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string, @Param("jobId", UuidPipe) jobId: string): Promise<Job> {
    return this.jobs.retry(membership, projectId, jobId);
  }

  /** Loop protection: continue or stop the chain of a job held at its limit. */
  @Post(":jobId/chain")
  @HttpCode(200)
  decideChain(
    @Membership() membership: WorkspaceMembership,
    @Param("projectId", UuidPipe) projectId: string,
    @Param("jobId", UuidPipe) jobId: string,
    @ZodBody(ChainDecisionRequest) body: ChainDecisionRequest,
  ): Promise<Job> {
    return this.jobs.decideChain(membership, projectId, jobId, body.action);
  }

  /** Redistribute a waiting job to another team or agent (FR-KOOR-04). */
  @Post(":jobId/retarget")
  @HttpCode(200)
  retarget(
    @Membership() membership: WorkspaceMembership,
    @Param("projectId", UuidPipe) projectId: string,
    @Param("jobId", UuidPipe) jobId: string,
    @ZodBody(RetargetJobRequest) body: RetargetJobRequest,
  ): Promise<Job> {
    return this.jobs.retarget(membership, projectId, jobId, body.target);
  }
}
