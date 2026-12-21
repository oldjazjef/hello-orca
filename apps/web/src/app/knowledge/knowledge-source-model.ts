import type {
  ConnectorInfo,
  ConnectorManifest,
  ConnectorSettingField,
  ConnectorSettingValues,
  ConnectorSource,
  KnowledgeSourceLimits,
  KnowledgeSyncRun,
  SyncRunStatus,
} from "@orca/protocol";
import { t } from "../i18n/i18n";
import type { PillVariant } from "../ui/pill";

/** Values of the non-secret settings while a form is open: everything as text, except switches. */
export type SettingsDraft = Readonly<Record<string, string | boolean>>;

/** Draft of the settings: the saved value, else the manifest default, else empty. Secret fields are not part of it. */
export function settingsDraft(fields: readonly ConnectorSettingField[], current: ConnectorSettingValues = {}): SettingsDraft {
  const draft: Record<string, string | boolean> = {};
  for (const field of fields) {
    if (field.secret) {
      continue;
    }
    const value = current[field.key] ?? field.default;
    if (field.kind === "boolean") {
      draft[field.key] = value === true || value === "true";
    } else {
      draft[field.key] = value === undefined ? "" : String(value);
    }
  }
  return draft;
}

/** The settings as the API wants them: numbers as numbers, empty optional fields left out. */
export function settingsPayload(fields: readonly ConnectorSettingField[], draft: SettingsDraft): ConnectorSettingValues {
  const values: Record<string, string | number | boolean> = {};
  for (const field of fields) {
    if (field.secret) {
      continue;
    }
    const value = draft[field.key];
    if (typeof value === "boolean") {
      values[field.key] = value;
      continue;
    }
    const text = (value ?? "").trim();
    if (text === "") {
      continue;
    }
    if (field.kind === "number") {
      const parsed = Number(text);
      if (Number.isFinite(parsed)) {
        values[field.key] = parsed;
      }
    } else {
      values[field.key] = field.kind === "textarea" ? (value ?? "") : text;
    }
  }
  return values;
}

/** The secrets to send: entered values, and `null` for the ones removed. Empty fields stay untouched. */
export function secretsPayload(entered: Readonly<Record<string, string>>, removed: ReadonlySet<string>): Record<string, string | null> {
  const values: Record<string, string | null> = {};
  for (const key of removed) {
    values[key] = null;
  }
  for (const [key, value] of Object.entries(entered)) {
    if (value !== "") {
      values[key] = value;
    }
  }
  return values;
}

/** Labels of the required settings that have no value yet (secrets count as set when saved or entered and not removed). */
export function missingRequired(
  fields: readonly ConnectorSettingField[],
  draft: SettingsDraft,
  secretsSaved: readonly string[],
  secretsEntered: Readonly<Record<string, string>>,
  secretsRemoved: ReadonlySet<string>,
): string[] {
  const missing: string[] = [];
  for (const field of fields) {
    if (!field.required) {
      continue;
    }
    if (field.secret) {
      const entered = (secretsEntered[field.key] ?? "") !== "";
      const kept = secretsSaved.includes(field.key) && !secretsRemoved.has(field.key);
      if (!entered && !kept) {
        missing.push(field.label);
      }
    } else if (field.kind !== "boolean" && String(draft[field.key] ?? "").trim() === "") {
      missing.push(field.label);
    }
  }
  return missing;
}

/** The connector has a setting that names a folder on the host: the source needs a host of its own. */
export function needsHostFolder(manifest: ConnectorManifest, draft: SettingsDraft): boolean {
  return manifest.settings.some((field) => field.kind === "path" && String(draft[field.key] ?? "").trim() !== "");
}

/** Share of a limit that is used, 0 to 100; no limit (0) counts as unused. */
export function usedPercent(used: number, limit: number): number {
  return limit <= 0 ? 0 : Math.min(100, Math.round((used / limit) * 100));
}

