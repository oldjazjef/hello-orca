import type { ChangeSetStatus, SidebarJob, SidebarPullRequest } from "@orca/protocol";
import { jobProgressText, jobStatusDisplay, jobTitle } from "../../chat/job-labels";

/**
 * Gruppen der Seitenleiste «Läufe», wie in Claude: «Aktiv» arbeitet gerade oder braucht dich, «Inaktiv» wartet lange
 * oder hat noch offene Arbeit (PR offen, Konflikt, Fehler), «Gelöst» ist erledigt.
 */
export type RunGroupKey = "active" | "inactive" | "resolved";

/** Symbol eines Eintrags. */
export type RunIcon = "running" | "attention" | "waiting" | "open" | "failed" | "done" | "cancelled";

export interface RunItem {
  readonly job: SidebarJob;
  readonly group: RunGroupKey;
  readonly icon: RunIcon;
  /** Wartet auf dich: Antwort im Thread oder Anmeldung des Agents. */
  readonly attention: boolean;
  readonly badge: string | undefined;
  readonly title: string;
  /** Projekt · Agent #Nummer. */
  readonly meta: string;
  /** Eine Zeile Stand: Tätigkeit, worauf der Job wartet oder wie er endete. */
  readonly detail: string;
  /** Aktiv: Laufzeit; sonst wie lange die letzte Änderung her ist. */
  readonly time: string;
  readonly pullRequests: readonly SidebarPullRequest[];
}

export interface RunGroup {
  readonly key: RunGroupKey;
  readonly label: string;
  readonly items: readonly RunItem[];
}

export const RUN_GROUP_LABELS: Record<RunGroupKey, string> = { active: "Aktiv", inactive: "Inaktiv", resolved: "Gelöst" };

/** Ein wartender Job gilt nach dieser Zeit nicht mehr als aktiv, sondern als inaktiv. */
export const QUEUED_ACTIVE_MS = 60 * 60 * 1000;

const OPEN_CHANGE_SETS: readonly ChangeSetStatus[] = ["open", "approved", "merging", "partially_merged", "conflict", "failed"];

/**
 * Übernimmt ein `jobUpdated`-Ereignis: ersetzt den Job (die Pull Requests bleiben, bis die Liste neu lädt) oder hängt
 * ihn an. Ein neuer Versuch verdrängt ältere Versuche derselben Nummer.
 */
export function applyRunUpdate(list: readonly SidebarJob[], job: Omit<SidebarJob, "pullRequests">): readonly SidebarJob[] {
  const previous = list.find((entry) => entry.id === job.id);
  const rest = list.filter((entry) => entry.id !== job.id && !(entry.projectId === job.projectId && entry.number === job.number && entry.attempt < job.attempt));
  const olderAttemptKnown = list.some((entry) => entry.projectId === job.projectId && entry.number === job.number && entry.attempt > job.attempt);
  if (olderAttemptKnown) {
    return list;
  }
  return [...rest, { ...job, pullRequests: previous?.pullRequests ?? [] }];
}

/**
 * Ordnet einen Job einer Gruppe zu. `jobs` braucht es für Vorgänger, auf die der Job noch wartet. Ein archivierter Ablauf
 * gilt als erledigt, solange der Job nicht gerade arbeitet.
 */
export function runGroupOf(job: SidebarJob, jobs: ReadonlyMap<string, SidebarJob>, now: number): RunGroupKey {
  const group = baseGroup(job, jobs, now);
  return group === "inactive" && job.flowArchivedAt !== null ? "resolved" : group;
}

function baseGroup(job: SidebarJob, jobs: ReadonlyMap<string, SidebarJob>, now: number): RunGroupKey {
  if (job.closedAt !== null) {
    return "resolved";
  }
  switch (job.status) {
    case "assigned":
    case "running":
    case "waiting_for_input":
      return "active";
    case "queued": {
      if (job.waitingForLogin !== null) {
        return "active";
      }
      const waitsForPredecessor = job.dependsOnJobIds.some((id) => {
        const predecessor = jobs.get(id);
        return predecessor !== undefined && predecessor.status !== "succeeded";
      });
      return waitsForPredecessor || now - Date.parse(job.createdAt) > QUEUED_ACTIVE_MS ? "inactive" : "active";
    }
    case "failed":
      return "inactive";
    case "succeeded":
      return job.changeSetStatus !== null && OPEN_CHANGE_SETS.includes(job.changeSetStatus) ? "inactive" : "resolved";
    case "cancelled":
      return "resolved";
  }
}

