import { type Job, type JobRepository, type JobStatus, isActiveJobStatus } from "@orca/protocol";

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

/** Umverteilen (FR-KOOR-04) ist nur für wartende Jobs möglich; Koordinator-Läufe nicht. */
export function canRetargetJob(job: Pick<Job, "status" | "coordinator">): boolean {
  return job.status === "queued" && !job.coordinator;
}

export function canCancelJob(job: Pick<Job, "status">): boolean {
  return isActiveJobStatus(job.status);
}

/** Erneut starten (FR-JOB-10) ist für fehlgeschlagene und abgebrochene Jobs möglich; ob der Benutzer es darf, prüft der Server. */
export function canRetryJob(job: Pick<Job, "status">): boolean {
  return job.status === "failed" || job.status === "cancelled";
}

/** Eine Zeile des Change Sets (FR-MERGE-02): Hinweis, Link zu PR bzw. Vergleich und Fehler. */
export interface ChangeSetEntry {
  readonly note: string;
  readonly link: { readonly label: string; readonly url: string } | undefined;
  readonly error: string | undefined;
}

export function changeSetEntry(repository: JobRepository): ChangeSetEntry {
  const link =
    repository.pullRequestUrl !== null
      ? { label: "Pull Request öffnen", url: repository.pullRequestUrl }
      : repository.compareUrl !== null
        ? { label: "Vergleich öffnen", url: repository.compareUrl }
        : undefined;
  return { note: changeNote(repository), link, error: repository.error ?? undefined };
}

function changeNote(repository: JobRepository): string {
  if (repository.commitCount === 0) {
    return repository.error === null ? "keine Änderungen" : "";
  }
  const commits = repository.commitCount === 1 ? "1 Commit" : `${String(repository.commitCount)} Commits`;
  return repository.pushed ? commits : `${commits}, nicht gepusht`;
}
