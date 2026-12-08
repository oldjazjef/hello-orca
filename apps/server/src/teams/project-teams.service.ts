import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import type { InstantiateTemplateRequest, OkResponse, ProjectTeam, TeamInput, WorkspaceRole } from "@orca/protocol";
import { and, asc, eq, inArray } from "drizzle-orm";
import { isUniqueViolation } from "../common/db-errors.js";
import { assertProjectHandlesFree } from "../common/project-handles.js";
import { requireProject } from "../common/project-lookup.js";
import { DATABASE, type Database, type Transaction } from "../db/database.module.js";
import { projectAgents, projects, projectTeams, teamTemplateAgents, teamTemplates } from "../db/schema.js";
import { assertMayGrantFull } from "./permission-rules.js";
import { toProjectTeam } from "./team-views.js";

/**
 * Teams eines Projekts (FR-TEAM-03). Eine Vorlage wird kopiert und danach im Projekt angepasst. Handles von Teams,
 * Agents und Mitgliedern teilen sich einen Namensraum (@mentions, FR-TEAM-05); die Eindeutigkeit prüft die
 * Transaktion unter einer Zeilensperre auf dem Projekt, der Unique-Index pro Tabelle ist die letzte Absicherung.
 */
@Injectable()
export class ProjectTeamsService {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async list(workspaceId: string, projectId: string): Promise<ProjectTeam[]> {
    await requireProject(this.db, workspaceId, projectId);
    const rows = await this.db.select().from(projectTeams).where(eq(projectTeams.projectId, projectId)).orderBy(asc(projectTeams.name), asc(projectTeams.id));
    const agents = await this.db.select().from(projectAgents).where(eq(projectAgents.projectId, projectId));
    return rows.map((row) => toProjectTeam(row, agents.filter((agent) => agent.teamId === row.id)));
  }

  /** Kopiert die Vorlage (Team und Agents) ins Projekt. 409, wenn ein Handle im Projekt schon vergeben ist. */
  async instantiate(role: WorkspaceRole, workspaceId: string, projectId: string, request: InstantiateTemplateRequest): Promise<ProjectTeam> {
    await requireProject(this.db, workspaceId, projectId);
    const teamId = await this.guarded(() =>
      this.db.transaction(async (tx) => {
        await this.lockProject(tx, projectId);
        const [template] = await tx
          .select()
          .from(teamTemplates)
          .where(and(eq(teamTemplates.id, request.templateId), eq(teamTemplates.workspaceId, workspaceId)))
          .limit(1);
        if (template === undefined) {
          throw new NotFoundException("Team-Vorlage nicht gefunden.");
        }
        const agents = await tx.select().from(teamTemplateAgents).where(eq(teamTemplateAgents.templateId, template.id)).orderBy(asc(teamTemplateAgents.position));
        const handle = request.handle ?? template.handle;
        assertMayGrantFull(role, agents.map((agent) => ({ id: undefined, mode: agent.permissionMode })));
        await assertProjectHandlesFree(tx, workspaceId, projectId, [handle, ...agents.map((agent) => agent.handle)]);
        const [team] = await tx
          .insert(projectTeams)
          .values({ projectId, templateId: template.id, name: template.name, handle, task: template.task, goal: template.goal, description: template.description, workingMode: template.workingMode })
          .returning({ id: projectTeams.id });
        if (team === undefined) {
          throw new Error("Team nicht angelegt.");
        }
        if (agents.length > 0) {
          await tx.insert(projectAgents).values(
            agents.map((agent, position) => ({
              projectId,
              teamId: team.id,
              name: agent.name,
              handle: agent.handle,
              rolePrompt: agent.rolePrompt,
              capability: agent.capability,
              repositoryAliases: agent.repositoryAliases,
              permissionMode: agent.permissionMode,
              allowedCommands: agent.allowedCommands,
              model: agent.model,
              position,
            })),
          );
        }
        return team.id;
      }),
    );
    return this.get(workspaceId, projectId, teamId);
  }

