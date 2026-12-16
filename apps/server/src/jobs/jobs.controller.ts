import { Controller, Get, HttpCode, Param, Post, Query, UseGuards } from "@nestjs/common";
import { ArchiveJobFlowRequest, type Job, type JobDetail, type JobListResponse, type JobOutputPage, JobOutputQuery, RetargetJobRequest } from "@orca/protocol";
import { UuidPipe } from "../common/uuid.pipe.js";
import { ZodBody, ZodValidationPipe } from "../common/zod-validation.pipe.js";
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

  /** Ablauf im Reiter «Jobs» archivieren oder zurückholen (nur Darstellung, die Jobs bleiben unverändert). */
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

  /** Live-Ausgabe ab `afterSeq` (FR-JOB-06); der Browser lädt nach `jobOutput`-Ereignissen hier nach. */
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

  /** Erneuter Versuch eines fehlgeschlagenen oder abgebrochenen Jobs (FR-JOB-10); liefert den neuen Job. */
  @Post(":jobId/retry")
  retry(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string, @Param("jobId", UuidPipe) jobId: string): Promise<Job> {
    return this.jobs.retry(membership, projectId, jobId);
  }

  /** Umverteilen eines wartenden Jobs auf ein anderes Team oder einen anderen Agent (FR-KOOR-04). */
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
