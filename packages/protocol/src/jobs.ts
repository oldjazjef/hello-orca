import { z } from "zod";
import { AgentEffort } from "./models.js";
import { ChangeSet, ChangeSetStatus, PendingDecision, PullRequestState } from "./change-sets.js";
import { JobUsage } from "./harness.js";
import { JobOutputChunk, JobStatus, type JobLimits } from "./host.js";
import { LoginProvider } from "./logins.js";
import { PlanStatus } from "./plans.js";
import { IsoTimestamp } from "./workspaces.js";

// Jobs (FR-JOB-01..04, 07, 08, 11). The wire protocol to the host is in `host.ts`.

export { JobStatus };

/** Statuses in which a job is not yet finished. */
export const ACTIVE_JOB_STATUSES: readonly JobStatus[] = ["queued", "assigned", "running", "waiting_for_input"];

export function isActiveJobStatus(status: JobStatus): boolean {
  return ACTIVE_JOB_STATUSES.includes(status);
}

/** The agent's latest message in a job's thread (interim state or answer), for the job card in the main chat. */
export const JobReply = z.object({
  messageId: z.uuid(),
  body: z.string(),
  createdAt: IsoTimestamp,
});
export type JobReply = z.infer<typeof JobReply>;

/** Result of the verify loop of a job. */
export const JobVerify = z.object({
  ok: z.boolean(),
  repairRounds: z.number().int().min(0),
  command: z.string().nullable(),
});
export type JobVerify = z.infer<typeof JobVerify>;

