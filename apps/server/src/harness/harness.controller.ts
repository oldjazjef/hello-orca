import { BadRequestException, Controller, Get, Inject, Param, Put, UseGuards } from "@nestjs/common";
import { HarnessPluginId, type HarnessResponse, UpdateHarnessPluginRequest } from "@orca/protocol";
import { UuidPipe } from "../common/uuid.pipe.js";
import { ZodBody } from "../common/zod-validation.pipe.js";
import { MANAGER_ROLES, Membership, RequireRole, WorkspaceAccessGuard, type WorkspaceMembership } from "../workspaces/workspace-access.guard.js";
import { requireProject } from "../common/project-lookup.js";
import { DATABASE, type Database } from "../db/database.module.js";
import { HarnessService } from "./harness.service.js";

/** Plugins des Harness eines Projekts: alle Mitglieder lesen (Geheimnisse bleiben leer), Owner und Admins ändern. */
@Controller("workspaces/:workspaceId/projects/:projectId/harness")
@UseGuards(WorkspaceAccessGuard)
export class HarnessController {
  constructor(
    private readonly harness: HarnessService,
    @Inject(DATABASE) private readonly db: Database,
  ) {}

  @Get()
  async list(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string): Promise<HarnessResponse> {
    await requireProject(this.db, membership.workspaceId, projectId);
    return this.harness.list(projectId);
  }

  @Put(":pluginId")
  @RequireRole(...MANAGER_ROLES)
  async update(
    @Membership() membership: WorkspaceMembership,
    @Param("projectId", UuidPipe) projectId: string,
    @Param("pluginId") pluginId: string,
    @ZodBody(UpdateHarnessPluginRequest) body: UpdateHarnessPluginRequest,
  ): Promise<HarnessResponse> {
    await requireProject(this.db, membership.workspaceId, projectId);
    const id = HarnessPluginId.safeParse(pluginId);
    if (!id.success) {
      throw new BadRequestException("Unbekanntes Plugin.");
    }
    return this.harness.update(membership, projectId, id.data, body);
  }
}
