import type { ChangeSetStatus, ChecksState, JobStatus, PlanStatus, PullRequestState, ScheduleOverlap, ScheduleTrigger } from "@orca/protocol";
import { and, asc, count, desc, eq, gte, inArray, isNotNull, isNull, ne, or } from "drizzle-orm";
import type { HandleExecutor } from "../common/project-handles.js";
import { changeSets, jobRepositories, jobs, plans, planTasks, projectSchedules, projects } from "../db/schema.js";
import { waitsForSlot } from "../jobs/job-scheduler.js";

// Project state for the coordinator: jobs, plans, pull requests and change sets from hello-orca's data. The coordinator
// should answer questions like "Are all jobs done?" with it instead of guessing in the code. The state is only built on assignment
// to the runner (not on creation) so that it is current even after a wait in the queue.

/** Period from which finished jobs and plans appear in the project state. */
export const PROJECT_STATUS_WINDOW_MS = 48 * 60 * 60 * 1000;
/** The project state shows at most this many jobs or plans individually; the count always covers all jobs. */
export const PROJECT_STATUS_MAX_JOBS = 40;
export const PROJECT_STATUS_MAX_PLANS = 10;
/** Length to which tasks, errors and activities are shortened. */
const MAX_SNIPPET = 140;

/** Change sets that still need something done; the state shows such jobs regardless of age. */
const UNRESOLVED_CHANGE_SETS: readonly ChangeSetStatus[] = ["open", "approved", "merging", "partially_merged", "conflict", "failed"];
const ACTIVE_STATUSES: readonly JobStatus[] = ["queued", "assigned", "running", "waiting_for_input"];

/** A pull request of a job in a repository. */
export interface StatusPullRequest {
  readonly alias: string;
  readonly number: number | null;
  readonly url: string | null;
  readonly state: PullRequestState | null;
  readonly checks: ChecksState | null;
  readonly pushed: boolean;
  readonly commitCount: number;
}

/** A job as the coordinator needs to see it. */
export interface StatusJob {
  readonly number: number;
  readonly agentHandle: string;
  readonly coordinator: boolean;
  readonly status: JobStatus;
  readonly instruction: string;
  readonly queueReason: string | null;
  readonly activity: string | null;
  readonly error: string | null;
  readonly createdAt: Date;
  readonly finishedAt: Date | null;
  /** Number of the new attempt if this job was restarted; then it is done. */
  readonly retriedBy: number | null;
  /** Closed by the coordinator (done, replaced, obsolete) with a reason; `null` if open. */
  readonly closed: { readonly reason: string | null } | null;
  readonly changeSet: { readonly status: ChangeSetStatus; readonly error: string | null } | null;
  readonly pullRequests: readonly StatusPullRequest[];
  /** Verify loop of the job: green/red with repair rounds; `null` if nothing was checked. */
  readonly verify?: { readonly ok: boolean; readonly repairRounds: number } | null;
}

/** A subtask of a plan with the state of its job (`null` as long as the plan is not running). */
export interface StatusPlanTask {
  readonly key: string;
  readonly target: string;
  readonly job: { readonly number: number; readonly status: JobStatus } | null;
}

export interface StatusPlan {
  readonly summary: string;
  readonly status: PlanStatus;
  readonly coordinatorJobNumber: number;
  readonly createdAt: Date;
  /** Closed by the coordinator (`close_plan`) with a reason; `null` if not. */
  readonly closed: { readonly reason: string | null } | null;
  readonly tasks: readonly StatusPlanTask[];
}

/** The project state at a point in time. */
export interface ProjectStatus {
  readonly now: Date;
  /** Number of all jobs of the project per status (without coordinator runs). */
  readonly totals: Readonly<Partial<Record<JobStatus, number>>>;
  readonly jobs: readonly StatusJob[];
  /** Jobs that were omitted beyond the upper limit. */
  readonly omittedJobs: number;
  readonly plans: readonly StatusPlan[];
  readonly schedules: readonly StatusSchedule[];
  /** The coordinator may change schedules with `save_schedule`/`delete_schedule`. */
  readonly coordinatorMayManageSchedules: boolean;
}

/** A schedule (recurring job) of the project. */
export interface StatusSchedule {
  readonly id: string;
  readonly title: string;
  readonly target: string;
  readonly trigger: ScheduleTrigger;
  readonly timezone: string;
  readonly enabled: boolean;
  readonly overlap: ScheduleOverlap;
  readonly nextRunAt: Date | null;
}

