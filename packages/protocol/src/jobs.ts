import { z } from "zod";
import { ChangeSet, ChangeSetStatus, PullRequestState } from "./change-sets.js";
import { JobUsage } from "./harness.js";
import { JobOutputChunk, JobStatus, type JobLimits } from "./host.js";
import { LoginProvider } from "./logins.js";
import { IsoTimestamp } from "./workspaces.js";

// Jobs (FR-JOB-01..04, 07, 08, 11). Das Drahtprotokoll zum Host steht in `host.ts`.

export { JobStatus };

/** Status, in denen ein Job noch nicht abgeschlossen ist. */
export const ACTIVE_JOB_STATUSES: readonly JobStatus[] = ["queued", "assigned", "running", "waiting_for_input"];

export function isActiveJobStatus(status: JobStatus): boolean {
  return ACTIVE_JOB_STATUSES.includes(status);
}

/** Die neueste Nachricht des Agents im Thread eines Jobs (Zwischenstand oder Antwort), für die Job-Karte im Hauptkanal. */
export const JobReply = z.object({
  messageId: z.uuid(),
  body: z.string(),
  createdAt: IsoTimestamp,
});
export type JobReply = z.infer<typeof JobReply>;

export const Job = z.object({
  id: z.uuid(),
  projectId: z.uuid(),
  /** Fortlaufende Nummer pro Projekt (`#142`). */
  number: z.number().int(),
  agentId: z.uuid().nullable(),
  agentHandle: z.string(),
  agentName: z.string(),
  teamId: z.uuid().nullable(),
  teamName: z.string(),
  /** Modell, mit dem der Job läuft (zum Zeitpunkt der Erstellung); `null` = Standard der CLI. */
  model: z.string().nullable(),
  instruction: z.string(),
  repositoryAliases: z.array(z.string()),
  createdById: z.uuid().nullable(),
  createdByName: z.string().nullable(),
  priority: z.number().int(),
  status: JobStatus,
  runnerId: z.uuid().nullable(),
  /** Wo der Job läuft (FR-JOB-11): Host und Besitzer des Runners. */
  hostName: z.string().nullable(),
  runnerOwnerName: z.string().nullable(),
  /** Grund, warum ein Job in der Queue bleibt (FR-JOB-04). */
  queueReason: z.string().nullable(),
  /**
   * Der Job wartet, weil die CLI auf diesem Host abgemeldet ist: Wer den Host besitzt, meldet sich unter Hosts neu an,
   * danach läuft der Job weiter. `null`, wenn der Job nicht auf eine Anmeldung wartet.
   */
  waitingForLogin: z.object({ hostId: z.uuid(), hostName: z.string(), provider: LoginProvider }).nullable(),
  /** Wartet auf Nutzungsvolumen bis …; `null`, wenn der Job nicht wegen eines Nutzungslimits wartet. */
  usageLimitUntil: IsoTimestamp.nullable(),
  /** Fehlermeldung bei `failed`. */
  error: z.string().nullable(),
  threadRootMessageId: z.uuid(),
  branch: z.string(),
  /** Versuch (ab 1): Ein erneuter Versuch behält die Nummer des Jobs, nur `attempt` zählt hoch. */
  attempt: z.number().int().min(1),
  /** Bei einem erneuten Versuch (FR-JOB-10) der vorherige Versuch. */
  retryOfJobId: z.uuid().nullable(),
  /** Der Job, der diesen Auftrag per `request_job` gestellt hat (FR-MCP-04); `null` bei Aufträgen von Menschen. */
  requestedByJobId: z.uuid().nullable(),
  /** Koordinator-Lauf (FR-KOOR-02): er liefert einen Plan statt Code; nicht umverteilbar. */
  coordinator: z.boolean(),
  /** Woran der Job gerade arbeitet («Liest README.md»), aus der Live-Ausgabe; `null` vor der ersten Ausgabe. */
  activity: z.string().nullable(),
  /** Kosten und Tokens des Jobs (Plugin «Kosten und Tokens»); `null`, solange die CLI nichts gemeldet hat. */
  usage: JobUsage.nullable(),
  /** Neueste Agent-Nachricht im Thread (ohne Plan-Nachrichten); `null`, solange der Agent nichts geschrieben hat. */
  latestReply: JobReply.nullable(),
  /**
   * Stand des Change Sets (PR) des Jobs, z. B. `conflict`: Ein erfolgreicher Lauf ist erst fertig, wenn seine Änderungen
   * gemergt sind. `null`, wenn der Job kein Change Set hat.
   */
  changeSetStatus: ChangeSetStatus.nullable(),
  /** Direkte Vorgänger (FR-JOB-12): der Job startet erst, wenn diese Jobs erfolgreich waren. Für den Ablauf-Graphen. */
  dependsOnJobIds: z.array(z.uuid()),
  /** Koordinator-Lauf, dessen Plan diesen Job angelegt hat; `null` ausserhalb von Plänen. Für den Ablauf-Graphen. */
  plannedByJobId: z.uuid().nullable(),
  /**
   * Freigabe durch den Koordinator: der Job, dessen Change Set dieser Koordinator-Lauf beurteilt. Im Hauptchat steht
   * unter seiner Antwort dann «Freigeben und mergen» für dieses Change Set. `null` bei allen anderen Jobs.
   */
  reviewsJobId: z.uuid().nullable(),
  /**
   * Geschlossen (vom Koordinator per `close_job` oder mit seinem Plan): Die Arbeit ist erledigt, ersetzt oder nicht mehr
   * nötig. Ein geschlossener Job gilt nicht mehr als offen, auch wenn er fehlschlug oder einen Konflikt hat.
   */
  closedAt: IsoTimestamp.nullable(),
  /** Begründung beim Schliessen, für Menschen. */
  closeReason: z.string().nullable(),
  /**
   * Ablauf archiviert (nur Darstellung): Die Ablauf-Ansicht im Reiter «Jobs» blendet einen Ablauf aus, wenn alle seine
   * Jobs archiviert sind. Am Job selbst ändert das nichts; er läuft, wartet oder bleibt offen wie zuvor.
   */
  flowArchivedAt: IsoTimestamp.nullable(),
  createdAt: IsoTimestamp,
  startedAt: IsoTimestamp.nullable(),
  finishedAt: IsoTimestamp.nullable(),
});
export type Job = z.infer<typeof Job>;