export function connectorIcon(id: string): string {
  switch (id) {
    case "confluence":
      return "lucideBookOpen";
    case "jira":
      return "lucideSquareKanban";
    case "sharepoint":
      return "lucideFolderTree";
    case "notion":
      return "lucideNotebook";
    case "google-drive":
      return "lucideHardDrive";
    case "website":
      return "lucideGlobe";
    case "obsidian":
      return "lucideGem";
    case "mcp":
      return "lucidePlug";
    default:
      return "lucideBlocks";
  }
}

export function runStatusLabel(status: SyncRunStatus): string {
  return t(`knowledge.connectors.runStatus.${status}`);
}

export function runStatusVariant(status: SyncRunStatus): PillVariant {
  switch (status) {
    case "succeeded":
      return "success";
    case "failed":
      return "danger";
    case "running":
    case "queued":
      return "info";
    case "cancelled":
      return "neutral";
  }
}

export function isRunActive(run: Pick<KnowledgeSyncRun, "status"> | null | undefined): boolean {
  return run?.status === "queued" || run?.status === "running";
}

/** The state of a source as one pill: disabled, never run, or what the last sync did. */
export function sourceStatus(source: Pick<ConnectorSource, "enabled" | "lastSync">): { readonly variant: PillVariant; readonly label: string } {
  if (!source.enabled) {
    return { variant: "neutral", label: t("knowledge.connectors.status.disabled") };
  }
  const run = source.lastSync;
  if (run === null) {
    return { variant: "neutral", label: t("knowledge.connectors.status.never") };
  }
  return { variant: runStatusVariant(run.status), label: runStatusLabel(run.status) };
}

/** Numbers of a finished run in one line: "12 new, 3 changed, 85 unchanged, 1 removed". */
export function runSummary(run: KnowledgeSyncRun): string {
  return t("knowledge.connectors.runNumbers", { created: run.created, changed: run.changed, unchanged: run.unchanged, removed: run.removed });
}

/** The URL a source system calls to start a sync. */
export function webhookUrl(origin: string, path: string): string {
  return `${origin.replace(/\/$/, "")}${path}`;
}

/** Whole number from a text field, kept inside `[min, max]`; `fallback` for anything else. */
export function boundedInt(text: string, min: number, max: number, fallback: number): number {
  const parsed = Number.parseInt(text, 10);
  return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
}

export function limitsOf(texts: { readonly documents: string; readonly jobs: string; readonly chars: string }, defaults: KnowledgeSourceLimits, max: KnowledgeSourceLimits): KnowledgeSourceLimits {
  return {
    maxDocumentsPerSync: boundedInt(texts.documents, 1, max.maxDocumentsPerSync, defaults.maxDocumentsPerSync),
    maxExtractionJobsPerDay: boundedInt(texts.jobs, 0, max.maxExtractionJobsPerDay, defaults.maxExtractionJobsPerDay),
    maxCharsPerDay: boundedInt(texts.chars, 0, max.maxCharsPerDay, defaults.maxCharsPerDay),
  };
}

/** The connector of a source in the catalogue, if it is still installed. */
export function connectorOf(connectors: readonly ConnectorInfo[], connectorId: string): ConnectorInfo | undefined {
  return connectors.find((connector) => connector.manifest.id === connectorId);
}

export function originLabel(origin: "builtin" | "npm" | "github"): string {
  return t(`knowledge.connectors.origin.${origin}`);
}

export function triggerLabel(trigger: "manual" | "schedule" | "webhook" | "test"): string {
  return t(`knowledge.connectors.trigger.${trigger}`);
}

export function documentStateLabel(state: "new" | "changed" | "extracted" | "removed"): string {
  return t(`knowledge.connectors.documents.states.${state}`);
}

export function stepLabel(step: "connector" | "settings" | "host" | "schedule" | "limits" | "test"): string {
  return t(`knowledge.connectors.dialog.steps.${step}`);
}
