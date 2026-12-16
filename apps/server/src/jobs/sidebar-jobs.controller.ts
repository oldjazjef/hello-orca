import { Controller, Get, UseGuards } from "@nestjs/common";
import type { SidebarJobListResponse } from "@orca/protocol";
import { Membership, WorkspaceAccessGuard, type WorkspaceMembership } from "../workspaces/workspace-access.guard.js";
import { JobsService } from "./jobs.service.js";

/** Jobs aller Projekte eines Workspaces für die Seitenleiste «Läufe»; sichtbar für alle Mitglieder wie die Job-Listen. */
@Controller("workspaces/:workspaceId/sidebar-jobs")
@UseGuards(WorkspaceAccessGuard)
export class SidebarJobsController {
  constructor(private readonly jobs: JobsService) {}

  @Get()
  list(@Membership() membership: WorkspaceMembership): Promise<SidebarJobListResponse> {
    return this.jobs.listSidebar(membership.workspaceId);
  }
}
