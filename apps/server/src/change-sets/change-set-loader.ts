import type { ChangeSet, HostStatus, PlanStatus, RunnerState } from "@orca/protocol";
import { and, asc, desc, eq, isNotNull } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { toIso } from "../common/time.js";
import type { Database, Transaction } from "../db/database.module.js";
import { type ChangeSetRow, changeSets, hosts, type JobRepositoryRow, type JobRow, jobRepositories, jobs, planTasks, plans, projects, runners, users, type Project } from "../db/schema.js";
import { mayApproveChangeSet, mayManageJob } from "../jobs/job-permissions.js";
import type { WorkspaceMembership } from "../workspaces/workspace-access.guard.js";
import { autoMergeNote, type ReviewPlan, type ReviewRun } from "./change-set-review.js";
import { type BranchVerify, changeSetMembers, mergeableByOrca } from "./change-set-rules.js";

/** A job's runner with host and owner; `undefined` if the job has no (longer a) runner. */
export interface RunnerContext {
  readonly runnerId: string;
  readonly hostId: string;
  readonly state: RunnerState;
  readonly hostStatus: HostStatus;
  readonly hostRevoked: boolean;
  readonly ownerId: string;
  readonly ownerName: string | null;
}

/** Everything that change set actions need to know about a job. */
export interface ChangeSetContext {
  readonly workspaceId: string;
  readonly project: Project;
  readonly job: JobRow;
  readonly changeSet: ChangeSetRow | undefined;
  /** All repositories of the job, sorted by alias (including those without changes). */
  readonly repositories: JobRepositoryRow[];
  readonly runner: RunnerContext | undefined;
  readonly approverName: string | null;
  /** The plan the job belongs to as a subtask; `undefined` outside of plans. */
  readonly plan: ReviewPlan | undefined;
  /** The coordinator's latest approval run for this change set, if there was one. */
  readonly review: ReviewRun | undefined;
  /** Latest result of the verify loop on the job's branch (any job of the branch); `null` if nothing was checked. */
  readonly verify: BranchVerify | null;
}

/** Loads the job with change set, repositories, runner and names; `undefined` if the job does not exist. */
export async function loadChangeSetContext(db: Database | Transaction, jobId: string): Promise<ChangeSetContext | undefined> {
  const [row] = await db
    .select({ job: jobs, project: projects, changeSet: changeSets })
    .from(jobs)
    .innerJoin(projects, eq(projects.id, jobs.projectId))
    .leftJoin(changeSets, eq(changeSets.jobId, jobs.id))
    .where(eq(jobs.id, jobId))
    .limit(1);
  if (row === undefined) {
    return undefined;
  }
  const repositories = await db.select().from(jobRepositories).where(eq(jobRepositories.jobId, jobId)).orderBy(asc(jobRepositories.alias));
  const runner = row.job.runnerId === null ? undefined : await runnerForChangeSet(db, row.job.projectId, row.job.runnerId);
  const approverName = row.changeSet?.approvedBy ? await nameOf(db, row.changeSet.approvedBy) : null;
  const plan = await planOfJob(db, jobId);
  const [review] = await db
    .select({ number: jobs.number, status: jobs.status })
    .from(jobs)
    .where(eq(jobs.reviewsJobId, jobId))
    .orderBy(desc(jobs.createdAt))
    .limit(1);
  const [checked] = await db
    .select({ ok: jobs.verifyOk, command: jobs.verifyCommand })
    .from(jobs)
    .where(and(eq(jobs.projectId, row.job.projectId), eq(jobs.branch, row.job.branch), isNotNull(jobs.verifyOk)))
    .orderBy(desc(jobs.finishedAt))
    .limit(1);
  return {
    workspaceId: row.project.workspaceId,
    project: row.project,
    job: row.job,
    changeSet: row.changeSet ?? undefined,
    repositories,
    runner,
    approverName,
    plan,
    review,
    verify: checked?.ok === null || checked === undefined ? null : { ok: checked.ok, command: checked.command },
  };
}

/** The change set in the API's form, from the requesting user's point of view; `null` if the job has none. */
export function changeSetViewOf(context: ChangeSetContext, membership: WorkspaceMembership): ChangeSet | null {
  const changeSet = context.changeSet;
  if (changeSet === undefined) {
    return null;
  }
  return {
    id: changeSet.id,
    jobId: changeSet.jobId,
    status: changeSet.status,
    mergeMethod: context.project.mergeMethod,
    approvedById: changeSet.approvedBy,
    approvedByName: context.approverName,
    approvedAt: changeSet.approvedAt === null ? null : toIso(changeSet.approvedAt),
    mergedAt: changeSet.mergedAt === null ? null : toIso(changeSet.mergedAt),
    error: changeSet.error,
    mergeableByOrca: mergeableByOrca(changeSetMembers(context.repositories)),
    canApprove: mayApproveChangeSet(membership, context.project.membersMayMerge, context.job.createdByUserId),
    canResolveConflicts: mayManageJob(membership, context.job.createdByUserId, context.runner?.ownerId ?? null),
    autoMergeNote: autoMergeNote({
      autoMerge: context.project.autoMerge,
      status: changeSet.status,
      members: changeSetMembers(context.repositories),
      plan: context.plan,
      notice: changeSet.autoMergeNotice,
      review: context.review,
      verify: context.verify,
    }),
  };
}

