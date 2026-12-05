import { Controller, Delete, Get, HttpCode, Param, Post, UseGuards } from "@nestjs/common";
import {
  AddRepositoryRequest,
  CreateProjectRequest,
  type OkResponse,
  type Project,
  type ProjectDetail,
  type ProjectListResponse,
  type Repository,
  type RepositoryListResponse,
} from "@orca/protocol";
import { UuidPipe } from "../common/uuid.pipe.js";
import { ZodBody } from "../common/zod-validation.pipe.js";
import { Membership, WorkspaceAccessGuard, type WorkspaceMembership } from "../workspaces/workspace-access.guard.js";
import { ProjectsService } from "./projects.service.js";

/** Projekte und ihre Repositories; Owner, Admins und Members dürfen alles, Nicht-Mitglieder bekommen 404. */
@Controller("workspaces/:workspaceId/projects")
@UseGuards(WorkspaceAccessGuard)
export class ProjectsController {
  constructor(private readonly projects: ProjectsService) {}

  @Post()
  create(@Membership() membership: WorkspaceMembership, @ZodBody(CreateProjectRequest) body: CreateProjectRequest): Promise<Project> {
    return this.projects.create(membership.workspaceId, membership.userId, body);
  }

  @Get()
  async list(@Membership() membership: WorkspaceMembership): Promise<ProjectListResponse> {
    return { projects: await this.projects.list(membership.workspaceId) };
  }

  @Get(":projectId")
  get(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string): Promise<ProjectDetail> {
    return this.projects.get(membership.workspaceId, projectId);
  }

  @Post(":projectId/repositories")
  addRepository(
    @Membership() membership: WorkspaceMembership,
    @Param("projectId", UuidPipe) projectId: string,
    @ZodBody(AddRepositoryRequest) body: AddRepositoryRequest,
  ): Promise<Repository> {
    return this.projects.addRepository(membership.workspaceId, projectId, body);
  }

  @Get(":projectId/repositories")
  async listRepositories(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string): Promise<RepositoryListResponse> {
    return { repositories: await this.projects.listRepositories(membership.workspaceId, projectId) };
  }

  @Delete(":projectId/repositories/:repositoryId")
  @HttpCode(200)
  removeRepository(
    @Membership() membership: WorkspaceMembership,
    @Param("projectId", UuidPipe) projectId: string,
    @Param("repositoryId", UuidPipe) repositoryId: string,
  ): Promise<OkResponse> {
    return this.projects.removeRepository(membership.workspaceId, projectId, repositoryId);
  }
}