export const JobListResponse = z.object({ jobs: z.array(Job) });
export type JobListResponse = z.infer<typeof JobListResponse>;

/** Höchstzahl Jobs, die ein Archivieren auf einmal betrifft (ein Ablauf). */
export const MAX_ARCHIVE_FLOW_JOBS = 500;

/**
 * Einen Ablauf archivieren oder zurückholen (nur Darstellung): setzt `flowArchivedAt` der genannten Jobs des Projekts.
 * Die Weboberfläche schickt alle Jobs des Ablaufs.
 */
export const ArchiveJobFlowRequest = z.object({
  jobIds: z.array(z.uuid()).min(1).max(MAX_ARCHIVE_FLOW_JOBS),
  archived: z.boolean(),
});
export type ArchiveJobFlowRequest = z.infer<typeof ArchiveJobFlowRequest>;

/** Wie lange abgeschlossene Jobs in der Seitenleiste «Läufe» (unter «Gelöst») bleiben. */
export const SIDEBAR_JOBS_RECENT_DAYS = 7;

/** Ein Pull Request eines Jobs, wie ihn die Seitenleiste verlinkt. */
export const SidebarPullRequest = z.object({
  number: z.number().int().min(1),
  url: z.url().max(500),
  state: PullRequestState.nullable(),
});
export type SidebarPullRequest = z.infer<typeof SidebarPullRequest>;

/** Ein Job für die Seitenleiste «Läufe» (`GET /api/workspaces/:id/sidebar-jobs`): mit seinen Pull Requests. */
export const SidebarJob = Job.extend({ pullRequests: z.array(SidebarPullRequest) });
export type SidebarJob = z.infer<typeof SidebarJob>;

export const SidebarJobListResponse = z.object({ jobs: z.array(SidebarJob) });
export type SidebarJobListResponse = z.infer<typeof SidebarJobListResponse>;

