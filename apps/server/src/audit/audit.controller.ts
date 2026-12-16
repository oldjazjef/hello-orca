import { Controller, Get, UseGuards } from "@nestjs/common";
import type { AuditListResponse } from "@orca/protocol";
import { RequireRole, Membership, MANAGER_ROLES, WorkspaceAccessGuard, type WorkspaceMembership } from "../workspaces/workspace-access.guard.js";
import { AuditService } from "./audit.service.js";

@Controller("workspaces/:workspaceId/audit")
@UseGuards(WorkspaceAccessGuard)
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  /** FR-AUD-03: audit log of the workspace, owners and admins only. */
  @Get()
  @RequireRole(...MANAGER_ROLES)
  async list(@Membership() membership: WorkspaceMembership): Promise<AuditListResponse> {
    return { entries: [...(await this.audit.list(membership.workspaceId))] };
  }
}
