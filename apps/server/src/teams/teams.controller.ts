import { Controller, Delete, Get, HttpCode, Param, Post, Put, UseGuards } from "@nestjs/common";
import { InstantiateTemplateRequest, type OkResponse, type ProjectTeam, type ProjectTeamListResponse, TeamInput, type TeamTemplate, type TeamTemplateListResponse } from "@orca/protocol";
import { UuidPipe } from "../common/uuid.pipe.js";
import { ZodBody } from "../common/zod-validation.pipe.js";
import { MANAGER_ROLES, Membership, RequireRole, WorkspaceAccessGuard, type WorkspaceMembership } from "../workspaces/workspace-access.guard.js";
import { ProjectTeamsService } from "./project-teams.service.js";
import { TemplatesService } from "./templates.service.js";

/** Team-Vorlagen eines Workspaces: alle Mitglieder lesen, Owner und Admins ändern (FR-TEAM-01). */
@Controller("workspaces/:workspaceId/team-templates")
@UseGuards(WorkspaceAccessGuard)
export class TemplatesController {
  constructor(private readonly templates: TemplatesService) {}

  @Get()
  async list(@Membership() membership: WorkspaceMembership): Promise<TeamTemplateListResponse> {
    return { templates: await this.templates.list(membership.workspaceId) };
  }

  @Post()
  @RequireRole(...MANAGER_ROLES)
  create(@Membership() membership: WorkspaceMembership, @ZodBody(TeamInput) body: TeamInput): Promise<TeamTemplate> {
    return this.templates.create(membership, body);
  }

  @Get(":templateId")
  get(@Membership() membership: WorkspaceMembership, @Param("templateId", UuidPipe) templateId: string): Promise<TeamTemplate> {
    return this.templates.get(membership.workspaceId, templateId);
  }

  @Put(":templateId")
  @RequireRole(...MANAGER_ROLES)
  update(
    @Membership() membership: WorkspaceMembership,
    @Param("templateId", UuidPipe) templateId: string,
    @ZodBody(TeamInput) body: TeamInput,
  ): Promise<TeamTemplate> {
    return this.templates.update(membership, templateId, body);
  }

  @Delete(":templateId")
  @HttpCode(200)
  @RequireRole(...MANAGER_ROLES)
  remove(@Membership() membership: WorkspaceMembership, @Param("templateId", UuidPipe) templateId: string): Promise<OkResponse> {
    return this.templates.remove(membership, templateId);
  }
}

/** Teams eines Projekts: Vorlagen instanziieren und anpassen (FR-TEAM-03); für alle Mitglieder. */
@Controller("workspaces/:workspaceId/projects/:projectId/teams")
@UseGuards(WorkspaceAccessGuard)
export class ProjectTeamsController {
  constructor(private readonly teams: ProjectTeamsService) {}

  @Get()
  async list(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string): Promise<ProjectTeamListResponse> {
    return { teams: await this.teams.list(membership.workspaceId, projectId) };
  }

  @Post()
  instantiate(
    @Membership() membership: WorkspaceMembership,
    @Param("projectId", UuidPipe) projectId: string,
    @ZodBody(InstantiateTemplateRequest) body: InstantiateTemplateRequest,
  ): Promise<ProjectTeam> {
    return this.teams.instantiate(membership.role, membership.workspaceId, projectId, body);
  }

  @Put(":teamId")
  update(
    @Membership() membership: WorkspaceMembership,
    @Param("projectId", UuidPipe) projectId: string,
    @Param("teamId", UuidPipe) teamId: string,
    @ZodBody(TeamInput) body: TeamInput,
  ): Promise<ProjectTeam> {
    return this.teams.update(membership.role, membership.workspaceId, projectId, teamId, body);
  }

  @Delete(":teamId")
  @HttpCode(200)
  remove(
    @Membership() membership: WorkspaceMembership,
    @Param("projectId", UuidPipe) projectId: string,
    @Param("teamId", UuidPipe) teamId: string,
  ): Promise<OkResponse> {
    return this.teams.remove(membership.workspaceId, projectId, teamId);
  }
}
