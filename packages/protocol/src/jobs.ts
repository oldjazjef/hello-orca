import { z } from "zod";
import { JobStatus, type JobLimits } from "./host.js";
import { IsoTimestamp } from "./workspaces.js";

// Jobs (FR-JOB-01..04, 07, 08, 11). Das Drahtprotokoll zum Host steht in `host.ts`.

export { JobStatus };

/** Status, in denen ein Job noch nicht abgeschlossen ist. */
export const ACTIVE_JOB_STATUSES: readonly JobStatus[] = ["queued", "assigned", "running", "waiting_for_input"];

export function isActiveJobStatus(status: JobStatus): boolean {
  return ACTIVE_JOB_STATUSES.includes(status);
}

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
  /** Fehlermeldung bei `failed`. */
  error: z.string().nullable(),
  threadRootMessageId: z.uuid(),
  branch: z.string(),
  createdAt: IsoTimestamp,
  startedAt: IsoTimestamp.nullable(),
  finishedAt: IsoTimestamp.nullable(),
});
export type Job = z.infer<typeof Job>;

export const JobListResponse = z.object({ jobs: z.array(Job) });
export type JobListResponse = z.infer<typeof JobListResponse>;

/** Branch-Name eines Jobs in allen betroffenen Repositories (FR-JOB-05): `orca/job-<nummer>`. */
export function jobBranchName(jobNumber: number): string {
  return `orca/job-${String(jobNumber)}`;
}

/** Trailer, den jeder Commit eines Jobs trägt (FR-AUD-02), z. B. `Orca-Job: #142`. */
export function jobCommitTrailer(jobNumber: number): string {
  return `Orca-Job: #${String(jobNumber)}`;
}

/** Vorgaben für Zeit- und Rundenlimit (FR-JOB-09); pro Projekt konfigurierbar, sobald es die Einstellungen gibt. */
export const DEFAULT_JOB_LIMITS: JobLimits = { timeoutMs: 60 * 60 * 1000, maxTurns: 100 };

/** Vorgabe für `GET .../jobs`: die neuesten Jobs zuerst. */
export const JOB_LIST_LIMIT = 100;