  /** Projektspezifische Anpassung: ersetzt die Felder des Teams und gleicht die Agents ab (Agents mit `id` werden aktualisiert, neue angelegt, fehlende entfernt). */
  async update(role: WorkspaceRole, workspaceId: string, projectId: string, teamId: string, input: TeamInput): Promise<ProjectTeam> {
    await requireProject(this.db, workspaceId, projectId);
    await this.guarded(() =>
      this.db.transaction(async (tx) => {
        await this.lockProject(tx, projectId);
        const [team] = await tx
          .select({ id: projectTeams.id })
          .from(projectTeams)
          .where(and(eq(projectTeams.id, teamId), eq(projectTeams.projectId, projectId)))
          .limit(1);
        if (team === undefined) {
          throw new NotFoundException("Team nicht gefunden.");
        }
        await assertNotCoordinatorTeam(tx, teamId);
        const existing = await tx.select({ id: projectAgents.id, mode: projectAgents.permissionMode }).from(projectAgents).where(eq(projectAgents.teamId, teamId));
        const existingIds = new Set(existing.map((agent) => agent.id));
        const alreadyFull = new Set(existing.filter((agent) => agent.mode === "full").map((agent) => agent.id));
        assertMayGrantFull(
          role,
          input.agents.map((agent) => ({ id: agent.id, mode: agent.permissions.mode })),
          alreadyFull,
        );
        await assertProjectHandlesFree(tx, workspaceId, projectId, [input.handle, ...input.agents.map((agent) => agent.handle)], teamId);
        await tx
          .update(projectTeams)
          .set({ name: input.name, handle: input.handle, task: input.task, goal: input.goal, description: input.description, workingMode: input.workingMode })
          .where(eq(projectTeams.id, teamId));
        const keptIds = new Set<string>();
        for (const [position, agent] of input.agents.entries()) {
          if (agent.id !== undefined && !existingIds.has(agent.id)) {
            throw new BadRequestException("Unbekannter Agent in diesem Team.");
          }
          const values = {
            name: agent.name,
            handle: agent.handle,
            rolePrompt: agent.rolePrompt,
            capability: agent.capability,
            repositoryAliases: agent.repositoryAliases,
            permissionMode: agent.permissions.mode,
            allowedCommands: agent.permissions.allowedCommands,
            model: agent.model,
            position,
          };
          if (agent.id === undefined) {
            await tx.insert(projectAgents).values({ projectId, teamId, ...values });
          } else {
            keptIds.add(agent.id);
            await tx.update(projectAgents).set(values).where(eq(projectAgents.id, agent.id));
          }
        }
        const removed = [...existingIds].filter((id) => !keptIds.has(id));
        if (removed.length > 0) {
          await tx.delete(projectAgents).where(inArray(projectAgents.id, removed));
        }
      }),
    );
    return this.get(workspaceId, projectId, teamId);
  }

  async remove(workspaceId: string, projectId: string, teamId: string): Promise<OkResponse> {
    await requireProject(this.db, workspaceId, projectId);
    await assertNotCoordinatorTeam(this.db, teamId);
    const removed = await this.db
      .delete(projectTeams)
      .where(and(eq(projectTeams.id, teamId), eq(projectTeams.projectId, projectId)))
      .returning({ id: projectTeams.id });
    if (removed.length === 0) {
      throw new NotFoundException("Team nicht gefunden.");
    }
    return { ok: true };
  }

  private async get(workspaceId: string, projectId: string, teamId: string): Promise<ProjectTeam> {
    const team = (await this.list(workspaceId, projectId)).find((candidate) => candidate.id === teamId);
    if (team === undefined) {
      throw new NotFoundException("Team nicht gefunden.");
    }
    return team;
  }

  private async lockProject(tx: Transaction, projectId: string): Promise<void> {
    await tx.select({ id: projects.id }).from(projects).where(eq(projects.id, projectId)).for("update");
  }

  private async guarded<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException("Ein Handle ist in diesem Projekt schon vergeben.");
      }
      throw error;
    }
  }
}

/** Das Koordinator-Team und sein Agent werden über die Projekteinstellungen gepflegt (FR-KOOR-01), nicht hier. */
async function assertNotCoordinatorTeam(executor: Database | Transaction, teamId: string): Promise<void> {
  const [coordinator] = await executor
    .select({ id: projectAgents.id })
    .from(projectAgents)
    .where(and(eq(projectAgents.teamId, teamId), eq(projectAgents.coordinator, true)))
    .limit(1);
  if (coordinator !== undefined) {
    throw new ConflictException("Das Koordinator-Team wird über die Projekteinstellungen gepflegt.");
  }
}