/**
 * Loads the project state: active jobs, jobs with an open change set and the jobs of the last 48 hours, plus plans
 * that are open or ended recently. `excludeJobId` is the asking coordinator run itself.
 */
export async function loadProjectStatus(db: HandleExecutor, projectId: string, options: { readonly excludeJobId?: string; readonly now?: Date } = {}): Promise<ProjectStatus> {
  const now = options.now ?? new Date();
  const since = new Date(now.getTime() - PROJECT_STATUS_WINDOW_MS);
  const notSelf = options.excludeJobId === undefined ? undefined : ne(jobs.id, options.excludeJobId);

  const totalRows = await db
    .select({ status: jobs.status, value: count() })
    .from(jobs)
    .where(and(eq(jobs.projectId, projectId), eq(jobs.coordinator, false), notSelf))
    .groupBy(jobs.status);
  const totals: Partial<Record<JobStatus, number>> = {};
  for (const row of totalRows) {
    totals[row.status] = row.value;
  }

  const relevant = or(
    inArray(jobs.status, ACTIVE_STATUSES),
    gte(jobs.createdAt, since),
    and(isNotNull(jobs.finishedAt), gte(jobs.finishedAt, since)),
    and(inArray(changeSets.status, UNRESOLVED_CHANGE_SETS), isNull(jobs.closedAt)),
  );
  const jobRows = await db
    .select({ job: jobs, changeSetStatus: changeSets.status, changeSetError: changeSets.error })
    .from(jobs)
    .leftJoin(changeSets, eq(changeSets.jobId, jobs.id))
    .where(and(eq(jobs.projectId, projectId), notSelf, relevant))
    .orderBy(desc(jobs.number))
    .limit(PROJECT_STATUS_MAX_JOBS + 1);
  const shown = jobRows.slice(0, PROJECT_STATUS_MAX_JOBS);
  const [relevantCount] =
    jobRows.length > PROJECT_STATUS_MAX_JOBS
      ? await db
          .select({ value: count() })
          .from(jobs)
          .leftJoin(changeSets, eq(changeSets.jobId, jobs.id))
          .where(and(eq(jobs.projectId, projectId), notSelf, relevant))
      : [{ value: shown.length }];

  const jobIds = shown.map((row) => row.job.id);
  const repoRows =
    jobIds.length === 0 ? [] : await db.select().from(jobRepositories).where(inArray(jobRepositories.jobId, jobIds)).orderBy(asc(jobRepositories.alias));

  const retries =
    jobIds.length === 0
      ? []
      : await db.select({ retryOf: jobs.retryOfJobId, number: jobs.number }).from(jobs).where(inArray(jobs.retryOfJobId, jobIds)).orderBy(asc(jobs.number));
  const statusJobs: StatusJob[] = shown.map(({ job, changeSetStatus, changeSetError }) => ({
    number: job.number,
    agentHandle: job.agentHandle,
    coordinator: job.coordinator,
    status: waitsForSlot(job) ? "queued" : job.status,
    instruction: job.instruction,
    queueReason: job.queueReason,
    activity: job.activity,
    error: job.error,
    createdAt: job.createdAt,
    finishedAt: job.finishedAt,
    retriedBy: retries.filter((retry) => retry.retryOf === job.id).at(-1)?.number ?? null,
    closed: job.closedAt === null ? null : { reason: job.closeReason },
    verify: job.verifyOk === null ? null : { ok: job.verifyOk, repairRounds: job.verifyRepairRounds ?? 0 },
    changeSet: changeSetStatus === null ? null : { status: changeSetStatus, error: changeSetError },
    pullRequests: repoRows
      .filter((repo) => repo.jobId === job.id)
      .map((repo) => ({
        alias: repo.alias,
        number: repo.prNumber,
        url: repo.pullRequestUrl,
        state: repo.prState,
        checks: repo.checks,
        pushed: repo.pushed,
        commitCount: repo.commitCount,
      })),
  }));

  const planRows = await db
    .select({ plan: plans, coordinatorJobNumber: jobs.number })
    .from(plans)
    .innerJoin(jobs, eq(jobs.id, plans.coordinatorJobId))
    .where(and(eq(plans.projectId, projectId), or(inArray(plans.status, ["proposed", "approved", "executing"]), gte(plans.createdAt, since))))
    .orderBy(desc(plans.createdAt))
    .limit(PROJECT_STATUS_MAX_PLANS);
  const planIds = planRows.map((row) => row.plan.id);
  const taskRows =
    planIds.length === 0
      ? []
      : await db
          .select({ planId: planTasks.planId, key: planTasks.key, target: planTasks.target, jobNumber: jobs.number, jobStatus: jobs.status })
          .from(planTasks)
          .leftJoin(jobs, eq(jobs.id, planTasks.jobId))
          .where(inArray(planTasks.planId, planIds))
          .orderBy(asc(planTasks.position), asc(planTasks.key));
  const statusPlans: StatusPlan[] = planRows.map(({ plan, coordinatorJobNumber }) => ({
    summary: plan.summary,
    status: plan.status,
    coordinatorJobNumber,
    createdAt: plan.createdAt,
    closed: plan.closedAt === null ? null : { reason: plan.closeReason },
    tasks: taskRows
      .filter((task) => task.planId === plan.id)
      .map((task) => ({
        key: task.key,
        target: task.target,
        job: task.jobNumber === null || task.jobStatus === null ? null : { number: task.jobNumber, status: task.jobStatus },
      })),
  }));

  const scheduleRows = await db
    .select({ id: projectSchedules.id, title: projectSchedules.title, target: projectSchedules.target, trigger: projectSchedules.trigger, timezone: projectSchedules.timezone, enabled: projectSchedules.enabled, overlap: projectSchedules.overlap, nextRunAt: projectSchedules.nextRunAt })
    .from(projectSchedules)
    .where(eq(projectSchedules.projectId, projectId))
    .orderBy(asc(projectSchedules.createdAt));
  const [project] = await db.select({ coordinatorSchedules: projects.coordinatorSchedules }).from(projects).where(eq(projects.id, projectId)).limit(1);

  return {
    now,
    totals,
    jobs: statusJobs,
    omittedJobs: Math.max(0, (relevantCount?.value ?? shown.length) - shown.length),
    plans: statusPlans,
    schedules: scheduleRows,
    coordinatorMayManageSchedules: project?.coordinatorSchedules ?? false,
  };
}

