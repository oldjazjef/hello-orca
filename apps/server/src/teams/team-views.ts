import type { Agent, ProjectTeam, TeamTemplate } from "@orca/protocol";
import { toIso } from "../common/time.js";
import type { ProjectAgentRow, ProjectTeamRow, TeamTemplateAgentRow, TeamTemplateRow } from "../db/schema.js";

type AgentRow = TeamTemplateAgentRow | ProjectAgentRow;

export function toAgent(row: AgentRow): Agent {
  return {
    id: row.id,
    name: row.name,
    handle: row.handle,
    rolePrompt: row.rolePrompt,
    capability: row.capability,
    repositoryAliases: row.repositoryAliases,
    permissions: { mode: row.permissionMode, allowedCommands: row.allowedCommands },
    model: row.model,
    effort: row.effort,
    providerId: row.providerId,
  };
}

function byPosition(a: AgentRow, b: AgentRow): number {
  return a.position - b.position || a.handle.localeCompare(b.handle);
}

export function toTemplate(row: TeamTemplateRow, agents: readonly TeamTemplateAgentRow[]): TeamTemplate {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    name: row.name,
    handle: row.handle,
    task: row.task,
    goal: row.goal,
    description: row.description,
    workingMode: row.workingMode,
    agents: [...agents].sort(byPosition).map(toAgent),
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  };
}

export function toProjectTeam(row: ProjectTeamRow, agents: readonly ProjectAgentRow[]): ProjectTeam {
  return {
    id: row.id,
    projectId: row.projectId,
    templateId: row.templateId,
    name: row.name,
    handle: row.handle,
    task: row.task,
    goal: row.goal,
    description: row.description,
    workingMode: row.workingMode,
    agents: [...agents].sort(byPosition).map(toAgent),
    createdAt: toIso(row.createdAt),
  };
}

/** The team prompt that the host passes to the agent (FR-JOB-05): the filled fields as sections. */
export function teamPromptText(team: Pick<ProjectTeamRow, "name" | "task" | "goal" | "description" | "workingMode">): string {
  const sections: [string, string][] = [
    ["Task", team.task],
    ["Goal", team.goal],
    ["Description", team.description],
    ["Working mode", team.workingMode],
  ];
  const filled = sections.filter(([, text]) => text.trim() !== "").map(([title, text]) => `${title}: ${text.trim()}`);
  return [`Team: ${team.name}`, ...filled].join("\n\n");
}
