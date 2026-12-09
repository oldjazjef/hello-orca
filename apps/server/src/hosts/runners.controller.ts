import { Controller, Get, HttpCode, Param, Patch, Post, UseGuards } from "@nestjs/common";
import { type Runner, type RunnerListResponse, StartRunnerRequest, UpdateRunnerRequest } from "@orca/protocol";
import { UuidPipe } from "../common/uuid.pipe.js";
import { ZodBody } from "../common/zod-validation.pipe.js";
import { Membership, WorkspaceAccessGuard, type WorkspaceMembership } from "../workspaces/workspace-access.guard.js";
import { RunnersService } from "./runners.service.js";

/** Runner eines Projekts: für alle Mitglieder sichtbar, starten/ändern nur der Besitzer, stoppen auch Owner und Admins. */
@Controller("workspaces/:workspaceId/projects/:projectId/runners")
@UseGuards(WorkspaceAccessGuard)
export class RunnersController {
  constructor(private readonly runners: RunnersService) {}

  @Post()
  start(
    @Membership() membership: WorkspaceMembership,
    @Param("projectId", UuidPipe) projectId: string,
    @ZodBody(StartRunnerRequest) body: StartRunnerRequest,
  ): Promise<Runner> {
    return this.runners.start(membership, projectId, body.hostId);
  }

  @Get()
  async list(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string): Promise<RunnerListResponse> {
    return { runners: await this.runners.list(membership.workspaceId, projectId) };
  }

  @Patch(":runnerId")
  updatePolicy(
    @Membership() membership: WorkspaceMembership,
    @Param("projectId", UuidPipe) projectId: string,
    @Param("runnerId", UuidPipe) runnerId: string,
    @ZodBody(UpdateRunnerRequest) body: UpdateRunnerRequest,
  ): Promise<Runner> {
    return this.runners.updatePolicy(membership, projectId, runnerId, body.policy);
  }

  @Post(":runnerId/stop")
  @HttpCode(200)
  stop(
    @Membership() membership: WorkspaceMembership,
    @Param("projectId", UuidPipe) projectId: string,
    @Param("runnerId", UuidPipe) runnerId: string,
  ): Promise<Runner> {
    return this.runners.stop(membership, projectId, runnerId);
  }
}
