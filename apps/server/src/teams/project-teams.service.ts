import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import type { InstantiateTemplateRequest, OkResponse, ProjectTeam, TeamInput, WorkspaceRole } from "@orca/protocol";
import { and, asc, eq, inArray } from "drizzle-orm";
import { isUniqueViolation } from "../common/db-errors.js";
import { assertProjectHandlesFree } from "../common/project-handles.js";
import { requireProject } from "../common/project-lookup.js";
import { DATABASE, type Database, type Transaction } from "../db/database.module.js";
import { ModelProvidersService } from "../providers/model-providers.service.js";
import { projectAgents, projects, projectTeams, teamTemplateAgents, teamTemplates } from "../db/schema.js";
import { assertMayGrantFull } from "./permission-rules.js";
import { toProjectTeam } from "./team-views.js";

/**
 * Teams of a project (FR-TEAM-03). A template is copied and then adapted in the project. Handles of teams,
 * agents and members share one namespace (@mentions, FR-TEAM-05); uniqueness is checked by the
 * transaction under a row lock on the project, the unique index per table is the last safeguard.
 */
@Injectable()
export class ProjectTeamsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly providers: ModelProvidersService,
  ) {}

  async list(workspaceId: string, projectId: string): Promise<ProjectTeam[]> {
    await requireProject(this.db, workspaceId, projectId);
    const rows = await this.db.select().from(projectTeams).where(eq(projectTeams.projectId, projectId)).orderBy(asc(projectTeams.name), asc(projectTeams.id));
    const agents = await this.db.select().from(projectAgents).where(eq(projectAgents.projectId, projectId));
    return rows.map((row) => toProjectTeam(row, agents.filter((agent) => agent.teamId === row.id)));
  }

  /** Copies the template (team and agents) into the project. 409 if a handle is already taken in the project. */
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
          throw new NotFoundException("Team template not found.");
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
          throw new Error("Team not created.");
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
              effort: agent.effort,
              providerId: agent.providerId,
              position,
            })),
          );
        }
        return team.id;
      }),
    );
    return this.get(workspaceId, projectId, teamId);
  }

  /** Project-specific adaptation: replaces the team's fields and reconciles the agents (agents with `id` are updated, new ones created, missing ones removed). */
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
          throw new NotFoundException("Team not found.");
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
        await this.providers.assertAgentProviders(tx, workspaceId, input.agents);
        await tx
          .update(projectTeams)
          .set({ name: input.name, handle: input.handle, task: input.task, goal: input.goal, description: input.description, workingMode: input.workingMode })
          .where(eq(projectTeams.id, teamId));
        const keptIds = new Set<string>();
        for (const [position, agent] of input.agents.entries()) {
          if (agent.id !== undefined && !existingIds.has(agent.id)) {
            throw new BadRequestException("Unknown agent in this team.");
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
            effort: agent.effort,
            providerId: agent.providerId,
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
      throw new NotFoundException("Team not found.");
    }
    return { ok: true };
  }

  private async get(workspaceId: string, projectId: string, teamId: string): Promise<ProjectTeam> {
    const team = (await this.list(workspaceId, projectId)).find((candidate) => candidate.id === teamId);
    if (team === undefined) {
      throw new NotFoundException("Team not found.");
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
        throw new ConflictException("A handle is already taken in this project.");
      }
      throw error;
    }
  }
}

/** The coordinator team and its agent are maintained via the project settings (FR-KOOR-01), not here. */
async function assertNotCoordinatorTeam(executor: Database | Transaction, teamId: string): Promise<void> {
  const [coordinator] = await executor
    .select({ id: projectAgents.id })
    .from(projectAgents)
    .where(and(eq(projectAgents.teamId, teamId), eq(projectAgents.coordinator, true)))
    .limit(1);
  if (coordinator !== undefined) {
    throw new ConflictException("The coordinator team is maintained via the project settings.");
  }
}
