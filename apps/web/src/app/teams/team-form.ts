import { FormArray, FormControl, FormGroup } from "@angular/forms";
import {
  type Agent,
  AgentInput,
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
import { zodValidator } from "../auth/zod-validator";

// Dieselben Regeln wie der Server (Schemas aus @orca/protocol), damit Formular und API gleich prüfen.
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

/** Auswahl des Berechtigungsmodus mit den Bezeichnungen aus dem Lastenheft und einer kurzen Erklärung (FR-TEAM-02). */
export const PERMISSION_MODE_OPTIONS: readonly { readonly value: PermissionMode; readonly label: string; readonly help: string }[] = [
  { value: "read_only", label: "Nur lesen", help: "Der Agent liest, sucht im Web und antwortet, ändert aber keine Dateien. Es gibt keinen Commit und keinen Pull Request." },
  {
    value: "edit",
    label: "Dateien ändern",
    help: "Der Agent darf Dateien ändern und im Runner Befehle ausführen (z. B. Abhängigkeiten installieren, Tests, Server starten). hello-orca committet und pusht danach.",
  },
  {
    value: "edit_and_run",
    label: "Dateien ändern und freigegebene Befehle ausführen",
    help: "Wie «Dateien ändern», aber nur die unten freigegebenen Befehle. Für Codex-Agents noch nicht verfügbar.",
  },
  {
    value: "full",
    label: "Alles erlaubt (nur in isolierten Runnern empfohlen)",
    help: "Der Agent darf alles, ohne Rückfrage. Nur Owner und Admins dürfen diesen Modus setzen.",
  },
];

/** Erklärung zu einem Modus; für unbekannte Werte leer. */
export function permissionHelp(mode: string): string {
  return PERMISSION_MODE_OPTIONS.find((option) => option.value === mode)?.help ?? "";
}

/** Ein Agent, wie ihn der Server liefert (Vorlage oder Projekt-Team). */
export interface AgentFormSource {
  readonly id: string;
  readonly name: string;
  readonly handle: string;
  readonly rolePrompt: string;
  readonly capability: string;
  readonly repositoryAliases: readonly string[];
  readonly permissions: AgentPermissions;
  /** Modell der CLI; `null` = Standard der CLI. */
  readonly model: string | null;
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

/** Rohwerte des Formulars: Aliasse als Text, komma- oder leerzeichengetrennt; Befehle je Zeile. */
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
};

/** Befehle aus dem Textfeld: eine Zeile je Befehl; leere Zeilen fallen weg. */
export function parseCommandLines(text: string): string[] {
  return text
    .split("\n")
    .map((command) => command.trim())
    .filter((command) => command !== "");
}

/** Prüft die Befehle einzeln; liefert die erste ungültige Zeile oder `undefined`. */
export function firstInvalidCommand(text: string): string | undefined {
  return parseCommandLines(text).find((command) => !AllowedCommand.safeParse(command).success);
}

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
      permissions: agent.permissions,
      model: agent.model,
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
      permissions: { mode: agent.permissionMode, allowedCommands: parseCommandLines(agent.allowedCommands) },
      model: agent.model,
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