const JOB_STATUS_LABEL: Readonly<Record<JobStatus, string>> = {
  queued: "waiting",
  assigned: "assigned to the runner",
  running: "running",
  waiting_for_input: "waiting for an answer",
  succeeded: "succeeded",
  failed: "failed",
  cancelled: "cancelled",
};

const CHANGE_SET_LABEL: Readonly<Record<ChangeSetStatus, string>> = {
  open: "waiting for approval",
  approved: "approved, merge pending",
  merging: "being merged",
  merged: "merged",
  partially_merged: "only partly merged",
  conflict: "merge conflict",
  failed: "merge failed",
  closed: "closed",
};

const PR_STATE_LABEL: Readonly<Record<PullRequestState, string>> = {
  open: "open",
  merged: "merged",
  closed: "closed",
  conflict: "conflict",
  unknown: "state unknown",
};

const CHECKS_LABEL: Readonly<Record<ChecksState, string>> = {
  pending: "checks running",
  passing: "checks green",
  failing: "checks red",
  none: "no checks",
};

const PLAN_STATUS_LABEL: Readonly<Record<PlanStatus, string>> = {
  proposed: "waiting for approval",
  approved: "approved",
  rejected: "rejected",
  executing: "running",
  done: "done",
  failed: "failed",
};

/**
 * The status that the UI shows: a successful job whose change set is stuck in a conflict or could not be merged
 * is not "succeeded" in the sense of done.
 */
export function effectiveJobLabel(job: Pick<StatusJob, "status" | "changeSet" | "retriedBy" | "closed">): string {
  if (job.closed !== null) {
    const reason = job.closed.reason === null ? "" : `: ${snippet(job.closed.reason, MAX_SNIPPET)}`;
    return `closed (was ${JOB_STATUS_LABEL[job.status]})${reason}`;
  }
  if (job.retriedBy !== null && (job.status === "failed" || job.status === "cancelled")) {
    return `${JOB_STATUS_LABEL[job.status]}, retried as #${String(job.retriedBy)}`;
  }
  if (job.status === "succeeded" && job.changeSet !== null) {
    if (job.changeSet.status === "conflict") {
      return "Conflict (code finished, merge conflict)";
    }
    if (job.changeSet.status === "failed" || job.changeSet.status === "partially_merged") {
      return `succeeded, but ${CHANGE_SET_LABEL[job.changeSet.status]}`;
    }
  }
  return JOB_STATUS_LABEL[job.status];
}

