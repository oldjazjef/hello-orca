import { z } from "zod";
import { CapabilityName } from "./host.js";
import { OptionalAgentModel } from "./models.js";
import { AgentPermissions, DEFAULT_AGENT_PERMISSIONS } from "./permissions.js";
import { HANDLE_PATTERN } from "./workspaces.js";
import { IsoTimestamp, RepositoryAlias } from "./workspaces.js";

// Team-Vorlagen und Projekt-Teams mit Agents (FR-TEAM-01..05).

export const Handle = z
  .string()
  .trim()
  .toLowerCase()
  .regex(HANDLE_PATTERN, { error: "Nur Kleinbuchstaben, Ziffern und Bindestriche, höchstens 32 Zeichen, nicht mit Bindestrich beginnen." });

const name = (label: string) =>
  z
    .string()
    .trim()
    .min(1, { error: `Bitte ${label} eingeben.` })
    .max(100, { error: "Höchstens 100 Zeichen erlaubt." });

/** Ein Prompt-Feld (Aufgabe, Ziel, Beschreibung, Arbeitsweise); darf leer sein. */
const PromptText = z.string().trim().max(5000, { error: "Höchstens 5000 Zeichen erlaubt." }).default("");

/** Ein Agent einer Vorlage bzw. eines Projekt-Teams (FR-TEAM-02). `id` nur beim Bearbeiten eines bestehenden Projekt-Agents. */
export const AgentInput = z.object({
  id: z.uuid().optional(),
  name: name("einen Agent-Namen"),
  handle: Handle,
  /** Rolle bzw. Prompt-Ergänzung des Agents. */
  rolePrompt: z.string().trim().max(10_000, { error: "Höchstens 10000 Zeichen erlaubt." }).default(""),
  /** Benötigte Capability, frei definierbar (z. B. `claude`, `codex`, `gpu`); das Scheduling matcht über diesen Namen. */
  capability: CapabilityName,
  /** Erlaubte Repository-Aliasse; leer bedeutet alle Repositories des Projekts. */
  repositoryAliases: z.array(RepositoryAlias).max(100).default([]),
  /** Berechtigungsmodus und freigegebene Befehle (FR-TEAM-02); ohne Angabe `edit`. */
  permissions: AgentPermissions.default(DEFAULT_AGENT_PERMISSIONS),
  /** Modell der CLI (z. B. `sonnet`); leer oder `null` = Standard der CLI. */
  model: OptionalAgentModel,
});
export type AgentInput = z.output<typeof AgentInput>;
export type AgentInputInput = z.input<typeof AgentInput>;

/** Team-Definition, wie sie Vorlagen und Projekt-Teams beim Anlegen und Ändern erhalten. */
export const TeamInput = z
  .object({
    name: name("einen Team-Namen"),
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
        context.addIssue({ code: "custom", path: ["agents", index, "handle"], message: `Der Handle «${agent.handle}» wird mehrfach verwendet.` });
      }
      seen.add(agent.handle);
      if (agent.capability === "codex" && agent.permissions.mode === "edit_and_run") {
        context.addIssue({
          code: "custom",
          path: ["agents", index, "permissions", "mode"],
          message: "Der Modus «Dateien ändern und freigegebene Befehle ausführen» ist für Codex-Agents noch nicht verfügbar.",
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
  /** Modell der CLI; `null` = Standard der CLI. */
  model: z.string().nullable(),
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
  /** Vorlage, aus der das Team instanziiert wurde; `null` bei gelöschter Vorlage. */
  templateId: z.uuid().nullable(),
  ...teamFields,
  createdAt: IsoTimestamp,
});
export type ProjectTeam = z.infer<typeof ProjectTeam>;

export const ProjectTeamListResponse = z.object({ teams: z.array(ProjectTeam) });
export type ProjectTeamListResponse = z.infer<typeof ProjectTeamListResponse>;

/** Body von `POST /api/workspaces/:id/projects/:projectId/teams` (FR-TEAM-03): kopiert die Vorlage ins Projekt. */
export const InstantiateTemplateRequest = z.object({
  templateId: z.uuid(),
  /** Anderer Handle für das Team, falls der der Vorlage im Projekt schon vergeben ist. */
  handle: Handle.optional(),
});
export type InstantiateTemplateRequest = z.infer<typeof InstantiateTemplateRequest>;
