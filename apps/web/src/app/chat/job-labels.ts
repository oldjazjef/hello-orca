import { splitInstruction } from "./markdown";
import type { PillVariant } from "../ui/pill";
import { type ChangeSetStatus, type ChatMessage, type Job, type JobRepository, type JobStatus, isActiveJobStatus } from "@orca/protocol";

export const JOB_STATUS_LABELS: Record<JobStatus, string> = {
  queued: "In der Warteschlange",
  assigned: "Zugewiesen",
  running: "Läuft",
  waiting_for_input: "Wartet auf Antwort",
  succeeded: "Erfolgreich",
  failed: "Fehlgeschlagen",
  cancelled: "Abgebrochen",
};

/** Was die Statusanzeige eines Jobs zeigt: Text und Farbe. */
export interface JobStatusDisplay {
  readonly label: string;
  readonly variant: PillVariant;
}

/**
 * Statusanzeige eines Jobs für Menschen. Ein erfolgreicher Lauf ist erst erledigt, wenn seine Änderungen ankommen: Hat
 * sein Change Set einen Konflikt oder scheiterte der Merge, zeigt die Anzeige das statt «Erfolgreich».
 */
export function jobStatusDisplay(job: {
  readonly status: JobStatus;
  readonly changeSetStatus: ChangeSetStatus | null;
  /** Fehlt bei Quellen ohne diese Angabe (Plan-Aufgaben); dann gilt ein wartender Job als gewöhnlich wartend. */
  readonly usageLimitUntil?: string | null;
  /** Vom Koordinator geschlossen; fehlt bei Quellen ohne diese Angabe (Plan-Aufgaben). */
  readonly closedAt?: string | null;
}): JobStatusDisplay {
  // Geschlossen heisst erledigt, ersetzt oder überholt: kein Fehler und kein Konflikt mehr, der Aufmerksamkeit braucht.
  if (job.closedAt !== undefined && job.closedAt !== null) {
    return { label: "Geschlossen", variant: "neutral" };
  }
  if (job.status === "queued" && job.usageLimitUntil !== undefined && job.usageLimitUntil !== null) {
    return { label: "Wartet auf Nutzungsvolumen", variant: "warning" };
  }
  if (job.status === "succeeded" && job.changeSetStatus !== null) {
    switch (job.changeSetStatus) {
      case "conflict":
        return { label: "Konflikt", variant: "danger" };
      case "failed":
        return { label: "Merge fehlgeschlagen", variant: "danger" };
      case "closed":
        return { label: "PR geschlossen", variant: "neutral" };
      case "partially_merged":
        return { label: "Teilweise gemergt", variant: "warning" };
      case "approved":
      case "merging":
        return { label: "Wird gemergt", variant: "warning" };
      case "merged":
        return { label: "Gemergt", variant: "success" };
      case "open":
        break;
    }
  }
  return { label: JOB_STATUS_LABELS[job.status], variant: jobStatusVariant(job.status) };
}

/** Nummer des Jobs, ab dem zweiten Versuch mit Versuch: `#142` bzw. `#142 (Versuch 2)`. */
export function jobNumberLabel(job: Pick<Job, "number"> & Partial<Pick<Job, "attempt">>): string {
  const attempt = job.attempt ?? 1;
  return attempt > 1 ? `#${String(job.number)} (Versuch ${String(attempt)})` : `#${String(job.number)}`;
}

/** Kurzform für die Chip-Anzeige im Chat, z. B. `#142 · Läuft`, `#142 · Konflikt` oder `#142 (Versuch 2) · Läuft`. */
export function jobChipText(job: Pick<Job, "number" | "status" | "changeSetStatus"> & Partial<Pick<Job, "attempt" | "usageLimitUntil" | "closedAt">>): string {
  return `${jobNumberLabel(job)} · ${jobStatusDisplay(job).label}`;
}

/**
 * Wann ein Job, der auf Nutzungsvolumen wartet, weiterläuft, in der Ortszeit des Browsers: «Weiter um 15:04», an einem
 * anderen Tag «Weiter am 9.12. um 15:04». `undefined`, wenn der Job nicht auf Nutzungsvolumen wartet.
 */
