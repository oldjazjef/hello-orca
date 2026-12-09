import { BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException } from "@nestjs/common";
import type { AddRepositoryRequest, CreateProjectRequest, DeleteProjectRequest, OkResponse, Project, ProjectDetail, Repository } from "@orca/protocol";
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
    return { ...toProject(project), repositories: await this.listRepositories(workspaceId, projectId), plugins: await this.harness.enabledIds(projectId) };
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

  /**
   * Löscht das Projekt endgültig (nur Owner und Admins, geprüft im Controller). Zur Sicherheit muss der Name stimmen.
   * Die Datenbank entfernt per Kaskade alles, was am Projekt hängt: Chat, Threads, Jobs samt Ausgabe und Versuchen,
   * Pläne, Change Sets, Teams und Agents, Runner, Repositories, Ablage-Einträge und Board. Danach werden die Runner-
   * Container auf den Hosts gestoppt und entfernt (laufende Jobs enden damit), die Bytes der Ablage gelöscht und offene
   * Ansichten benachrichtigt. GitHub-Repositories, Branches und Pull Requests bleiben unberührt.
   */
  async delete(membership: WorkspaceMembership, projectId: string, request: DeleteProjectRequest): Promise<OkResponse> {
    const project = await this.find(membership.workspaceId, projectId);
    if (request.confirmName !== project.name.trim()) {
      throw new BadRequestException("Der eingetippte Name stimmt nicht mit dem Projektnamen überein.");
    }
    const activeRunners = await this.db.transaction(async (tx) => {
      // Runner zuerst lesen: Nach dem Löschen sind die Zeilen weg, die Hosts müssen ihre Container aber noch stoppen.
      const active = await tx
        .select({ id: runners.id, hostId: runners.hostId })
        .from(runners)
        .where(and(eq(runners.projectId, projectId), inArray(runners.state, ["starting", "running"])));
      const removed = await tx
        .delete(projects)
        .where(and(eq(projects.id, projectId), eq(projects.workspaceId, membership.workspaceId)))
        .returning({ id: projects.id });
      if (removed.length === 0) {
        throw new NotFoundException("Projekt nicht gefunden.");
      }
      await this.audit.record(tx, {
        workspaceId: membership.workspaceId,
        actorUserId: membership.userId,
        action: "project.deleted",
        target: { projectId, name: project.name },
      });
      return active;
    });
    // Ab hier ist das Projekt weg. Aufräumen ausserhalb der Datenbank darf das Ergebnis nicht mehr kippen.
    for (const runner of activeRunners) {
      await this.cleanup(`Runner ${runner.id} stoppen`, () => this.pubsub.publish({ type: "hostStopRunner", hostId: runner.hostId, runnerId: runner.id }));
    }
    await this.cleanup("Ablage löschen", () => this.files.removeProjectStorage(projectId));
    await this.cleanup("Ansichten benachrichtigen", () => this.pubsub.publish({ type: "projectDeleted", projectId }));
    return { ok: true };
  }

  private async cleanup(step: string, action: () => Promise<void>): Promise<void> {
    try {
      await action();
    } catch (error: unknown) {
      this.logger.error(`Projekt gelöscht, aber «${step}» ist fehlgeschlagen: ${error instanceof Error ? error.message : String(error)}`);
    }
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
