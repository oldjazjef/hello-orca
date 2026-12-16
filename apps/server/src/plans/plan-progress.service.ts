import { Inject, Injectable } from "@nestjs/common";
import { type JobStatus } from "@orca/protocol";
import { and, asc, eq, inArray } from "drizzle-orm";
import { ChatService } from "../chat/chat.service.js";
import { DATABASE, type Database } from "../db/database.module.js";
import { changeSets, jobs, type PlanRow, planTasks, plans, projects } from "../db/schema.js";
import { loadChangeSetContext, runnerReady } from "../change-sets/change-set-loader.js";
import { PUBSUB, type PubSub } from "../realtime/pubsub.js";

/** State of a subtask for assessing the plan. */
export type TaskState = "succeeded" | "failed" | "cancelled" | "blocked" | "pending";

/** A subtask with the status of its job; `jobStatus` is `null` as long as no job exists. */
export interface TaskFact {
  readonly key: string;
  readonly dependsOn: readonly string[];
  readonly jobStatus: JobStatus | null;
  /** The job failed, but the coordinator is currently taking care of it (failure analysis running). */
  readonly recovering?: boolean | undefined;
}

/**
 * The state of all subtasks. A waiting task is `blocked` if a predecessor failed, was cancelled or
 * is itself blocked (it then never starts); otherwise `pending`. A failed job that the coordinator is currently
 * taking care of counts as `pending`: the plan stays open until the failure analysis has decided. The dependencies are acyclic (checked at proposal).
 */
export function planTaskStates(tasks: readonly TaskFact[]): Map<string, TaskState> {
  const byKey = new Map(tasks.map((task) => [task.key, task]));
  const memo = new Map<string, TaskState>();
  const stateOf = (key: string): TaskState => {
    const known = memo.get(key);
    if (known !== undefined) {
      return known;
    }
    const task = byKey.get(key);
    let state: TaskState = "pending";
    if (task !== undefined) {
      switch (task.jobStatus) {
        case "succeeded":
          state = "succeeded";
          break;
        case "failed":
          state = task.recovering === true ? "pending" : "failed";
          break;
        case "cancelled":
          state = "cancelled";
          break;
        case "queued":
          state = task.dependsOn.some((dependency) => {
            const depState = stateOf(dependency);
            return depState === "failed" || depState === "cancelled" || depState === "blocked";
          })
            ? "blocked"
            : "pending";
          break;
        default:
          state = "pending";
      }
    }
    memo.set(key, state);
    return state;
  };
  for (const task of tasks) {
    stateOf(task.key);
  }
  return memo;
}

/** A subtask with target and job for the progress text. */
export interface ProgressTask {
  readonly key: string;
  readonly target: string;
  readonly number: number | null;
  readonly jobStatus: JobStatus | null;
  readonly recovering?: boolean | undefined;
}

const RUNNING_JOB_STATUSES: readonly JobStatus[] = ["assigned", "running", "waiting_for_input"];
const OPEN_JOB_STATUSES: JobStatus[] = ["queued", "assigned", "running", "waiting_for_input"];

/**
 * Short interim state of a running plan: finished subtasks, running ones (job assigned/running/waiting) and
 * waiting ones (job in the queue or still without a job). Pure function so that it is testable without a database.
 */