/** Ein Repository des Change Sets eines Jobs (FR-MERGE-01/02): Branch, Commits, PR bzw. Vergleichslink oder Fehler. */
export const JobRepository = z.object({
  alias: z.string(),
  branch: z.string(),
  pushed: z.boolean(),
  /** 0 bedeutet: keine Änderungen, also kein PR (FR-MERGE-01). */
  commitCount: z.number().int().min(0),
  pullRequestUrl: z.url().max(500).nullable(),
  compareUrl: z.url().max(500).nullable(),
  error: z.string().nullable(),
  /** Nummer des Pull Requests, aus der URL gelesen; `null` ohne PR. */
  prNumber: z.number().int().min(1).nullable(),
  /** Stand des PRs (FR-CHAT-06); `null` ohne PR. */
  prState: PullRequestState.nullable(),
  /** GitHub-Mergeability des PRs; `null`, solange unbekannt. */
  mergeable: z.boolean().nullable(),
  mergeCommitSha: z.string().nullable(),
  /** Fehler beim Merge dieses Repositories. */
  mergeError: z.string().nullable(),
  /** Position in der Merge-Reihenfolge (FR-MERGE-04); `null`, bevor das Change Set freigegeben wurde. */
  mergeOrder: z.number().int().min(0).nullable(),
});
export type JobRepository = z.infer<typeof JobRepository>;

/** Detailansicht eines Jobs (`GET .../jobs/:jobId`): Change Set und Länge der Ergebnis-Zusammenfassung. */
export const JobDetail = Job.extend({
  repositories: z.array(JobRepository),
  /** Change Set des Jobs (FR-MERGE-02); `null`, wenn kein Repository einen PR hat. */
  changeSet: ChangeSet.nullable(),
  /** Länge der Abschlussmeldung in Zeichen; `null`, solange der Job kein Ergebnis hat. */
  summaryLength: z.number().int().min(0).nullable(),
});
export type JobDetail = z.infer<typeof JobDetail>;

/** Ein gespeicherter Output-Block eines Jobs (FR-JOB-06); `seq` ist die Sequenznummer des `jobOutput`. */
export const JobOutputEntry = z.object({
  seq: z.number().int().min(1),
  chunks: z.array(JobOutputChunk),
  createdAt: IsoTimestamp,
});
export type JobOutputEntry = z.infer<typeof JobOutputEntry>;

/** Query von `GET .../jobs/:jobId/output`: Blöcke mit `seq > afterSeq`, aufsteigend. */
export const JobOutputQuery = z.object({
  afterSeq: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});
export type JobOutputQuery = z.output<typeof JobOutputQuery>;
export type JobOutputQueryInput = z.input<typeof JobOutputQuery>;

/** Eine Seite der Ausgabe; `nextAfterSeq` ist der Cursor für die nächste Seite, `null` am Ende. */
export const JobOutputPage = z.object({
  entries: z.array(JobOutputEntry),
  nextAfterSeq: z.number().int().min(1).nullable(),
});
export type JobOutputPage = z.infer<typeof JobOutputPage>;

/** Branch-Name eines Jobs in allen betroffenen Repositories (FR-JOB-05): `orca/job-<nummer>`. */
export function jobBranchName(jobNumber: number): string {
  return `orca/job-${String(jobNumber)}`;
}

/**
 * Gemeinsamer Branch aller Aufträge eines Plans (Nummer des Koordinator-Jobs): ein Pull Request pro Plan. Jeder Job
 * arbeitet lokal auf `orca/job-<n>` und veröffentlicht auf diesen Branch.
 */
export function planBranchName(coordinatorJobNumber: number): string {
  return `orca/plan-${String(coordinatorJobNumber)}`;
}

/** Trailer, den jeder Commit eines Jobs trägt (FR-AUD-02), z. B. `Orca-Job: #142`. */
export function jobCommitTrailer(jobNumber: number): string {
  return `Orca-Job: #${String(jobNumber)}`;
}

/** Vorgaben für Zeit- und Rundenlimit (FR-JOB-09); pro Projekt konfigurierbar, sobald es die Einstellungen gibt. */
export const DEFAULT_JOB_LIMITS: JobLimits = { timeoutMs: 60 * 60 * 1000, maxTurns: 100 };

/** Vorgabe für `GET .../jobs`: die neuesten Jobs zuerst. */
export const JOB_LIST_LIMIT = 100;