export const Job = z.object({
  id: z.uuid(),
  projectId: z.uuid(),
  /** Sequential number per project (`#142`). */
  number: z.number().int(),
  agentId: z.uuid().nullable(),
  agentHandle: z.string(),
  agentName: z.string(),
  teamId: z.uuid().nullable(),
  teamName: z.string(),
  /** Model the job runs with (at the time of creation); `null` = CLI default. */
  model: z.string().nullable(),
  /** Reasoning effort the job runs with; `null` = CLI default. */
  effort: AgentEffort.nullable().default(null),
  instruction: z.string(),
  repositoryAliases: z.array(z.string()),
  createdById: z.uuid().nullable(),
  createdByName: z.string().nullable(),
  priority: z.number().int(),
  status: JobStatus,
  runnerId: z.uuid().nullable(),
  /** Where the job runs (FR-JOB-11): host and owner of the runner. */
  hostName: z.string().nullable(),
  runnerOwnerName: z.string().nullable(),
  /** Reason why a job stays in the queue (FR-JOB-04). */
  queueReason: z.string().nullable(),
  /**
   * The job is waiting because the CLI is signed out on this host: whoever owns the host signs in again under Hosts,
   * after which the job continues. `null` if the job is not waiting for a sign-in.
   */
  waitingForLogin: z.object({ hostId: z.uuid(), hostName: z.string(), provider: LoginProvider }).nullable(),
  /** Waiting for usage capacity until …; `null` if the job is not waiting because of a usage limit. */
  usageLimitUntil: IsoTimestamp.nullable(),
  /** Error message on `failed`. */
  error: z.string().nullable(),
  threadRootMessageId: z.uuid(),
  /**
   * The work this job belongs to: a job started from another job (coordinator task, plan step, follow-up task,
   * approval check, conflict or failure analysis, continuation) has its root message in the thread of that work and
   * runs there as a sub-task. `null` if the job is the work itself (its root message is in a chat's main channel).
   */
  workJobId: z.uuid().nullable(),
  /** Thread in which the job's messages appear: its own thread, or the thread of its work for a sub-task. */
  workThreadId: z.uuid(),
  branch: z.string(),
  /** Attempt (from 1): a new attempt keeps the job's number, only `attempt` counts up. */
  attempt: z.number().int().min(1),
  /** On a new attempt (FR-JOB-10), the previous attempt. */
  retryOfJobId: z.uuid().nullable(),
  /** The job that posted this task via `request_job` (FR-MCP-04); `null` for tasks from humans. */
  requestedByJobId: z.uuid().nullable(),
  /** Coordinator run (FR-KOOR-02): it delivers a plan instead of code; cannot be reassigned. */
  coordinator: z.boolean(),
  /**
   * Verify loop of the job (tests, lint, build before the PR): green or red, after how many repair rounds and with which
   * command. `null` if nothing was checked (plugin off, no changes, nothing detected, older host).
   */
  verify: JobVerify.nullable(),
  /**
   * Loop protection: the job waits because its automatic chain has reached a limit ("Limits" plugin). `queueReason`
   * names the limit; a human continues or stops the chain (`POST …/jobs/:id/chain`).
   */
  chainHeld: z.boolean(),
  /** What the job is currently working on ("Reading README.md"), from the live output; `null` before the first output. */
  activity: z.string().nullable(),
  /** Costs and tokens of the job ("Costs and tokens" plugin); `null` as long as the CLI has not reported anything. */
  usage: JobUsage.nullable(),
  /** Latest agent message in the thread (without plan messages); `null` as long as the agent has written nothing. */
  latestReply: JobReply.nullable(),
  /**
   * State of the job's change set (PR), e.g. `conflict`: a successful run is only done once its changes
   * are merged. `null` if the job has no change set.
   */
  changeSetStatus: ChangeSetStatus.nullable(),
  /**
   * A decision only a human can make about the job's change set (shown as "waiting on you"): `approval` = ready to merge
   * but nobody may or will merge it automatically (auto-merge off, or auto-merge blocked); `conflict` = merge conflict that
   * no conflict job is handling. `null` while hello-orca or the coordinator is still on it, or nothing is open.
   */
  pendingDecision: PendingDecision.nullable(),
  /** Direct predecessors (FR-JOB-12): the job only starts once these jobs have succeeded. For the flow graph. */
  dependsOnJobIds: z.array(z.uuid()),
  /** The plan this coordinator run proposed (at most one), for the work's card in the main channel; `null` without a plan. */
  plan: z.object({ id: z.uuid(), status: PlanStatus }).nullable(),
  /** Coordinator run whose plan created this job; `null` outside of plans. For the flow graph. */
  plannedByJobId: z.uuid().nullable(),
  /** The schedule that started this job (recurring job); `null` for all other jobs. */
  schedule: z.object({ id: z.uuid(), title: z.string() }).nullable(),
  /**
   * Approval by the coordinator: the job whose change set this coordinator run assesses. In the main chat
   * its answer then shows "Approve and merge" for this change set. `null` for all other jobs.
   */
  reviewsJobId: z.uuid().nullable(),
  /**
   * Closed (by the coordinator via `close_job` or with its plan): the work is done, replaced or no longer
   * needed. A closed job no longer counts as open, even if it failed or has a conflict.
   */
  closedAt: IsoTimestamp.nullable(),
  /** Reason when closing, for humans. */
  closeReason: z.string().nullable(),
  /**
   * Flow archived (display only): the flow view in the "Jobs" tab hides a flow if all its jobs are archived.
   * This changes nothing about the job itself; it runs, waits or stays open as before.
   */
  flowArchivedAt: IsoTimestamp.nullable(),
  createdAt: IsoTimestamp,
  startedAt: IsoTimestamp.nullable(),
  finishedAt: IsoTimestamp.nullable(),
});
export type Job = z.infer<typeof Job>;

export const JobListResponse = z.object({ jobs: z.array(Job) });
export type JobListResponse = z.infer<typeof JobListResponse>;

/** Maximum number of jobs one archive action affects (one flow). */
export const MAX_ARCHIVE_FLOW_JOBS = 500;

/**
 * Archive or restore a flow (display only): sets `flowArchivedAt` of the named jobs of the project.
 * The web UI sends all jobs of the flow.
 */
export const ArchiveJobFlowRequest = z.object({
  jobIds: z.array(z.uuid()).min(1).max(MAX_ARCHIVE_FLOW_JOBS),
  archived: z.boolean(),
});
export type ArchiveJobFlowRequest = z.infer<typeof ArchiveJobFlowRequest>;

/** How long finished jobs stay in the "Runs" sidebar (under "Resolved"). */
export const SIDEBAR_JOBS_RECENT_DAYS = 7;

/** A job's pull request, as the sidebar links it. */
export const SidebarPullRequest = z.object({
  number: z.number().int().min(1),
  url: z.url().max(500),
  state: PullRequestState.nullable(),
});
export type SidebarPullRequest = z.infer<typeof SidebarPullRequest>;

/** A job for the "Runs" sidebar (`GET /api/workspaces/:id/sidebar-jobs`): with its pull requests. */
export const SidebarJob = Job.extend({ pullRequests: z.array(SidebarPullRequest) });
export type SidebarJob = z.infer<typeof SidebarJob>;