export function planProgressText(tasks: readonly ProgressTask[], states: ReadonlyMap<string, TaskState>): string {
  const done = tasks.filter((task) => states.get(task.key) === "succeeded").length;
  const running = tasks.filter((task) => task.jobStatus !== null && RUNNING_JOB_STATUSES.includes(task.jobStatus));
  const recovering = tasks.filter((task) => task.recovering === true && task.jobStatus === "failed");
  const waiting = tasks.filter((task) => states.get(task.key) === "pending" && !running.includes(task) && !recovering.includes(task));
  const parts = [`Progress: ${String(done)} of ${String(tasks.length)} subtasks done.`];
  if (running.length > 0) {
    const list = running.map((task) => `${task.key} (@${task.target}${task.number === null ? "" : `, Job #${String(task.number)}`})`);
    parts.push(`Running now: ${list.join(", ")}.`);
  }
  if (recovering.length > 0) {
    const list = recovering.map((task) => `${task.key}${task.number === null ? "" : ` (Job #${String(task.number)})`}`);
    parts.push(`Failed, the coordinator is taking care of it: ${list.join(", ")}.`);
  }
  if (waiting.length > 0) {
    parts.push(`Waiting: ${waiting.map((task) => task.key).join(", ")}.`);
  }
  return parts.join(" ");
}

/**
 * Progress of a plan (FR-KOOR-05): when a job of a plan ends, it is checked whether all subtasks are finished or
 * blocked. Then the plan becomes `done` (all successful) or `failed` and the summary appears in the coordinator's
 * thread; change sets waiting for review are named there.
 *
 * No dependency on the jobs service so that `JobsService` can use this service for completions.
 */
@Injectable()
export class PlanProgressService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(PUBSUB) private readonly pubsub: PubSub,
    private readonly chat: ChatService,
  ) {}

  /** After a job ends (after the commit): if it belongs to a plan, the plan is assessed. */
  async jobFinished(jobId: string): Promise<void> {
    const [link] = await this.db.select({ planId: planTasks.planId }).from(planTasks).where(eq(planTasks.jobId, jobId)).limit(1);
    if (link !== undefined) {
      await this.evaluate(link.planId);
      return;
    }
    // A failure analysis has ended: the plan of the failed job (or its new attempt) is assessed anew.
    const [job] = await this.db.select({ recoversJobId: jobs.recoversJobId }).from(jobs).where(eq(jobs.id, jobId)).limit(1);
    const recovered = job?.recoversJobId ?? null;
    if (recovered === null) {
      return;
    }
    const retries = await this.db.select({ id: jobs.id }).from(jobs).where(eq(jobs.retryOfJobId, recovered));
    const candidates = [recovered, ...retries.map((row) => row.id)];
    const [plan] = await this.db.select({ planId: planTasks.planId }).from(planTasks).where(inArray(planTasks.jobId, candidates)).limit(1);
    if (plan !== undefined) {
      await this.evaluate(plan.planId);
    }
  }

  /** Assesses a running plan; if it is finished, it is set and reported. Calling it repeatedly is harmless. */
  async evaluate(planId: string): Promise<void> {
    const [plan] = await this.db.select().from(plans).where(and(eq(plans.id, planId), eq(plans.status, "executing"))).limit(1);
    if (plan === undefined) {
      return;
    }
    const rows = await this.db
      .select({ key: planTasks.key, dependsOn: planTasks.dependsOn, target: planTasks.target, jobId: planTasks.jobId, status: jobs.status, number: jobs.number })
      .from(planTasks)
      .leftJoin(jobs, eq(jobs.id, planTasks.jobId))
      .where(eq(planTasks.planId, planId))
      .orderBy(asc(planTasks.position));
    const failedJobIds = rows.flatMap((row) => (row.status === "failed" && row.jobId !== null ? [row.jobId] : []));
    const recovering = new Set(
      failedJobIds.length === 0
        ? []
        : (
            await this.db
              .select({ recoversJobId: jobs.recoversJobId })
              .from(jobs)
              .where(and(inArray(jobs.recoversJobId, failedJobIds), inArray(jobs.status, OPEN_JOB_STATUSES)))
          ).flatMap((row) => (row.recoversJobId === null ? [] : [row.recoversJobId])),
    );
    const isRecovering = (jobId: string | null): boolean => jobId !== null && recovering.has(jobId);
    const states = planTaskStates(rows.map((row) => ({ key: row.key, dependsOn: row.dependsOn, jobStatus: row.status ?? null, recovering: isRecovering(row.jobId) })));
    if ([...states.values()].some((state) => state === "pending")) {
      const coordinator = await this.coordinatorThread(plan.coordinatorJobId);
      if (coordinator !== undefined) {
        const body = planProgressText(
          rows.map((row) => ({ key: row.key, target: row.target, number: row.number, jobStatus: row.status ?? null, recovering: isRecovering(row.jobId) })),
          states,
        );
        await this.chat.post({ projectId: plan.projectId, threadId: coordinator.threadRootMessageId, kind: "system", body });
      }
      return;
    }
    const succeeded = [...states.values()].every((state) => state === "succeeded");
    const next = succeeded ? "done" : "failed";
    const [claimed] = await this.db
      .update(plans)
      .set({ status: next })
      .where(and(eq(plans.id, planId), eq(plans.status, "executing")))
      .returning({ id: plans.id });
    if (claimed === undefined) {
      return;
    }

    const jobIds = rows.flatMap((row) => (row.jobId === null ? [] : [row.jobId]));
    const sets = jobIds.length === 0 ? [] : await this.db.select({ jobId: changeSets.jobId, status: changeSets.status }).from(changeSets).where(inArray(changeSets.jobId, jobIds));
    const lines = [succeeded ? "Plan finished: all subtasks succeeded." : "Plan finished: not all subtasks succeeded."];
    for (const row of rows) {
      const state = states.get(row.key) ?? "pending";
      const set = sets.find((candidate) => candidate.jobId === row.jobId);
      const review = set?.status === "open" ? " · change set ready for review" : set === undefined ? "" : ` · change set: ${set.status}`;
      lines.push(`- ${row.key} (@${row.target}): ${stateText(state, row.number)}${review}`);
    }
    const coordinator = await this.coordinatorThread(plan.coordinatorJobId);
    if (coordinator !== undefined) {
      await this.chat.post({ projectId: plan.projectId, threadId: coordinator.threadRootMessageId, kind: "system", body: lines.join("\n") });
    }
    await this.chat.announceUpdated(planMessageIds(plan).map((id) => ({ id, projectId: plan.projectId })));
    await this.refreshChangeSets(plan.projectId, jobIds);
  }

  /**
   * The plan is `done` or `failed`: for open change sets of its jobs the PR state is queried again if the
   * project has auto-merge. The host's answer (`prStatus`) then triggers the merge or the message. Uses the bus
   * instead of `JobsService`/`ChangeSetsService` to avoid creating a circular dependency.
   */
  private async refreshChangeSets(projectId: string, jobIds: readonly string[]): Promise<void> {
    const [project] = await this.db.select({ autoMerge: projects.autoMerge }).from(projects).where(eq(projects.id, projectId)).limit(1);
    if (project?.autoMerge !== true) {
      return;
    }
    for (const jobId of jobIds) {
      const context = await loadChangeSetContext(this.db, jobId);
      if (context?.changeSet?.status === "open" && runnerReady(context.runner)) {
        await this.pubsub.publish({ type: "hostRefreshChangeSet", hostId: context.runner.hostId, jobId, changeSetId: context.changeSet.id });
      }
    }
  }

  private async coordinatorThread(coordinatorJobId: string): Promise<{ threadRootMessageId: string } | undefined> {
    const [row] = await this.db.select({ threadRootMessageId: jobs.threadRootMessageId }).from(jobs).where(eq(jobs.id, coordinatorJobId)).limit(1);
    return row;
  }
}

function stateText(state: TaskState, number: number | null): string {
  const label = number === null ? "" : `Job #${String(number)} `;
  switch (state) {
    case "succeeded":
      return `${label}succeeded`;
    case "failed":
      return `${label}failed`;
    case "cancelled":
      return `${label}cancelled`;
    case "blocked":
      return "not started (a predecessor failed)";
    case "pending":
      return `${label}open`;
  }
}

/** The messages that show the plan card (coordinator's thread, note in the main channel). */
export function planMessageIds(plan: Pick<PlanRow, "messageId" | "pointerMessageId">): string[] {
  return [plan.messageId, plan.pointerMessageId].filter((id): id is string => id !== null);
}
