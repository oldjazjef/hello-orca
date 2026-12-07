import { z } from "zod";
import { HostStatus, RunnerPolicy } from "./host-api.js";
import { RunnerState, JobStatus } from "./host.js";
import { IsoTimestamp } from "./workspaces.js";

// Server-Status für Instanz-Admins (`GET /api/admin/status`): Informationen, Zähler, Hosts mit Runnern und Jobs.

const Count = z.number().int().nonnegative();

/** Anzahl Runner je Zustand; jeder Zustand ist immer vorhanden (0, wenn es keinen gibt). */
export const RunnerStateCounts = z.object({
  starting: Count,
  running: Count,
  stopped: Count,
  failed: Count,
});
export type RunnerStateCounts = z.infer<typeof RunnerStateCounts>;

/** Anzahl Jobs je Status; jeder Status ist immer vorhanden (0, wenn es keinen gibt). */
export const JobStatusCounts = z.object({
  queued: Count,
  assigned: Count,
  running: Count,
  waiting_for_input: Count,
  succeeded: Count,
  failed: Count,
  cancelled: Count,
});
export type JobStatusCounts = z.infer<typeof JobStatusCounts>;

export const ServerDatabaseStatus = z.object({
  ok: z.boolean(),
  /** Dauer einer einfachen Abfrage in Millisekunden; `null`, wenn die Datenbank nicht antwortet. */
  latencyMs: z.number().nonnegative().nullable(),
  /** Grösse der Datenbank in Byte; `null`, wenn nicht ermittelbar. */
  sizeBytes: Count.nullable(),
});
export type ServerDatabaseStatus = z.infer<typeof ServerDatabaseStatus>;

export const ServerInfo = z.object({
  /** Wert von `ORCA_VERSION`, sonst `dev`. */
  version: z.string(),
  startedAt: IsoTimestamp,
  uptimeSeconds: Count,
  nodeVersion: z.string(),
  database: ServerDatabaseStatus,
});
export type ServerInfo = z.infer<typeof ServerInfo>;

export const ServerCounts = z.object({
  users: Count,
  workspaces: Count,
  projects: Count,
  hosts: z.object({ online: Count, total: Count }),
  runners: RunnerStateCounts,
  jobs: JobStatusCounts,
  /** Jobs, die in den letzten 24 Stunden beendet wurden. */
  jobsLast24h: z.object({ finished: Count, failed: Count }),
});
export type ServerCounts = z.infer<typeof ServerCounts>;

/** Der Job, den ein Runner gerade bearbeitet. */
export const AdminRunnerJob = z.object({
  id: z.uuid(),
  number: z.number().int(),
  status: JobStatus,
});
export type AdminRunnerJob = z.infer<typeof AdminRunnerJob>;

export const AdminRunner = z.object({
  id: z.uuid(),
  state: RunnerState,
  policy: RunnerPolicy,
  projectId: z.uuid(),
  projectName: z.string(),
  error: z.string().nullable(),
  lastHeartbeatAt: IsoTimestamp.nullable(),
  currentJob: AdminRunnerJob.nullable(),
});
export type AdminRunner = z.infer<typeof AdminRunner>;

export const AdminHost = z.object({
  id: z.uuid(),
  name: z.string(),
  status: HostStatus,
  lastSeenAt: IsoTimestamp.nullable(),
  workspaceId: z.uuid(),
  workspaceName: z.string(),
  ownerName: z.string(),
  version: z.string().nullable(),
  maxRunners: z.number().int(),
  /** Runner in den Zuständen `starting` und `running`. */
  runners: z.array(AdminRunner),
});
export type AdminHost = z.infer<typeof AdminHost>;

export const AdminJob = z.object({
  id: z.uuid(),
  number: z.number().int(),
  status: JobStatus,
  agentHandle: z.string(),
  agentName: z.string(),
  projectId: z.uuid(),
  projectName: z.string(),
  workspaceId: z.uuid(),
  workspaceName: z.string(),
  hostId: z.uuid().nullable(),
  hostName: z.string().nullable(),
  runnerId: z.uuid().nullable(),
  createdAt: IsoTimestamp,
  startedAt: IsoTimestamp.nullable(),
  finishedAt: IsoTimestamp.nullable(),
  /** Dauer von Start bis Ende in Millisekunden; `null`, solange der Job nicht gestartet und beendet ist. */
  durationMs: z.number().int().nonnegative().nullable(),
});
export type AdminJob = z.infer<typeof AdminJob>;

/** Antwort von `GET /api/admin/status`. */
export const ServerStatus = z.object({
  info: ServerInfo,
  counts: ServerCounts,
  hosts: z.array(AdminHost),
  /** Jobs in den Status `queued`, `assigned`, `running` und `waiting_for_input`, älteste zuerst. */
  activeJobs: z.array(AdminJob),
  /** Die zuletzt beendeten Jobs (höchstens 20), neueste zuerst. */
  recentJobs: z.array(AdminJob),
});
export type ServerStatus = z.infer<typeof ServerStatus>;

/** Anzahl der zuletzt beendeten Jobs in `ServerStatus.recentJobs`. */
export const ADMIN_RECENT_JOBS_LIMIT = 20;
