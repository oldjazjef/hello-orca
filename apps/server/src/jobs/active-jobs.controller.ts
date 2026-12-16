import { Controller, Get, UseGuards } from "@nestjs/common";
import type { JobListResponse } from "@orca/protocol";
import { Membership, WorkspaceAccessGuard, type WorkspaceMembership } from "../workspaces/workspace-access.guard.js";
import { JobsService } from "./jobs.service.js";

/** Offene Jobs aller Projekte eines Workspaces (Seitenleiste «Aktiv»); sichtbar für alle Mitglieder wie die Job-Listen. */
@Controller("workspaces/:workspaceId/active-jobs")
@UseGuards(WorkspaceAccessGuard)
export class ActiveJobsController {
  constructor(private readonly jobs: JobsService) {}

  @Get()
  list(@Membership() membership: WorkspaceMembership): Promise<JobListResponse> {
    return this.jobs.listActive(membership.workspaceId);
  }
}
