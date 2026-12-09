import type { HarnessPluginId } from "@orca/protocol";
import type { TabItem } from "../ui/tab-bar";

/** Die Reiter der Projektseite; `id` steht in der URL als `?tab=…`. */
export type ProjectTab = "chat" | "jobs" | "board" | "files" | "settings";

interface ProjectTabItem extends TabItem {
  readonly id: ProjectTab;
}

export const PROJECT_TABS: readonly ProjectTabItem[] = [
  { id: "chat", label: "Chat" },
  { id: "jobs", label: "Jobs" },
  { id: "board", label: "Board" },
  { id: "files", label: "Ablage" },
  { id: "settings", label: "Einstellungen" },
];

/** Die Abschnitte der Einstellungen; `id` steht in der URL als `?section=…`. */
export const SETTINGS_SECTIONS = [
  { id: "teams", label: "Teams & Agenten", adminOnly: false },
  { id: "repositories", label: "Repositories", adminOnly: false },
  { id: "runner", label: "Runner", adminOnly: false },
  { id: "merge", label: "Merge", adminOnly: true },
  { id: "coordinator", label: "Koordinator", adminOnly: true },
  { id: "harness", label: "Harness", adminOnly: true },
  { id: "delete", label: "Projekt löschen", adminOnly: true },
] as const;

export type SettingsSection = (typeof SETTINGS_SECTIONS)[number]["id"];

export interface ProjectLocation {
  readonly tab: ProjectTab;
  readonly section: SettingsSection;
}

const DEFAULT_SECTION: SettingsSection = "teams";

function isSection(value: string | null): value is SettingsSection {
  return SETTINGS_SECTIONS.some((section) => section.id === value);
}

/** Die Reiter, die der Benutzer sieht: «Ablage» und «Board» nur, wenn ihr Plugin eingeschaltet ist. */
export function visibleTabs(plugins: readonly HarnessPluginId[]): readonly ProjectTabItem[] {
  return PROJECT_TABS.filter((tab) => (tab.id !== "files" || plugins.includes("scratchpad")) && (tab.id !== "board" || plugins.includes("board")));
}

/** Die Abschnitte, die der Benutzer sieht: Merge und Koordinator nur Owner und Admins. */
export function visibleSections(canAdmin: boolean): readonly (typeof SETTINGS_SECTIONS)[number][] {
  return SETTINGS_SECTIONS.filter((section) => canAdmin || !section.adminOnly);
}

/**
 * Löst `?tab=` und `?section=` zu Reiter und Abschnitt auf. Alte Links bleiben gültig: `teams`, `runner` und
 * `repositories` waren eigene Reiter und führen in den passenden Abschnitt der Einstellungen; das alte `settings`
 * (Merge und Koordinator) ohne Abschnitt führt zu Merge. Unbekanntes fällt auf den Chat bzw. die Teams zurück.
 */
export function resolveLocation(tab: string | null, section: string | null, canAdmin: boolean, plugins?: readonly HarnessPluginId[]): ProjectLocation {
  // Reiter, die ein ausgeschaltetes Plugin liefert, gibt es nicht: der Link führt in den Chat.
  if (plugins !== undefined && ((tab === "files" && !plugins.includes("scratchpad")) || (tab === "board" && !plugins.includes("board")))) {
    return { tab: "chat", section: DEFAULT_SECTION };
  }
  let resolvedTab: ProjectTab;
  let requested: string | null = section;
  switch (tab) {
    case "jobs":
      return { tab: "jobs", section: DEFAULT_SECTION };
    case "files":
      return { tab: "files", section: DEFAULT_SECTION };
    case "board":
      return { tab: "board", section: DEFAULT_SECTION };
    case "teams":
    case "runner":
    case "repositories":
      resolvedTab = "settings";
      requested = tab;
      break;
    case "settings":
      resolvedTab = "settings";
      requested = section ?? "merge";
      break;
    default:
      return { tab: "chat", section: DEFAULT_SECTION };
  }
  const allowed = visibleSections(canAdmin).some((candidate) => candidate.id === requested);
  return { tab: resolvedTab, section: isSection(requested) && allowed ? requested : DEFAULT_SECTION };
}
