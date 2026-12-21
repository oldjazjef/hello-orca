import { z } from "zod";
import { CapabilityName } from "./host.js";
import { AgentEffort, OptionalAgentEffort, OptionalAgentModel } from "./models.js";
import { AgentPermissions, DEFAULT_AGENT_PERMISSIONS } from "./permissions.js";
import { HANDLE_PATTERN } from "./workspaces.js";
import { IsoTimestamp, RepositoryAlias } from "./workspaces.js";

// Team templates and project teams with agents (FR-TEAM-01..05).

export const Handle = z
  .string()
  .trim()
  .toLowerCase()
  .regex(HANDLE_PATTERN, { error: "Lowercase letters, digits and hyphens only, at most 32 characters, must not start with a hyphen." });

const name = (label: string) =>
  z
    .string()
    .trim()
    .min(1, { error: `Please enter ${label}.` })
    .max(100, { error: "At most 100 characters allowed." });

/** A prompt field (task, goal, description, way of working); may be empty. */
const PromptText = z.string().trim().max(5000, { error: "At most 5000 characters allowed." }).default("");

/** An agent of a template or a project team (FR-TEAM-02). `id` only when editing an existing project agent. */
export const AgentInput = z.object({
  id: z.uuid().optional(),
  name: name("an agent name"),
  handle: Handle,
  /** Role or prompt addition of the agent. */
  rolePrompt: z.string().trim().max(10_000, { error: "At most 10000 characters allowed." }).default(""),
  /** Required capability, freely definable (e.g. `claude`, `codex`, `gpu`); scheduling matches on this name. */
  capability: CapabilityName,
  /** Allowed repository aliases; empty means all repositories of the project. */
  repositoryAliases: z.array(RepositoryAlias).max(100).default([]),
  /** Permission mode and approved commands (FR-TEAM-02); `edit` when not given. */
  permissions: AgentPermissions.default(DEFAULT_AGENT_PERMISSIONS),
  /** Model of the CLI (e.g. `sonnet`); empty or `null` = CLI default. */
  model: OptionalAgentModel,
  /** Reasoning effort; empty or `null` = CLI default. */
  effort: OptionalAgentEffort,
  /** Model provider of the workspace (API key or compatible endpoint); `null` = the CLI's own login on the host. */
  providerId: z.uuid().nullable().default(null),
});
export type AgentInput = z.output<typeof AgentInput>;
export type AgentInputInput = z.input<typeof AgentInput>;

/** Team definition as templates and project teams receive it on creation and change. */
export const TeamInput = z
  .object({
    name: name("a team name"),
    handle: Handle,
    task: PromptText,
    goal: PromptText,
    description: PromptText,
    workingMode: PromptText,
    agents: z.array(AgentInput).max(50),
  })
  .superRefine((team, context) => {
    const seen = new Set<string>();
    team.agents.forEach((agent, index) => {
      if (seen.has(agent.handle) || agent.handle === team.handle) {
        context.addIssue({ code: "custom", path: ["agents", index, "handle"], message: `The handle "${agent.handle}" is used more than once.` });
      }
      seen.add(agent.handle);
      if (agent.capability === "codex" && agent.permissions.mode === "edit_and_run") {
        context.addIssue({
          code: "custom",
          path: ["agents", index, "permissions", "mode"],
          message: "The mode \"Change files and run approved commands\" is not yet available for Codex agents.",
        });
      }
    });
  });
export type TeamInput = z.output<typeof TeamInput>;
export type TeamInputInput = z.input<typeof TeamInput>;

export const Agent = z.object({
  id: z.uuid(),
  name: z.string(),
  handle: z.string(),
  rolePrompt: z.string(),
  capability: z.string(),
  repositoryAliases: z.array(z.string()),
  permissions: AgentPermissions,
  /** Model of the CLI; `null` = CLI default. */
  model: z.string().nullable(),
  /** Reasoning effort; `null` = CLI default. */
  effort: AgentEffort.nullable().default(null),
  /** Model provider; `null` = the CLI's own login on the host. */
  providerId: z.uuid().nullable(),
});
export type Agent = z.infer<typeof Agent>;

const teamFields = {
  name: z.string(),
  handle: z.string(),
  task: z.string(),
  goal: z.string(),
  description: z.string(),
  workingMode: z.string(),
  agents: z.array(Agent),
};

export const TeamTemplate = z.object({
  id: z.uuid(),
  workspaceId: z.uuid(),
  ...teamFields,
  createdAt: IsoTimestamp,
  updatedAt: IsoTimestamp,
});
export type TeamTemplate = z.infer<typeof TeamTemplate>;

export const TeamTemplateListResponse = z.object({ templates: z.array(TeamTemplate) });
export type TeamTemplateListResponse = z.infer<typeof TeamTemplateListResponse>;

export const ProjectTeam = z.object({
  id: z.uuid(),
  projectId: z.uuid(),
  /** Template from which the team was instantiated; `null` if the template was deleted. */
  templateId: z.uuid().nullable(),
  ...teamFields,
  createdAt: IsoTimestamp,
});
export type ProjectTeam = z.infer<typeof ProjectTeam>;

export const ProjectTeamListResponse = z.object({ teams: z.array(ProjectTeam) });
export type ProjectTeamListResponse = z.infer<typeof ProjectTeamListResponse>;

/** Body of `POST /api/workspaces/:id/projects/:projectId/teams` (FR-TEAM-03): copies the template into the project. */
export const InstantiateTemplateRequest = z.object({
  templateId: z.uuid(),
  /** Different handle for the team, in case the template's is already taken in the project. */
  handle: Handle.optional(),
});
export type InstantiateTemplateRequest = z.infer<typeof InstantiateTemplateRequest>;
