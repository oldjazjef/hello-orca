import { BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException } from "@nestjs/common";
import type { AddRepositoryRequest, CreateProjectRequest, DeleteProjectRequest, OkResponse, Project, ProjectDetail, Repository, UpdateProjectRequest } from "@orca/protocol";
import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm";
import { AuditService } from "../audit/audit.service.js";
import { isUniqueViolation } from "../common/db-errors.js";
import { toIso } from "../common/time.js";
import { DATABASE, type Database } from "../db/database.module.js";
import { FilesService } from "../files/files.service.js";
import { HarnessService } from "../harness/harness.service.js";
import { createCoordinator } from "../plans/coordinator.js";
import { projectRepositories, type Project as ProjectRow, type ProjectRepository, projects, runners } from "../db/schema.js";
import { PUBSUB, type PubSub } from "../realtime/pubsub.js";
import type { WorkspaceMembership } from "../workspaces/workspace-access.guard.js";

@Injectable()
export class ProjectsService {
  private readonly logger = new Logger("Projects");

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(PUBSUB) private readonly pubsub: PubSub,
    private readonly audit: AuditService,
    private readonly files: FilesService,
    private readonly harness: HarnessService,
  ) {}

  /** Creates the project with its coordinator (FR-KOOR-01) in one transaction. */
  async create(workspaceId: string, userId: string, request: CreateProjectRequest): Promise<Project> {
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(projects)
        .values({ workspaceId, name: request.name, description: request.description, createdBy: userId })
        .returning();
      if (row === undefined) {
        throw new Error("Project not created.");
      }
      await createCoordinator(tx, workspaceId, row.id);
      return toProject(row);
    });
  }

  /** Active (non-archived) projects, newest first. */
  async list(workspaceId: string): Promise<Project[]> {
    const rows = await this.db
      .select()
      .from(projects)
      .where(and(eq(projects.workspaceId, workspaceId), isNull(projects.archivedAt)))
      .orderBy(desc(projects.createdAt), desc(projects.id));
    return rows.map(toProject);
  }

  async get(workspaceId: string, projectId: string): Promise<ProjectDetail> {
    const project = await this.find(workspaceId, projectId);
    return { ...toProject(project), repositories: await this.listRepositories(workspaceId, projectId), plugins: await this.harness.enabledIds(projectId) };
  }

  /** Changes name and description; repositories, aliases and branches stay as they are. */
  async update(workspaceId: string, projectId: string, request: UpdateProjectRequest): Promise<Project> {
    const [row] = await this.db
      .update(projects)
      .set({ name: request.name, description: request.description })
      .where(and(eq(projects.id, projectId), eq(projects.workspaceId, workspaceId)))
      .returning();
    if (row === undefined) {
      throw new NotFoundException("Project not found.");
    }
    return toProject(row);
  }

  /** Turns remote work on or off and writes the change to the audit log. */
  async setRemoteWork(membership: WorkspaceMembership, projectId: string, allowed: boolean): Promise<Project> {
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .update(projects)
        .set({ remoteWorkAllowed: allowed })
        .where(and(eq(projects.id, projectId), eq(projects.workspaceId, membership.workspaceId)))
        .returning();
      if (row === undefined) {
        throw new NotFoundException("Project not found.");
      }
      await this.audit.record(tx, {
        workspaceId: membership.workspaceId,
        actorUserId: membership.userId,
        action: "project.remote_work_changed",
        target: { projectId, allowed: allowed ? "yes" : "no" },
      });
      return toProject(row);
    });
  }

  async listRepositories(workspaceId: string, projectId: string): Promise<Repository[]> {
    await this.find(workspaceId, projectId);
    const rows = await this.db.select().from(projectRepositories).where(eq(projectRepositories.projectId, projectId)).orderBy(asc(projectRepositories.alias));
    return rows.map(toRepository);
  }

  /** FR-REPO-01/02: the alias is unique per project (409 on duplicates). */
  async addRepository(workspaceId: string, projectId: string, request: AddRepositoryRequest): Promise<Repository> {
    await this.find(workspaceId, projectId);
    try {
      const [row] = await this.db
        .insert(projectRepositories)
        .values({ projectId, url: request.url, alias: request.alias, defaultBranch: request.defaultBranch })
        .returning();
      if (row === undefined) {
        throw new Error("Repository not created.");
      }
      return toRepository(row);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException(`The alias "${request.alias}" is already used in this project.`);
      }
      throw error;
    }
  }

  async removeRepository(workspaceId: string, projectId: string, repositoryId: string): Promise<OkResponse> {
    await this.find(workspaceId, projectId);
    const removed = await this.db
      .delete(projectRepositories)
      .where(and(eq(projectRepositories.id, repositoryId), eq(projectRepositories.projectId, projectId)))
      .returning({ id: projectRepositories.id });
    if (removed.length === 0) {
      throw new NotFoundException("Repository not found.");
    }
    return { ok: true };
  }

  /**
   * Deletes the project permanently (owners and admins only, checked in the controller). For safety the name must match.
   * The database removes everything attached to the project via cascade: chat, threads, jobs with output and attempts,
   * plans, change sets, teams and agents, runners, repositories, Files entries and board. Afterwards the runner
   * containers on the hosts are stopped and removed (running jobs end with that), the bytes of Files deleted and open
   * views notified. GitHub repositories, branches and pull requests stay untouched.
   */
  async delete(membership: WorkspaceMembership, projectId: string, request: DeleteProjectRequest): Promise<OkResponse> {
    const project = await this.find(membership.workspaceId, projectId);
    if (request.confirmName !== project.name.trim()) {
      throw new BadRequestException("The typed name does not match the project name.");
    }
    const activeRunners = await this.db.transaction(async (tx) => {
      // Read the runners first: after the deletion their rows are gone, but the hosts still have to stop their containers.
      const active = await tx
        .select({ id: runners.id, hostId: runners.hostId })
        .from(runners)
        .where(and(eq(runners.projectId, projectId), inArray(runners.state, ["starting", "running"])));
      const removed = await tx
        .delete(projects)
        .where(and(eq(projects.id, projectId), eq(projects.workspaceId, membership.workspaceId)))
        .returning({ id: projects.id });
      if (removed.length === 0) {
        throw new NotFoundException("Project not found.");
      }
      await this.audit.record(tx, {
        workspaceId: membership.workspaceId,
        actorUserId: membership.userId,
        action: "project.deleted",
        target: { projectId, name: project.name },
      });
      return active;
    });
    // From here on the project is gone. Cleanup outside the database must no longer overturn the result.
    for (const runner of activeRunners) {
      await this.cleanup(`Stop runner ${runner.id}`, () => this.pubsub.publish({ type: "hostStopRunner", hostId: runner.hostId, runnerId: runner.id }));
    }
    await this.cleanup("Delete Files", () => this.files.removeProjectStorage(projectId));
    await this.cleanup("Notify views", () => this.pubsub.publish({ type: "projectDeleted", projectId }));
    return { ok: true };
  }

  private async cleanup(step: string, action: () => Promise<void>): Promise<void> {
    try {
      await action();
    } catch (error: unknown) {
      this.logger.error(`Project deleted, but "${step}" failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** A project is only reachable via its own workspace; otherwise 404. */
  private async find(workspaceId: string, projectId: string): Promise<ProjectRow> {
    const [row] = await this.db
      .select()
      .from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.workspaceId, workspaceId)))
      .limit(1);
    if (row === undefined) {
      throw new NotFoundException("Project not found.");
    }
    return row;
  }
}

function toProject(row: ProjectRow): Project {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    name: row.name,
    description: row.description,
    createdAt: toIso(row.createdAt),
    archivedAt: row.archivedAt === null ? null : toIso(row.archivedAt),
    remoteWorkAllowed: row.remoteWorkAllowed,
  };
}

function toRepository(row: ProjectRepository): Repository {
  return { id: row.id, projectId: row.projectId, url: row.url, defaultBranch: row.defaultBranch, alias: row.alias, createdAt: toIso(row.createdAt) };
}