/** The runner is ready to accept merge and query commands: running, and the host is connected (not offline or removed). */
export function runnerReady(runner: RunnerContext | undefined): runner is RunnerContext {
  return runner?.state === "running" && runner.hostStatus !== "offline" && !runner.hostRevoked;
}

/** The message if the runner is not reachable for merge or query (FR-MERGE-03). */
export function runnerOfflineText(runner: RunnerContext | undefined): string {
  return `The runner of ${runner?.ownerName ?? "the runner owner"} is offline.`;
}

/**
 * The runner for queries and merges of a job's change set: the job's own one. If it no longer runs (every restart of the host or
 * of Docker replaces it), a ready runner of the same owner in the same project takes over: same credentials, same repositories.
 * Otherwise a change set from before the restart could never be approved. Without a replacement, the job's own runner stays.
 */
async function runnerForChangeSet(db: Database | Transaction, projectId: string, runnerId: string): Promise<RunnerContext | undefined> {
  const own = await runnerContextOf(db, runnerId);
  if (own === undefined) {
    return undefined;
  }
  const { ownerId } = own;
  if (runnerReady(own)) {
    return own;
  }
  const replacements = await db
    .select({ id: runners.id })
    .from(runners)
    .where(and(eq(runners.projectId, projectId), eq(runners.ownerUserId, ownerId), eq(runners.state, "running")))
    .orderBy(desc(runners.createdAt));
  for (const { id } of replacements) {
    const candidate = await runnerContextOf(db, id);
    if (runnerReady(candidate)) {
      return candidate;
    }
  }
  return own;
}

async function runnerContextOf(db: Database | Transaction, runnerId: string): Promise<RunnerContext | undefined> {
  const [row] = await db
    .select({ runner: runners, host: hosts, owner: users })
    .from(runners)
    .innerJoin(hosts, eq(hosts.id, runners.hostId))
    .innerJoin(users, eq(users.id, runners.ownerUserId))
    .where(eq(runners.id, runnerId))
    .limit(1);
  if (row === undefined) {
    return undefined;
  }
  return {
    runnerId: row.runner.id,
    hostId: row.host.id,
    state: row.runner.state,
    hostStatus: row.host.status,
    hostRevoked: row.host.revokedAt !== null,
    ownerId: row.owner.id,
    ownerName: row.owner.displayName,
  };
}

async function nameOf(db: Database | Transaction, userId: string): Promise<string | null> {
  const [row] = await db.select({ displayName: users.displayName }).from(users).where(eq(users.id, userId)).limit(1);
  return row?.displayName ?? null;
}

/** State of the plan the job belongs to as a subtask; `null` if the job belongs to no plan. */
export async function planStatusOfJob(db: Database | Transaction, jobId: string): Promise<PlanStatus | null> {
  const [row] = await db
    .select({ status: plans.status })
    .from(planTasks)
    .innerJoin(plans, eq(plans.id, planTasks.planId))
    .where(eq(planTasks.jobId, jobId))
    .limit(1);
  return row?.status ?? null;
}

/**
 * The plan the job belongs to as a subtask, with all subtasks and the state of their jobs; `undefined` if the
 * job belongs to no plan.
 */
export async function planOfJob(db: Database | Transaction, jobId: string): Promise<ReviewPlan | undefined> {
  const coordinators = alias(jobs, "plan_coordinators");
  const [link] = await db
    .select({ planId: plans.id, status: plans.status, coordinatorNumber: coordinators.number })
    .from(planTasks)
    .innerJoin(plans, eq(plans.id, planTasks.planId))
    .innerJoin(coordinators, eq(coordinators.id, plans.coordinatorJobId))
    .where(eq(planTasks.jobId, jobId))
    .limit(1);
  if (link === undefined) {
    return undefined;
  }
  const tasks = await db
    .select({ key: planTasks.key, number: jobs.number, status: jobs.status })
    .from(planTasks)
    .leftJoin(jobs, eq(jobs.id, planTasks.jobId))
    .where(eq(planTasks.planId, link.planId))
    .orderBy(asc(planTasks.position));
  return { coordinatorNumber: link.coordinatorNumber, status: link.status, tasks };
}
