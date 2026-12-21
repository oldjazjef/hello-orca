import { ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import type { OkResponse, TeamInput, TeamTemplate } from "@orca/protocol";
import { and, asc, eq, inArray } from "drizzle-orm";
import { AuditService } from "../audit/audit.service.js";
import { isUniqueViolation } from "../common/db-errors.js";
import { DATABASE, type Database, type Transaction } from "../db/database.module.js";
import { teamTemplateAgents, teamTemplates } from "../db/schema.js";
import { ModelProvidersService } from "../providers/model-providers.service.js";
import type { WorkspaceMembership } from "../workspaces/workspace-access.guard.js";
import { toTemplate } from "./team-views.js";

/** Workspace-wide team templates (FR-TEAM-01/02). All members may read, only owners and admins change (controller). */
@Injectable()
export class TemplatesService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
    private readonly providers: ModelProvidersService,
  ) {}

  async list(workspaceId: string): Promise<TeamTemplate[]> {
    const rows = await this.db.select().from(teamTemplates).where(eq(teamTemplates.workspaceId, workspaceId)).orderBy(asc(teamTemplates.name), asc(teamTemplates.id));
    const agents = rows.length === 0 ? [] : await this.db.select().from(teamTemplateAgents).where(inArray(teamTemplateAgents.templateId, rows.map((row) => row.id)));
    return rows.map((row) => toTemplate(row, agents.filter((agent) => agent.templateId === row.id)));
  }

  async get(workspaceId: string, templateId: string): Promise<TeamTemplate> {
    const found = (await this.list(workspaceId)).find((template) => template.id === templateId);
    if (found === undefined) {
      throw new NotFoundException("Team template not found.");
    }
    return found;
  }

  async create(membership: WorkspaceMembership, input: TeamInput): Promise<TeamTemplate> {
    try {
      const id = await this.db.transaction(async (tx) => {
        const [row] = await tx
          .insert(teamTemplates)
          .values({ workspaceId: membership.workspaceId, name: input.name, handle: input.handle, task: input.task, goal: input.goal, description: input.description, workingMode: input.workingMode })
          .returning({ id: teamTemplates.id });
        if (row === undefined) {
          throw new Error("Template not created.");
        }
        await this.insertAgents(tx, membership.workspaceId, row.id, input);
        await this.audit.record(tx, { workspaceId: membership.workspaceId, actorUserId: membership.userId, action: "team_template.created", target: { templateId: row.id, name: input.name } });
        return row.id;
      });
      return await this.get(membership.workspaceId, id);
    } catch (error) {
      throw conflictOrRethrow(error);
    }
  }

  /** Replaces the template including agents. Existing project teams are copies and stay unchanged (FR-TEAM-06 is optional). */
  async update(membership: WorkspaceMembership, templateId: string, input: TeamInput): Promise<TeamTemplate> {
    try {
      await this.db.transaction(async (tx) => {
        const updated = await tx
          .update(teamTemplates)
          .set({ name: input.name, handle: input.handle, task: input.task, goal: input.goal, description: input.description, workingMode: input.workingMode })
          .where(and(eq(teamTemplates.id, templateId), eq(teamTemplates.workspaceId, membership.workspaceId)))
          .returning({ id: teamTemplates.id });
        if (updated.length === 0) {
          throw new NotFoundException("Team template not found.");
        }
        await tx.delete(teamTemplateAgents).where(eq(teamTemplateAgents.templateId, templateId));
        await this.insertAgents(tx, membership.workspaceId, templateId, input);
        await this.audit.record(tx, { workspaceId: membership.workspaceId, actorUserId: membership.userId, action: "team_template.updated", target: { templateId, name: input.name } });
      });
      return await this.get(membership.workspaceId, templateId);
    } catch (error) {
      throw conflictOrRethrow(error);
    }
  }

  async remove(membership: WorkspaceMembership, templateId: string): Promise<OkResponse> {
    await this.db.transaction(async (tx) => {
      const removed = await tx
        .delete(teamTemplates)
        .where(and(eq(teamTemplates.id, templateId), eq(teamTemplates.workspaceId, membership.workspaceId)))
        .returning({ id: teamTemplates.id, name: teamTemplates.name });
      const [row] = removed;
      if (row === undefined) {
        throw new NotFoundException("Team template not found.");
      }
      await this.audit.record(tx, { workspaceId: membership.workspaceId, actorUserId: membership.userId, action: "team_template.deleted", target: { templateId, name: row.name } });
    });
    return { ok: true };
  }

  private async insertAgents(tx: Transaction, workspaceId: string, templateId: string, input: TeamInput): Promise<void> {
    if (input.agents.length === 0) {
      return;
    }
    await this.providers.assertAgentProviders(tx, workspaceId, input.agents);
    await tx.insert(teamTemplateAgents).values(
      input.agents.map((agent, position) => ({
        templateId,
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
      })),
    );
  }
}

function conflictOrRethrow(error: unknown): unknown {
  return isUniqueViolation(error) ? new ConflictException("The handle is already taken in this template.") : error;
}
