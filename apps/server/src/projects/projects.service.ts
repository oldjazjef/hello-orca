import { ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import type { AddRepositoryRequest, CreateProjectRequest, OkResponse, Project, ProjectDetail, Repository } from "@orca/protocol";
import { and, asc, desc, eq, isNull } from "drizzle-orm";
import { isUniqueViolation } from "../common/db-errors.js";
import { toIso } from "../common/time.js";
import { DATABASE, type Database } from "../db/database.module.js";
import { createCoordinator } from "../plans/coordinator.js";
import { projectRepositories, type Project as ProjectRow, type ProjectRepository, projects } from "../db/schema.js";

@Injectable()
export class ProjectsService {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  /** Legt das Projekt mit seinem Koordinator an (FR-KOOR-01) in einer Transaktion. */
  async create(workspaceId: string, userId: string, request: CreateProjectRequest): Promise<Project> {
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(projects)
        .values({ workspaceId, name: request.name, description: request.description, createdBy: userId })
        .returning();
      if (row === undefined) {
        throw new Error("Projekt nicht angelegt.");
      }
      await createCoordinator(tx, workspaceId, row.id);
      return toProject(row);
    });
  }

  /** Aktive (nicht archivierte) Projekte, neueste zuerst. */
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
    return { ...toProject(project), repositories: await this.listRepositories(workspaceId, projectId) };
  }

  async listRepositories(workspaceId: string, projectId: string): Promise<Repository[]> {
    await this.find(workspaceId, projectId);
    const rows = await this.db.select().from(projectRepositories).where(eq(projectRepositories.projectId, projectId)).orderBy(asc(projectRepositories.alias));
    return rows.map(toRepository);
  }

  /** FR-REPO-01/02: Der Alias ist pro Projekt eindeutig (409 bei Doppelung). */
  async addRepository(workspaceId: string, projectId: string, request: AddRepositoryRequest): Promise<Repository> {
    await this.find(workspaceId, projectId);
    try {
      const [row] = await this.db
        .insert(projectRepositories)
        .values({ projectId, url: request.url, alias: request.alias, defaultBranch: request.defaultBranch })
        .returning();
      if (row === undefined) {
        throw new Error("Repository nicht angelegt.");
      }
      return toRepository(row);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException(`Der Alias «${request.alias}» wird in diesem Projekt schon verwendet.`);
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
      throw new NotFoundException("Repository nicht gefunden.");
    }
    return { ok: true };
  }

  /** Ein Projekt ist nur über seinen eigenen Workspace erreichbar; sonst 404. */
  private async find(workspaceId: string, projectId: string): Promise<ProjectRow> {
    const [row] = await this.db
      .select()
      .from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.workspaceId, workspaceId)))
      .limit(1);
    if (row === undefined) {
      throw new NotFoundException("Projekt nicht gefunden.");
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
  };
}

function toRepository(row: ProjectRepository): Repository {
  return { id: row.id, projectId: row.projectId, url: row.url, defaultBranch: row.defaultBranch, alias: row.alias, createdAt: toIso(row.createdAt) };
}
