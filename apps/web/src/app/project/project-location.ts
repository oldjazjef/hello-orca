import type { HarnessPluginId } from "@orca/protocol";
import { t, type MessageKey } from "../i18n/i18n";
import type { TabItem } from "../ui/tab-bar";

/** The tabs of the project page; `id` appears in the URL as `?tab=…`. */
export type ProjectTab = "chat" | "jobs" | "board" | "files" | "knowledge" | "settings";

interface ProjectTabItem extends TabItem {
  readonly id: ProjectTab;
}

const TAB_IDS: readonly ProjectTab[] = ["chat", "jobs", "board", "files", "knowledge", "settings"];

const TAB_LABELS = {
  chat: "project.tabs.chat",
  jobs: "project.tabs.jobs",
  board: "project.tabs.board",
  files: "project.tabs.files",
  knowledge: "project.tabs.knowledge",
  settings: "project.tabs.settings",
} as const satisfies Record<ProjectTab, MessageKey>;

/** All tabs with their label in the active language (call inside a `computed` to follow language changes). */
export function projectTabs(): readonly ProjectTabItem[] {
  return TAB_IDS.map((id) => ({ id, label: t(TAB_LABELS[id]) }));
}

/** The settings sections; `id` appears in the URL as `?section=…`. */
export const SETTINGS_SECTIONS = [
  { id: "general", labelKey: "project.settings.sections.general", adminOnly: true },
  { id: "teams", labelKey: "project.settings.sections.teams", adminOnly: false },
  { id: "repositories", labelKey: "project.settings.sections.repositories", adminOnly: false },
  { id: "runner", labelKey: "project.settings.sections.runner", adminOnly: false },
  { id: "schedules", labelKey: "project.settings.sections.schedules", adminOnly: false },
  { id: "merge", labelKey: "project.settings.sections.merge", adminOnly: true },
  { id: "coordinator", labelKey: "project.settings.sections.coordinator", adminOnly: true },
  { id: "knowledge", labelKey: "project.settings.sections.knowledge", adminOnly: false },
  { id: "harness", labelKey: "project.settings.sections.harness", adminOnly: true },
  { id: "storage", labelKey: "project.settings.sections.storage", adminOnly: true },
  { id: "remote", labelKey: "project.settings.sections.remote", adminOnly: true },
  { id: "delete", labelKey: "project.settings.sections.delete", adminOnly: true },
] as const satisfies readonly { readonly id: string; readonly labelKey: MessageKey; readonly adminOnly: boolean }[];

export type SettingsSection = (typeof SETTINGS_SECTIONS)[number]["id"];

/** Sub-views of the files tab; `references` appears in the URL as `?view=references`. */
export type FilesView = "list" | "references";

/** Resolves `?view=` of the files tab; anything unknown is the file list. */
export function filesViewOf(view: string | null): FilesView {
  return view === "references" ? "references" : "list";
}

export interface ProjectLocation {
  readonly tab: ProjectTab;
  readonly section: SettingsSection;
}

const DEFAULT_SECTION: SettingsSection = "teams";

function isSection(value: string | null): value is SettingsSection {
  return SETTINGS_SECTIONS.some((section) => section.id === value);
}

/** The tabs the user sees: "Files" and "Board" only when their plugin is enabled. */
export function visibleTabs(plugins: readonly HarnessPluginId[]): readonly ProjectTabItem[] {
  return projectTabs().filter((tab) => (tab.id !== "files" || plugins.includes("scratchpad")) && (tab.id !== "board" || plugins.includes("board")));
}

/** The sections the user sees: merge and coordinator only for owners and admins. */
export function visibleSections(canAdmin: boolean): readonly (typeof SETTINGS_SECTIONS)[number][] {
  return SETTINGS_SECTIONS.filter((section) => canAdmin || !section.adminOnly);
}

/**
 * Resolves `?tab=` and `?section=` to a tab and section. Old links stay valid: `teams`, `runner` and
 * `repositories` used to be tabs of their own and lead to the matching settings section; the old `settings`
 * (merge and coordinator) without a section leads to merge. Unknown values fall back to chat or teams.
 */
export function resolveLocation(tab: string | null, section: string | null, canAdmin: boolean, plugins?: readonly HarnessPluginId[]): ProjectLocation {
  // Tabs provided by a disabled plugin do not exist: the link leads to the chat.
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
    case "knowledge":
      return { tab: "knowledge", section: DEFAULT_SECTION };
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
