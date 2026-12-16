import { z } from "zod";
import { HostStatus, RunnerPolicy } from "./host-api.js";
import { RunnerState, JobStatus } from "./host.js";
import { IsoTimestamp } from "./workspaces.js";

// Server status for instance admins (`GET /api/admin/status`): information, counters, hosts with runners and jobs.

const Count = z.number().int().nonnegative();

/** Number of runners per state; every state is always present (0 if there are none). */
export const RunnerStateCounts = z.object({
  starting: Count,
  running: Count,
  stopped: Count,
  failed: Count,
});
export type RunnerStateCounts = z.infer<typeof RunnerStateCounts>;

/** Number of jobs per status; every status is always present (0 if there are none). */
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
  /** Duration of a simple query in milliseconds; `null` if the database does not respond. */
  latencyMs: z.number().nonnegative().nullable(),
  /** Size of the database in bytes; `null` if it cannot be determined. */
  sizeBytes: Count.nullable(),
});
export type ServerDatabaseStatus = z.infer<typeof ServerDatabaseStatus>;

export const ServerInfo = z.object({
  /** Value of `ORCA_VERSION`, otherwise `dev`. */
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
  /** Jobs that finished in the last 24 hours. */
  jobsLast24h: z.object({ finished: Count, failed: Count }),
});
export type ServerCounts = z.infer<typeof ServerCounts>;

/** The job a runner is currently working on. */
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
  /** Runners in the states `starting` and `running`. */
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
  /** Duration from start to end in milliseconds; `null` as long as the job has not started and finished. */
  durationMs: z.number().int().nonnegative().nullable(),
});
export type AdminJob = z.infer<typeof AdminJob>;

/** Response of `GET /api/admin/status`. */
export const ServerStatus = z.object({
  info: ServerInfo,
  counts: ServerCounts,
  hosts: z.array(AdminHost),
  /** Jobs in the statuses `queued`, `assigned`, `running` and `waiting_for_input`, oldest first. */
  activeJobs: z.array(AdminJob),
  /** The most recently finished jobs (at most 20), newest first. */
  recentJobs: z.array(AdminJob),
});
export type ServerStatus = z.infer<typeof ServerStatus>;

/** Number of the most recently finished jobs in `ServerStatus.recentJobs`. */
export const ADMIN_RECENT_JOBS_LIMIT = 20;
