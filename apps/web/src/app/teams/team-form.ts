import { FormArray, FormControl, FormGroup } from "@angular/forms";
import {
  type Agent,
  AgentInput,
  type AgentEffort,
  AllowedCommand,
  type AgentPermissions,
  CapabilityName,
  DEFAULT_AGENT_PERMISSIONS,
  Handle,
  PermissionMode,
  RepositoryAlias,
  type TeamInput,
  TeamInput as TeamInputSchema,
  type TeamTemplate,
} from "@orca/protocol";
import { localizeMessage, zodValidator } from "../auth/zod-validator";
import { t } from "../i18n/i18n";

// The same rules as the server (schemas from @orca/protocol), so form and API validate the same way.
const AGENT_VALIDATORS = {
  name: zodValidator(AgentInput.shape.name),
  handle: zodValidator(Handle),
  capability: zodValidator(CapabilityName),
  rolePrompt: zodValidator(AgentInput.shape.rolePrompt),
  model: zodValidator(AgentInput.shape.model),
};

const TEAM_VALIDATORS = {
  name: zodValidator(TeamInputSchema.shape.name),
  handle: zodValidator(Handle),
  task: zodValidator(TeamInputSchema.shape.task),
  goal: zodValidator(TeamInputSchema.shape.goal),
  description: zodValidator(TeamInputSchema.shape.description),
  workingMode: zodValidator(TeamInputSchema.shape.workingMode),
};

/** One choice of the permission mode with its label and a short explanation (FR-TEAM-02), in the active language. */
export interface PermissionModeOption {
  readonly value: PermissionMode;
  readonly label: string;
  readonly help: string;
}

/** The permission modes in the active language; call it inside a template or `computed` to follow language changes. */
export function permissionModeOptions(): readonly PermissionModeOption[] {
  return [
    { value: "read_only", label: t("teams.permission.readOnly.label"), help: t("teams.permission.readOnly.help") },
    { value: "edit", label: t("teams.permission.edit.label"), help: t("teams.permission.edit.help") },
    { value: "edit_and_run", label: t("teams.permission.editAndRun.label"), help: t("teams.permission.editAndRun.help") },
    { value: "full", label: t("teams.permission.full.label"), help: t("teams.permission.full.help") },
  ];
}

/** Explanation of a mode; empty for unknown values. */
export function permissionHelp(mode: string): string {
  return permissionModeOptions().find((option) => option.value === mode)?.help ?? "";
}

/** An agent as the server delivers it (template or project team). */
export interface AgentFormSource {
  readonly id: string;
  readonly name: string;
  readonly handle: string;
  readonly rolePrompt: string;
  readonly capability: string;
  readonly repositoryAliases: readonly string[];
  readonly permissions: AgentPermissions;
  /** Model of the CLI; `null` = CLI default. */
  readonly model: string | null;
  /** Reasoning effort; `null` = CLI default. */
  readonly effort: AgentEffort | null;
  /** Model provider; `null` = the CLI login on the host. */
  readonly providerId: string | null;
}

/** A team as templates and project teams deliver it. */
export interface TeamFormSource {
  readonly name: string;
  readonly handle: string;
  readonly task: string;
  readonly goal: string;
  readonly description: string;
  readonly workingMode: string;
  readonly agents: readonly AgentFormSource[];
}

/** Raw form values: aliases as text, separated by commas or spaces; commands one per line. */
export interface AgentFormRaw {
  readonly id: string;
  readonly name: string;
  readonly handle: string;
  readonly rolePrompt: string;
  readonly capability: string;
  readonly repositoryAliases: string;
  readonly permissionMode: string;
  readonly allowedCommands: string;
  readonly model: string;
  /** Reasoning effort; empty = CLI default. */
  readonly effort: string;
  /** Provider ID; empty = the CLI login on the host. */
  readonly providerId: string;
}

export interface TeamFormRaw {
  readonly name: string;
  readonly handle: string;
  readonly task: string;
  readonly goal: string;
  readonly description: string;
  readonly workingMode: string;
  readonly agents: readonly AgentFormRaw[];
}

export type AgentGroup = FormGroup<{
  id: FormControl<string>;
  name: FormControl<string>;
  handle: FormControl<string>;
  rolePrompt: FormControl<string>;
  capability: FormControl<string>;
  repositoryAliases: FormControl<string>;
  permissionMode: FormControl<PermissionMode>;
  allowedCommands: FormControl<string>;
  model: FormControl<string>;
  effort: FormControl<string>;
  providerId: FormControl<string>;
}>;

export type TeamGroup = FormGroup<{
  name: FormControl<string>;
  handle: FormControl<string>;
  task: FormControl<string>;
  goal: FormControl<string>;
  description: FormControl<string>;
  workingMode: FormControl<string>;
  agents: FormArray<AgentGroup>;
}>;

export const EMPTY_TEAM: TeamFormSource = { name: "", handle: "", task: "", goal: "", description: "", workingMode: "", agents: [] };

export const EMPTY_AGENT: AgentFormSource = {
  id: "",
  name: "",
  handle: "",
  rolePrompt: "",
  capability: "claude",
  repositoryAliases: [],
  permissions: DEFAULT_AGENT_PERMISSIONS,
  model: null,
  effort: null,
  providerId: null,
};