/** Whether a job still needs attention (running, waiting, failed or change set open/in conflict). */
function needsAttention(job: StatusJob): boolean {
  if (job.closed !== null) {
    return false;
  }
  if (ACTIVE_STATUSES.includes(job.status) || (job.status === "failed" && job.retriedBy === null)) {
    return true;
  }
  return job.changeSet !== null && UNRESOLVED_CHANGE_SETS.includes(job.changeSet.status);
}

/** Text for the coordinator's prompt. */
export function projectStatusText(status: ProjectStatus): string {
  const lines: string[] = [
    "## Current project state (from hello-orca, not from the code)",
    `State: just now, at the start of this run. Times are relative to it.`,
    "",
    `All jobs of the project (without coordinator runs): ${totalsText(status.totals)}.`,
  ];

  const workJobs = status.jobs.filter((job) => !job.coordinator);
  const active = workJobs.filter((job) => ACTIVE_STATUSES.includes(job.status));
  const openWork = workJobs.filter((job) => job.closed === null);
  const failed = openWork.filter((job) => job.status === "failed" && job.retriedBy === null);
  const conflicts = openWork.filter((job) => job.changeSet?.status === "conflict");
  const awaitingApproval = openWork.filter((job) => job.changeSet?.status === "open");
  lines.push(
    `Of those in the list below: ${String(active.length)} active, ${String(failed.length)} failed without a new attempt, ${String(conflicts.length)} with a merge conflict, ${String(awaitingApproval.length)} change sets waiting for approval.`,
  );

  lines.push("", "### Jobs (active, open change sets and the last 48 hours; newest first)");
  if (status.jobs.length === 0) {
    lines.push("- none");
  }
  for (const job of status.jobs) {
    lines.push(jobLine(job, status.now));
  }
  if (status.omittedJobs > 0) {
    lines.push(`- … and ${String(status.omittedJobs)} older jobs that are missing here for lack of space.`);
  }

  lines.push("", "### Plans (open and the last 48 hours)");
  if (status.plans.length === 0) {
    lines.push("- none");
  }
  for (const plan of status.plans) {
    lines.push(planLine(plan, status.now));
  }

  lines.push("", "### Schedules (recurring jobs hello-orca starts by itself)");
  if (status.schedules.length === 0) {
    lines.push("- none");
  }
  for (const schedule of status.schedules) {
    lines.push(scheduleLine(schedule, status.now));
  }
  lines.push(
    status.coordinatorMayManageSchedules
      ? "You may create, change (with id) and delete schedules with save_schedule and delete_schedule when humans ask for recurring work."
      : "Only humans manage schedules in this project (Settings → Schedules); save_schedule and delete_schedule are not allowed.",
  );

  const open = workJobs.filter(needsAttention);
  lines.push(
    "",
    open.length === 0 && status.plans.every((plan) => plan.status !== "proposed" && plan.status !== "executing" && plan.status !== "approved")
      ? "Data conclusion: no job is running or waiting, nothing has failed or is in conflict, no plan is open."
      : `Data conclusion: still open are ${open.map((job) => `#${String(job.number)}`).join(", ") || "no jobs"}${openPlansText(status.plans)}.`,
  );
  return lines.join("\n");
}

function scheduleLine(schedule: StatusSchedule, now: Date): string {
  const when = schedule.trigger.kind === "cron" ? `cron "${schedule.trigger.expression}" (${schedule.timezone})` : `every ${String(schedule.trigger.minutes)} min`;
  const next = !schedule.enabled ? "off" : schedule.nextRunAt === null ? "next run being planned" : schedule.nextRunAt.getTime() <= now.getTime() ? "due now" : `next run in ${until(schedule.nextRunAt, now)}`;
  return `- "${schedule.title}" (id ${schedule.id}) for @${schedule.target}: ${when}, overlap ${schedule.overlap}, ${next}`;
}