/** Die drei Gruppen mit ihren Einträgen. Jobs unbekannter Projekte (z. B. gerade gelöscht) fallen weg. */
export function runGroups(jobs: readonly SidebarJob[], projectNames: ReadonlyMap<string, string>, now: number): readonly RunGroup[] {
  const byId = new Map(jobs.map((job) => [job.id, job]));
  const buckets: Record<RunGroupKey, RunItem[]> = { active: [], inactive: [], resolved: [] };
  for (const job of jobs) {
    const projectName = projectNames.get(job.projectId);
    if (projectName !== undefined) {
      const group = runGroupOf(job, byId, now);
      buckets[group].push(runItem(job, group, projectName, now));
    }
  }
  buckets.active.sort((a, b) => activeRank(a) - activeRank(b) || a.job.createdAt.localeCompare(b.job.createdAt));
  buckets.inactive.sort((a, b) => lastChange(b.job) - lastChange(a.job));
  buckets.resolved.sort((a, b) => lastChange(b.job) - lastChange(a.job));
  return (["active", "inactive", "resolved"] as const).map((key) => ({ key, label: RUN_GROUP_LABELS[key], items: buckets[key] }));
}

/** Kurze Dauer: «< 1 Min.», «4 Min.», «3 Std.», «8 Tg.». */
export function compactDuration(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  if (minutes < 1) {
    return "< 1 Min.";
  }
  if (minutes < 60) {
    return `${String(minutes)} Min.`;
  }
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${String(hours)} Std.` : `${String(Math.floor(hours / 24))} Tg.`;
}

function runItem(job: SidebarJob, group: RunGroupKey, projectName: string, now: number): RunItem {
  const attention = group === "active" && (job.status === "waiting_for_input" || job.waitingForLogin !== null);
  return {
    job,
    group,
    icon: runIcon(job, group, attention),
    attention,
    badge: job.waitingForLogin !== null ? "Anmeldung nötig" : attention ? "Wartet auf dich" : undefined,
    title: jobTitle(job),
    meta: `${projectName} · ${job.coordinator ? "Koordinator" : job.agentName} #${String(job.number)}`,
    detail: runDetail(job, group, now),
    time: group === "active" ? compactDuration(now - Date.parse(job.startedAt ?? job.createdAt)) : `vor ${compactDuration(now - lastChange(job))}`,
    pullRequests: job.pullRequests,
  };
}

function runIcon(job: SidebarJob, group: RunGroupKey, attention: boolean): RunIcon {
  if (attention) {
    return "attention";
  }
  if (group === "active") {
    return job.status === "queued" ? "waiting" : "running";
  }
  if (group === "inactive") {
    return job.status === "failed" || job.changeSetStatus === "conflict" || job.changeSetStatus === "failed" ? "failed" : job.status === "queued" ? "waiting" : "open";
  }
  return job.status === "cancelled" ? "cancelled" : job.status === "failed" ? "failed" : "done";
}

function runDetail(job: SidebarJob, group: RunGroupKey, now: number): string {
  if (job.waitingForLogin !== null) {
    return `${job.waitingForLogin.hostName} ist abgemeldet`;
  }
  if (job.status === "waiting_for_input" && job.closedAt === null) {
    return "Antwort im Thread nötig";
  }
  if (group === "resolved" && job.closedAt !== null) {
    return job.closeReason === null || job.closeReason === "" ? "Geschlossen" : `Geschlossen: ${job.closeReason}`;
  }
  const progress = jobProgressText(job, now);
  if (progress !== undefined) {
    return progress;
  }
  if (job.status === "failed") {
    return job.error === null ? "Fehlgeschlagen" : `Fehlgeschlagen: ${job.error}`;
  }
  if (job.status === "succeeded" && job.changeSetStatus === "open") {
    return "PR offen, wartet auf Freigabe";
  }
  return jobStatusDisplay(job).label;
}

function activeRank(item: RunItem): number {
  return item.attention ? 0 : item.job.status === "queued" ? 2 : 1;
}

function lastChange(job: SidebarJob): number {
  return Date.parse(job.finishedAt ?? job.startedAt ?? job.createdAt);
}
