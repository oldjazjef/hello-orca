import { type Job, type JobStatus, isActiveJobStatus } from "@orca/protocol";

export const JOB_STATUS_LABELS: Record<JobStatus, string> = {
  queued: "In der Warteschlange",
  assigned: "Zugewiesen",
  running: "Läuft",
  waiting_for_input: "Wartet auf Antwort",
  succeeded: "Erfolgreich",
  failed: "Fehlgeschlagen",
  cancelled: "Abgebrochen",
};

/** Kurzform für die Chip-Anzeige im Chat, z. B. `#142 · Läuft`. */
export function jobChipText(job: Pick<Job, "number" | "status">): string {
  return `#${String(job.number)} · ${JOB_STATUS_LABELS[job.status]}`;
}

export function canCancelJob(job: Pick<Job, "status">): boolean {
  return isActiveJobStatus(job.status);
}