export const SidebarJobListResponse = z.object({ jobs: z.array(SidebarJob) });
export type SidebarJobListResponse = z.infer<typeof SidebarJobListResponse>;

/** A repository of a job's change set (FR-MERGE-01/02): branch, commits, PR or comparison link, or error. */
export const JobRepository = z.object({
  alias: z.string(),
  branch: z.string(),
  pushed: z.boolean(),
  /** 0 means: no changes, so no PR (FR-MERGE-01). */
  commitCount: z.number().int().min(0),
  pullRequestUrl: z.url().max(500).nullable(),
  compareUrl: z.url().max(500).nullable(),
  error: z.string().nullable(),
  /** Number of the pull request, read from the URL; `null` without a PR. */
  prNumber: z.number().int().min(1).nullable(),
  /** State of the PR (FR-CHAT-06); `null` without a PR. */
  prState: PullRequestState.nullable(),
  /** GitHub mergeability of the PR; `null` as long as unknown. */
  mergeable: z.boolean().nullable(),
  mergeCommitSha: z.string().nullable(),
  /** Error on merging this repository. */
  mergeError: z.string().nullable(),
  /** Position in the merge order (FR-MERGE-04); `null` before the change set was approved. */
  mergeOrder: z.number().int().min(0).nullable(),
});
export type JobRepository = z.infer<typeof JobRepository>;

/** Detail view of a job (`GET .../jobs/:jobId`): change set and length of the result summary. */
export const JobDetail = Job.extend({
  repositories: z.array(JobRepository),
  /** Change set of the job (FR-MERGE-02); `null` if no repository has a PR. */
  changeSet: ChangeSet.nullable(),
  /** Length of the final message in characters; `null` as long as the job has no result. */
  summaryLength: z.number().int().min(0).nullable(),
});
export type JobDetail = z.infer<typeof JobDetail>;

/** A stored output block of a job (FR-JOB-06); `seq` is the sequence number of the `jobOutput`. */
export const JobOutputEntry = z.object({
  seq: z.number().int().min(1),
  chunks: z.array(JobOutputChunk),
  createdAt: IsoTimestamp,
});
export type JobOutputEntry = z.infer<typeof JobOutputEntry>;

/** Query of `GET .../jobs/:jobId/output`: blocks with `seq > afterSeq`, ascending. */
export const JobOutputQuery = z.object({
  afterSeq: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});
export type JobOutputQuery = z.output<typeof JobOutputQuery>;
export type JobOutputQueryInput = z.input<typeof JobOutputQuery>;

/** One page of the output; `nextAfterSeq` is the cursor for the next page, `null` at the end. */
export const JobOutputPage = z.object({
  entries: z.array(JobOutputEntry),
  nextAfterSeq: z.number().int().min(1).nullable(),
});
export type JobOutputPage = z.infer<typeof JobOutputPage>;

/** Branch name of a job in all affected repositories (FR-JOB-05): `orca/job-<number>`. */
export function jobBranchName(jobNumber: number): string {
  return `orca/job-${String(jobNumber)}`;
}

/**
 * Shared branch of all tasks of a plan (number of the coordinator job): one pull request per plan. Every job
 * works locally on `orca/job-<n>` and publishes to this branch.
 */
export function planBranchName(coordinatorJobNumber: number): string {
  return `orca/plan-${String(coordinatorJobNumber)}`;
}

/** Trailer every commit of a job carries (FR-AUD-02), e.g. `Orca-Job: #142`. */
export function jobCommitTrailer(jobNumber: number): string {
  return `Orca-Job: #${String(jobNumber)}`;
}

/** Defaults for time and round limit (FR-JOB-09); configurable per project once settings exist. */
export const DEFAULT_JOB_LIMITS: JobLimits = { timeoutMs: 60 * 60 * 1000, maxTurns: 100 };

/** Default for `GET .../jobs`: the newest jobs first. */
export const JOB_LIST_LIMIT = 100;

/** Decision on a chain stopped by the loop protection: continue (the limits apply once more) or stop (cancel waiting jobs). */
export const ChainDecisionRequest = z.object({ action: z.enum(["continue", "stop"]) });
export type ChainDecisionRequest = z.infer<typeof ChainDecisionRequest>;
