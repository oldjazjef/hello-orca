import { FormArray, FormControl, FormGroup } from "@angular/forms";
import { type Agent, AgentInput, CapabilityName, Handle, RepositoryAlias, type TeamInput, TeamInput as TeamInputSchema, type TeamTemplate } from "@orca/protocol";
import { zodValidator } from "../auth/zod-validator";

// Dieselben Regeln wie der Server (Schemas aus @orca/protocol), damit Formular und API gleich prüfen.
const AGENT_VALIDATORS = {
  name: zodValidator(AgentInput.shape.name),
  handle: zodValidator(Handle),
  capability: zodValidator(CapabilityName),
  rolePrompt: zodValidator(AgentInput.shape.rolePrompt),
};

const TEAM_VALIDATORS = {
  name: zodValidator(TeamInputSchema.shape.name),
  handle: zodValidator(Handle),
  task: zodValidator(TeamInputSchema.shape.task),
  goal: zodValidator(TeamInputSchema.shape.goal),
  description: zodValidator(TeamInputSchema.shape.description),
  workingMode: zodValidator(TeamInputSchema.shape.workingMode),
};

/** Ein Agent, wie ihn der Server liefert (Vorlage oder Projekt-Team). */
export interface AgentFormSource {
  readonly id: string;
  readonly name: string;
  readonly handle: string;
  readonly rolePrompt: string;
  readonly capability: string;
  readonly repositoryAliases: readonly string[];
}

/** Ein Team, wie es Vorlagen und Projekt-Teams liefern. */
export interface TeamFormSource {
  readonly name: string;
  readonly handle: string;
  readonly task: string;
  readonly goal: string;
  readonly description: string;
  readonly workingMode: string;
  readonly agents: readonly AgentFormSource[];
}

/** Rohwerte des Formulars: Aliasse als Text, komma- oder leerzeichengetrennt. */
export interface AgentFormRaw {
  readonly id: string;
  readonly name: string;
  readonly handle: string;
  readonly rolePrompt: string;
  readonly capability: string;
  readonly repositoryAliases: string;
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

export const EMPTY_AGENT: AgentFormSource = { id: "", name: "", handle: "", rolePrompt: "", capability: "claude", repositoryAliases: [] };

/** Aliasse aus dem Textfeld: Komma, Leerzeichen oder Zeilenumbruch trennen; leere Einträge fallen weg. */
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
 * Baut aus den Formularwerten die Eingabe für den Server. Geprüft wird mit denselben Schemas wie auf dem Server
 * (`TeamInput`), einschliesslich doppelter Handles. Leere Agent-IDs bedeuten: neuer Agent.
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
    })),
  };
  const result = TeamInputSchema.safeParse(candidate);
  if (result.success) {
    return { ok: true, value: result.data };
  }
  return { ok: false, messages: result.error.issues.map((issue) => issue.message) };
}

/** Prüft die Aliasse eines Agents einzeln; liefert den ersten ungültigen oder `undefined`. */
export function firstInvalidAlias(text: string): string | undefined {
  return parseAliasList(text).find((alias) => !RepositoryAlias.safeParse(alias).success);
}