/** Commands from the text field: one line per command; empty lines are dropped. */
export function parseCommandLines(text: string): string[] {
  return text
    .split("\n")
    .map((command) => command.trim())
    .filter((command) => command !== "");
}

/** Checks the commands one by one; returns the first invalid line or `undefined`. */
export function firstInvalidCommand(text: string): string | undefined {
  return parseCommandLines(text).find((command) => !AllowedCommand.safeParse(command).success);
}

/** Aliases from the text field: comma, space or line break separate them; empty entries are dropped. */
export function parseAliasList(text: string): string[] {
  return text
    .split(/[\s,]+/)
    .map((alias) => alias.trim())
    .filter((alias) => alias !== "");
}

export function teamSourceOf(team: Pick<TeamTemplate, "name" | "handle" | "task" | "goal" | "description" | "workingMode" | "agents">): TeamFormSource {
  return {
    name: team.name,
    handle: team.handle,
    task: team.task,
    goal: team.goal,
    description: team.description,
    workingMode: team.workingMode,
    agents: team.agents.map((agent: Agent) => ({
      id: agent.id,
      name: agent.name,
      handle: agent.handle,
      rolePrompt: agent.rolePrompt,
      capability: agent.capability,
      repositoryAliases: agent.repositoryAliases,
      permissions: agent.permissions,
      model: agent.model,
      effort: agent.effort,
      providerId: agent.providerId,
    })),
  };
}

export function newAgentGroup(agent: AgentFormSource = EMPTY_AGENT): AgentGroup {
  return new FormGroup({
    id: new FormControl(agent.id, { nonNullable: true }),
    name: new FormControl(agent.name, { nonNullable: true, validators: [AGENT_VALIDATORS.name] }),
    handle: new FormControl(agent.handle, { nonNullable: true, validators: [AGENT_VALIDATORS.handle] }),
    rolePrompt: new FormControl(agent.rolePrompt, { nonNullable: true, validators: [AGENT_VALIDATORS.rolePrompt] }),
    capability: new FormControl(agent.capability, { nonNullable: true, validators: [AGENT_VALIDATORS.capability] }),
    repositoryAliases: new FormControl(agent.repositoryAliases.join(", "), { nonNullable: true }),
    permissionMode: new FormControl<PermissionMode>(agent.permissions.mode, { nonNullable: true }),
    allowedCommands: new FormControl(agent.permissions.allowedCommands.join("\n"), { nonNullable: true }),
    model: new FormControl(agent.model ?? "", { nonNullable: true, validators: [AGENT_VALIDATORS.model] }),
    effort: new FormControl(agent.effort ?? "", { nonNullable: true }),
    providerId: new FormControl(agent.providerId ?? "", { nonNullable: true }),
  });
}

export function newTeamGroup(team: TeamFormSource = EMPTY_TEAM): TeamGroup {
  return new FormGroup({
    name: new FormControl(team.name, { nonNullable: true, validators: [TEAM_VALIDATORS.name] }),
    handle: new FormControl(team.handle, { nonNullable: true, validators: [TEAM_VALIDATORS.handle] }),
    task: new FormControl(team.task, { nonNullable: true, validators: [TEAM_VALIDATORS.task] }),
    goal: new FormControl(team.goal, { nonNullable: true, validators: [TEAM_VALIDATORS.goal] }),
    description: new FormControl(team.description, { nonNullable: true, validators: [TEAM_VALIDATORS.description] }),
    workingMode: new FormControl(team.workingMode, { nonNullable: true, validators: [TEAM_VALIDATORS.workingMode] }),
    agents: new FormArray(team.agents.map((agent) => newAgentGroup(agent))),
  });
}

export type TeamBuildResult = { readonly ok: true; readonly value: TeamInput } | { readonly ok: false; readonly messages: readonly string[] };

/**
 * Builds the server input from the form values. It is validated with the same schemas as on the server
 * (`TeamInput`), including duplicate handles. Empty agent IDs mean: new agent. Messages are in the active language.
 */
export function buildTeamInput(raw: TeamFormRaw): TeamBuildResult {
  const candidate = {
    name: raw.name,
    handle: raw.handle,
    task: raw.task,
    goal: raw.goal,
    description: raw.description,
    workingMode: raw.workingMode,
    agents: raw.agents.map((agent) => ({
      ...(agent.id === "" ? {} : { id: agent.id }),
      name: agent.name,
      handle: agent.handle,
      rolePrompt: agent.rolePrompt,
      capability: agent.capability,
      repositoryAliases: parseAliasList(agent.repositoryAliases),
      permissions: { mode: agent.permissionMode, allowedCommands: parseCommandLines(agent.allowedCommands) },
      model: agent.model,
      effort: agent.effort,
      providerId: agent.providerId === "" ? null : agent.providerId,
    })),
  };
  const result = TeamInputSchema.safeParse(candidate);
  if (result.success) {
    return { ok: true, value: result.data };
  }
  return { ok: false, messages: result.error.issues.map((issue) => localizeMessage(issue.message)) };
}

/** Checks an agent's aliases one by one; returns the first invalid one or `undefined`. */
export function firstInvalidAlias(text: string): string | undefined {
  return parseAliasList(text).find((alias) => !RepositoryAlias.safeParse(alias).success);
}
