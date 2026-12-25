import { Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, UseGuards } from "@nestjs/common";
import {
  AddRepositoryRequest,
  CreateProjectRequest,
  DeleteProjectRequest,
  type OkResponse,
  type Project,
  type ProjectDetail,
  type ProjectListResponse,
  type Repository,
  type RepositoryListResponse,
  UpdateProjectRequest,
  UpdateRemoteWorkRequest,
} from "@orca/protocol";
import { UuidPipe } from "../common/uuid.pipe.js";
import { ZodBody } from "../common/zod-validation.pipe.js";
import { MANAGER_ROLES, Membership, RequireRole, WorkspaceAccessGuard, type WorkspaceMembership } from "../workspaces/workspace-access.guard.js";
import { ProjectsService } from "./projects.service.js";

/**
 * Projects and their repositories; owners, admins and members may do everything except delete (owners and admins only),
 * non-members get 404.
 */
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

  /** Changes name and description of the project. Owners and admins only. */
  @Patch(":projectId")
  @RequireRole(...MANAGER_ROLES)
  update(
    @Membership() membership: WorkspaceMembership,
    @Param("projectId", UuidPipe) projectId: string,
    @ZodBody(UpdateProjectRequest) body: UpdateProjectRequest,
  ): Promise<Project> {
    return this.projects.update(membership.workspaceId, projectId, body);
  }

  /** Deletes the project permanently; the body must contain the project name as confirmation. */
  @Delete(":projectId")
  @HttpCode(200)
  @RequireRole(...MANAGER_ROLES)
  delete(
    @Membership() membership: WorkspaceMembership,
    @Param("projectId", UuidPipe) projectId: string,
    @ZodBody(DeleteProjectRequest) body: DeleteProjectRequest,
  ): Promise<OkResponse> {
    return this.projects.delete(membership, projectId, body);
  }

  /**
   * Allows or forbids remote work (writes from the mobile app) for the project. Owners and admins only; the
   * `WorkspaceAccessGuard` enforces the setting for app sessions.
   */
  @Put(":projectId/remote-work")
  @RequireRole(...MANAGER_ROLES)
  setRemoteWork(
    @Membership() membership: WorkspaceMembership,
    @Param("projectId", UuidPipe) projectId: string,
    @ZodBody(UpdateRemoteWorkRequest) body: UpdateRemoteWorkRequest,
  ): Promise<Project> {
    return this.projects.setRemoteWork(membership, projectId, body.allowed);
  }

  /**
   * Adds a repository. Owners and admins only: the host clones it with the git credentials of its owner, a member
   * could otherwise have any URL contacted with those credentials.
   */
  @Post(":projectId/repositories")
  @RequireRole(...MANAGER_ROLES)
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
  @RequireRole(...MANAGER_ROLES)
  removeRepository(
    @Membership() membership: WorkspaceMembership,
    @Param("projectId", UuidPipe) projectId: string,
    @Param("repositoryId", UuidPipe) repositoryId: string,
  ): Promise<OkResponse> {
    return this.projects.removeRepository(membership.workspaceId, projectId, repositoryId);
  }
}
