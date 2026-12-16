import { type Job, isActiveJobStatus } from "@orca/protocol";
import { jobDuration, jobProgressText } from "../../chat/job-labels";

/** Wie dringend ein offener Job ist: wartet er auf einen Menschen, läuft er oder wartet er auf einen Runner. */
export type ActiveJobState = "attention" | "running" | "queued";

/** Ein offener Job, wie ihn die Seitenleiste «Aktiv» zeigt. */
export interface ActiveJobItem {
  readonly job: Job;
  readonly projectName: string;
  readonly state: ActiveJobState;
  /** Kurzer Hinweis für Jobs, die auf dich warten («Wartet auf dich», «Anmeldung nötig»); sonst `undefined`. */
  readonly badge: string | undefined;
  /** Woran der Agent gerade arbeitet bzw. worauf der Job wartet. */
  readonly detail: string;
  /** Laufzeit seit dem Start, vor dem Start Wartezeit seit dem Anlegen. */
  readonly duration: string;
}

/** Gilt der Job in der Seitenleiste als offen: aktiver Status und nicht vom Koordinator geschlossen. */
export function isOpenJob(job: Pick<Job, "status" | "closedAt">): boolean {
  return isActiveJobStatus(job.status) && job.closedAt === null;
}

/**
 * Übernimmt ein `jobUpdated`-Ereignis in die Liste: Offene Jobs werden ersetzt oder angehängt, abgeschlossene entfernt.
 * Ein erneuter Versuch hat eine eigene ID; der alte Versuch fällt mit seinem Endstatus aus der Liste.
 */
export function applyJobUpdate(list: readonly Job[], job: Job): readonly Job[] {
  const rest = list.filter((entry) => entry.id !== job.id);
  if (!isOpenJob(job)) {
    return rest.length === list.length ? list : rest;
  }
  return [...rest, job];
}

export function activeJobState(job: Pick<Job, "status" | "waitingForLogin">): ActiveJobState {
  if (job.status === "waiting_for_input" || job.waitingForLogin !== null) {
    return "attention";
  }
  return job.status === "queued" ? "queued" : "running";
}

const STATE_ORDER: Record<ActiveJobState, number> = { attention: 0, running: 1, queued: 2 };

/**
 * Die Einträge der Seitenleiste: Was auf dich wartet zuerst, dann laufende, dann wartende Jobs; innerhalb gleich
 * dringender Jobs die ältesten zuerst. Jobs unbekannter Projekte (z. B. gerade gelöscht) fallen weg.
 */
export function activeJobItems(jobs: readonly Job[], projectNames: ReadonlyMap<string, string>, now: number): readonly ActiveJobItem[] {
  const items: ActiveJobItem[] = [];
  for (const job of jobs) {
    const projectName = projectNames.get(job.projectId);
    if (projectName === undefined || !isOpenJob(job)) {
      continue;
    }
    const state = activeJobState(job);
    items.push({
      job,
      projectName,
      state,
      badge: attentionBadge(job),
      detail: activeJobDetail(job, now),
      duration: jobDuration({ startedAt: job.startedAt ?? job.createdAt, finishedAt: null }, now) ?? "",
    });
  }
  return items.sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || a.job.createdAt.localeCompare(b.job.createdAt));
}

function attentionBadge(job: Pick<Job, "status" | "waitingForLogin">): string | undefined {
  if (job.waitingForLogin !== null) {
    return "Anmeldung nötig";
  }
  return job.status === "waiting_for_input" ? "Wartet auf dich" : undefined;
}

function activeJobDetail(job: Job, now: number): string {
  if (job.waitingForLogin !== null) {
    return `${job.waitingForLogin.hostName} ist abgemeldet`;
  }
  if (job.status === "waiting_for_input") {
    return "Antwort im Thread nötig";
  }
  return jobProgressText(job, now) ?? "";
}

/** Anzahl der Jobs, die auf dich warten (für das Abzeichen bei eingeklapptem Bereich). */
export function attentionCount(items: readonly ActiveJobItem[]): number {
  return items.filter((item) => item.state === "attention").length;
}