export function usageLimitText(job: Pick<Job, "usageLimitUntil">, now: number): string | undefined {
  if (job.usageLimitUntil === null) {
    return undefined;
  }
  const date = new Date(job.usageLimitUntil);
  const time = date.toLocaleTimeString("de-CH", { hour: "2-digit", minute: "2-digit" });
  if (date.toDateString() === new Date(now).toDateString()) {
    return `Weiter um ${time}`;
  }
  const day = date.toLocaleDateString("de-CH", { day: "numeric", month: "numeric" });
  return `Weiter am ${day} um ${time}`;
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

/** Farbe der Statusanzeige eines Jobs. */
export function jobStatusVariant(status: JobStatus): PillVariant {
  switch (status) {
    case "queued":
    case "cancelled":
      return "neutral";
    case "assigned":
    case "running":
      return "warning";
    case "waiting_for_input":
      return "purple";
    case "succeeded":
      return "success";
    case "failed":
      return "danger";
  }
}

/** Kurzer Titel eines Jobs: die erste Zeile des Auftrags ohne führende @mentions, höchstens 70 Zeichen. */
export function jobTitle(job: Pick<Job, "instruction">): string {
  const text = job.instruction.trim().replace(/^(\s*@[a-zA-Z0-9-]+)+\s*/, "");
  return splitInstruction(text === "" ? job.instruction : text, 70).title;
}

/** Laufzeit als «4 Min.» oder «1 Std. 5 Min.»; `undefined`, solange der Job nicht gestartet ist. */
export function jobDuration(job: Pick<Job, "startedAt" | "finishedAt">, now: number): string | undefined {
  if (job.startedAt === null) {
    return undefined;
  }
  const end = job.finishedAt === null ? now : Date.parse(job.finishedAt);
  const minutes = Math.max(0, Math.round((end - Date.parse(job.startedAt)) / 60_000));
  if (minutes < 1) {
    return "< 1 Min.";
  }
  if (minutes < 60) {
    return `${String(minutes)} Min.`;
  }
  const rest = minutes % 60;
  return rest === 0 ? `${String(Math.floor(minutes / 60))} Std.` : `${String(Math.floor(minutes / 60))} Std. ${String(rest)} Min.`;
}

/** Zeitpunkt für Listen: heute nur die Uhrzeit, sonst Datum und Uhrzeit. */
export function jobStartedLabel(job: Pick<Job, "startedAt" | "createdAt">, now: number): string {
  const date = new Date(job.startedAt ?? job.createdAt);
  const sameDay = date.toDateString() === new Date(now).toDateString();
  return sameDay
    ? date.toLocaleTimeString("de-CH", { hour: "2-digit", minute: "2-digit" })
    : date.toLocaleString("de-CH", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}

/**
 * Was die Job-Karte im Hauptkanal unter dem Titel zeigt, solange der Job läuft: wo die Arbeit steht und woran der
 * Agent gerade arbeitet. `undefined` für abgeschlossene Jobs.
 */
export function jobProgressText(
  job: Pick<Job, "status" | "queueReason" | "hostName" | "activity" | "agentName" | "usageLimitUntil">,
  now: number = Date.now(),
): string | undefined {
  switch (job.status) {
    case "queued": {
      // Beim Nutzungslimit zählt die Ortszeit der Fortsetzung, nicht der Grund mit UTC-Zeit vom Server.
      const resume = usageLimitText(job, now);
      if (resume !== undefined) {
        return `${resume} · ${job.agentName} wartet auf Nutzungsvolumen`;
      }
      if (job.queueReason === null) {
        return `${job.agentName} hat die Nachricht erhalten und wartet auf einen freien Runner`;
      }
      return job.queueReason.startsWith("Wartet") ? job.queueReason : `Wartet: ${job.queueReason}`;
    }
    case "assigned":
      return job.hostName === null ? `${job.agentName} startet` : `${job.agentName} startet auf ${job.hostName}`;
    case "running":
      return job.activity ?? `${job.agentName} liest sich ein`;
    case "waiting_for_input":
      return "Wartet auf eine Antwort im Thread";
    case "succeeded":
    case "failed":
    case "cancelled":
      return undefined;
  }
}

/**
 * Der Job mit `message` als neuester Antwort, wenn sie eine neuere Agent-Nachricht in seinem Thread ist (ohne
 * Plan-Nachrichten und ohne Fragen, die als eigene Karte im Hauptchat stehen); sonst derselbe Job.
 */
export function withLatestReply(job: Job, message: ChatMessage): Job {
  const isReply = message.kind === "agent" && message.jobId === job.id && message.threadId === job.threadRootMessageId && message.planId === null && message.question === null;
  if (!isReply || (job.latestReply !== null && job.latestReply.createdAt > message.createdAt)) {
    return job;
  }
  return { ...job, latestReply: { messageId: message.id, body: message.body, createdAt: message.createdAt } };
}