function until(then: Date, now: Date): string {
  const minutes = Math.round((then.getTime() - now.getTime()) / 60_000);
  if (minutes < 60) {
    return `${String(minutes)} min`;
  }
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${String(hours)} h` : `${String(Math.round(hours / 24))} days`;
}

function totalsText(totals: ProjectStatus["totals"]): string {
  const order: readonly JobStatus[] = ["running", "waiting_for_input", "assigned", "queued", "succeeded", "failed", "cancelled"];
  const parts = order.filter((key) => (totals[key] ?? 0) > 0).map((key) => `${String(totals[key] ?? 0)} ${JOB_STATUS_LABEL[key]}`);
  return parts.length === 0 ? "none yet" : parts.join(", ");
}

function openPlansText(list: readonly StatusPlan[]): string {
  const open = list.filter((plan) => plan.status === "proposed" || plan.status === "approved" || plan.status === "executing");
  return open.length === 0 ? "" : `; open plans: ${open.map((plan) => `"${snippet(plan.summary, 60)}" (${PLAN_STATUS_LABEL[plan.status]})`).join(", ")}`;
}

function jobLine(job: StatusJob, now: Date): string {
  const parts: string[] = [`- #${String(job.number)} @${job.agentHandle}${job.coordinator ? " (Coordinator)" : ""}: ${effectiveJobLabel(job)}`];
  if (job.status === "queued" && job.queueReason !== null) {
    parts.push(`(${job.queueReason})`);
  }
  if ((job.status === "running" || job.status === "assigned") && job.activity !== null) {
    parts.push(`– now: ${snippet(job.activity, MAX_SNIPPET)}`);
  }
  parts.push(job.finishedAt === null ? `– created ${ago(job.createdAt, now)}` : `– ended ${ago(job.finishedAt, now)}`);
  parts.push(`– Task: "${snippet(job.instruction, MAX_SNIPPET)}"`);
  if (job.status === "failed" && job.error !== null) {
    parts.push(`– Error: ${snippet(job.error, MAX_SNIPPET)}`);
  }
  if (job.verify !== undefined && job.verify !== null) {
    const rounds = job.verify.repairRounds === 0 ? "" : ` after ${String(job.verify.repairRounds)} repair round${job.verify.repairRounds === 1 ? "" : "s"}`;
    parts.push(`– hello-orca checks: ${job.verify.ok ? "green" : "red"}${rounds}`);
  }
  const prs = job.pullRequests.map(pullRequestText).filter((text) => text !== "");
  if (prs.length > 0) {
    parts.push(`– ${prs.join("; ")}`);
  }
  if (job.changeSet !== null) {
    const error = job.changeSet.error === null ? "" : ` (${snippet(job.changeSet.error, MAX_SNIPPET)})`;
    parts.push(`– Change set: ${CHANGE_SET_LABEL[job.changeSet.status]}${error}`);
  }
  return parts.join(" ");
}

function pullRequestText(pr: StatusPullRequest): string {
  if (pr.url === null) {
    return pr.pushed && pr.commitCount > 0 ? `${pr.alias}: Branch pushed, no PR` : "";
  }
  const name = pr.number === null ? `PR in ${pr.alias}` : `PR ${pr.alias}#${String(pr.number)}`;
  const details = [pr.state === null ? undefined : PR_STATE_LABEL[pr.state], pr.checks === null ? undefined : CHECKS_LABEL[pr.checks]].filter(
    (part): part is string => part !== undefined,
  );
  return `${name}${details.length === 0 ? "" : ` (${details.join(", ")})`} ${pr.url}`;
}

function planLine(plan: StatusPlan, now: Date): string {
  const withJobs = plan.tasks.filter((task) => task.job !== null);
  const done = withJobs.filter((task) => task.job?.status === "succeeded").length;
  const progress = withJobs.length === 0 ? `${String(plan.tasks.length)} subtasks` : `${String(done)} of ${String(plan.tasks.length)} subtasks done`;
  const tasks = plan.tasks
    .map((task) => (task.job === null ? `${task.key} → @${task.target}` : `${task.key} #${String(task.job.number)} ${JOB_STATUS_LABEL[task.job.status]}`))
    .join(", ");
  const status = plan.closed === null ? PLAN_STATUS_LABEL[plan.status] : `closed${plan.closed.reason === null ? "" : ` (${snippet(plan.closed.reason, MAX_SNIPPET)})`}`;
  return `- Plan "${snippet(plan.summary, MAX_SNIPPET)}" (coordinator job #${String(plan.coordinatorJobNumber)}, ${ago(plan.createdAt, now)}): ${status}, ${progress}${tasks === "" ? "" : ` (${tasks})`}`;
}

/** "5 min ago", "3 h ago", "2 days ago". */
export function ago(then: Date, now: Date): string {
  const minutes = Math.max(0, Math.round((now.getTime() - then.getTime()) / 60_000));
  if (minutes < 1) {
    return "just now";
  }
  if (minutes < 60) {
    return `${String(minutes)} min ago`;
  }
  const hours = Math.round(minutes / 60);
  if (hours < 48) {
    return `${String(hours)} h ago`;
  }
  return `${String(Math.round(hours / 24))} days ago`;
}

function snippet(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}
