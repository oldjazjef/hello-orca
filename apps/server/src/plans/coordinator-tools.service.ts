import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  type AgentOutcome,
  type AgentRequestMessage,
  type AgentToolCall,
  type AgentResponseMessage,
  type JobStatus,
  type ClosePlanInput,
  CONTINUE_WORK_CONTEXT_MESSAGES,
  type ContinueWorkInput,
  type CloseJobInput,
  instructionWithTitle,
  type MemoryWriteInput,
  type MergeChangeSetInput,
  type ProposePlanInput,
  REQUEST_JOB_MAX_DEPTH,
  REQUEST_JOB_MAX_PER_JOB,
  type RequestJobInput,
  type ReleaseJobInput,
  type RetryJobInput,
} from "@orca/protocol";
import { and, asc, count, desc, eq, inArray, isNotNull, ne } from "drizzle-orm";
import { ChatService } from "../chat/chat.service.js";
import { DATABASE, type Database, type Transaction } from "../db/database.module.js";
import { agentRequests, type AgentRequestRow, changeSets, chatMessages, type ChatMessageRow, jobDependencies, type JobRow, jobs, planTasks, plans, projectAgents, projectRepositories, projects, runners, users } from "../db/schema.js";
import { ChangeSetsService } from "../change-sets/change-sets.service.js";
import { HarnessService } from "../harness/harness.service.js";
import { KnowledgeProactivityService } from "../knowledge/knowledge-proactivity.service.js";
import { SchedulesService } from "../schedules/schedules.service.js";
import { JobsService } from "../jobs/jobs.service.js";
import { resolveTarget } from "./coordinator.js";
import { planMessageIds } from "./plan-progress.service.js";
import { type ActionEffects, PlansService } from "./plans.service.js";

/** Statuses in which a job may call tools (as in `AgentToolsService`). */
const LIVE_STATUSES: readonly JobStatus[] = ["running", "waiting_for_input"];

/** A job whose runner is on the requesting host; for `request_job` and `propose_plan`. */
interface OwnedJob {
  readonly id: string;
  readonly projectId: string;
  readonly number: number;
  readonly status: JobStatus;
  readonly agentId: string | null;
  readonly agentHandle: string;
  readonly threadRootMessageId: string;
  readonly chatId: string | null;
  readonly createdByUserId: string | null;
  readonly coordinator: boolean;
  readonly requestDepth: number;
  readonly branch: string;
  readonly recoversJobId: string | null;
  readonly reviewsJobId: string | null;
}

/**
 * The tools `request_job` (FR-MCP-04), `propose_plan` (FR-KOOR-03), `retry_job`, `release_job`, `close_job` and
 * `close_plan` (error handling and cleanup). The host forwards them like the other
 * tools, the server executes them here. Deduplication is by (job, request) as in `AgentToolsService`.
 */
@Injectable()
export class CoordinatorToolsService {
  private readonly logger = new Logger("CoordinatorTools");

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly chat: ChatService,
    private readonly jobs: JobsService,
    private readonly plans: PlansService,
    private readonly changeSets: ChangeSetsService,
    private readonly harness: HarnessService,
    private readonly schedules: SchedulesService,
    private readonly proactivity: KnowledgeProactivityService,
  ) {}

  /** Processes one of the tool calls; the answer goes to the host immediately. */
  async handle(hostId: string, request: AgentRequestMessage): Promise<AgentResponseMessage> {
    const job = await this.ownedJob(hostId, request.jobId);
    if (job === undefined) {
      return reply(request.jobId, request.requestId, failure("The job is not active on this host."));
    }
    const stored = await this.storedOutcome(job.id, request.requestId);
    if (stored !== undefined) {
      return reply(job.id, request.requestId, stored);
    }
    if (!LIVE_STATUSES.includes(job.status)) {
      return reply(job.id, request.requestId, failure(`The job is no longer running (status: ${job.status}).`));
    }
    const call = request.call;
    if (call.tool === "merge_change_set") {
      return reply(job.id, request.requestId, await this.mergeChangeSet(job, request.requestId, call.input));
    }
    if (call.tool === "memory_write") {
      return reply(job.id, request.requestId, await this.memoryWrite(job, call.input));
    }
    if (call.tool === "save_schedule" || call.tool === "delete_schedule") {
      return reply(job.id, request.requestId, await this.scheduleTool(job, request.requestId, call));
    }
    try {
      const outcome = await this.db.transaction(async (tx): Promise<ActionEffects | undefined> => {
        if (!(await this.claim(tx, job.id, request.requestId, call.tool))) {
          return undefined;
        }
        const effects = await this.dispatch(tx, job, request);
        await this.complete(tx, job.id, request.requestId, effects.outcome);
        return effects;
      });
      if (outcome === undefined) {
        return reply(job.id, request.requestId, await this.storedOutcome(job.id, request.requestId));
      }
      await this.plans.announce(outcome);
      if (call.tool === "propose_plan" && outcome.outcome.ok) {
        await this.knowledgeHintForPlan(job, call.input);
      }
      await this.jobs.afterCoordinatorClose(outcome.projectId, outcome.cancelledJobIds ?? []);
      return reply(job.id, request.requestId, outcome.outcome);
    } catch (error: unknown) {
      this.logger.error(`Tool ${call.tool} failed: ${errorText(error)}`);
      return reply(job.id, request.requestId, failure("The hello-orca server could not execute the call. Please try again."));
    }
  }

  /** The "Related knowledge" card for a plan the coordinator proposed; never fails the tool call. */
  private async knowledgeHintForPlan(job: OwnedJob, input: ProposePlanInput): Promise<void> {
    const [project] = await this.db.select({ workspaceId: projects.workspaceId }).from(projects).where(eq(projects.id, job.projectId)).limit(1);
    if (project !== undefined) {
      await this.proactivity.onPlan(project.workspaceId, { projectId: job.projectId, threadRootMessageId: job.threadRootMessageId }, input);
    }
  }

  /**
   * `merge_change_set` runs outside the transaction of the other tools: the merge itself writes in its own
   * transactions and sends the command to the runner. The call is claimed beforehand so that a retry of
   * the same request does not merge twice.
   */
  private async mergeChangeSet(job: OwnedJob, requestId: string, input: MergeChangeSetInput): Promise<AgentOutcome | undefined> {
    try {
      const claimed = await this.db.transaction(async (tx) => this.claim(tx, job.id, requestId, "merge_change_set"));
      if (!claimed) {
        return await this.storedOutcome(job.id, requestId);
      }
      const outcome = await this.changeSets.mergeForCoordinator(job, input);
      await this.db.transaction(async (tx) => this.complete(tx, job.id, requestId, outcome));
      return outcome;
    } catch (error: unknown) {
      this.logger.error(`Tool merge_change_set failed: ${errorText(error)}`);
      return failure("The hello-orca server could not execute the call. Please try again.");
    }
  }

  /**
   * `save_schedule` and `delete_schedule`: the call is claimed first so that a retry of the same request does not
   * create a schedule twice; the schedules service writes in its own transaction.
   */
  private async scheduleTool(job: OwnedJob, requestId: string, call: Extract<AgentToolCall, { tool: "save_schedule" | "delete_schedule" }>): Promise<AgentOutcome | undefined> {
    try {
      const claimed = await this.db.transaction(async (tx) => this.claim(tx, job.id, requestId, call.tool));
      if (!claimed) {
        return await this.storedOutcome(job.id, requestId);
      }
      const outcome = call.tool === "save_schedule" ? await this.schedules.saveForCoordinator(job, call.input) : await this.schedules.deleteForCoordinator(job, call.input);
      await this.db.transaction(async (tx) => this.complete(tx, job.id, requestId, outcome));
      return outcome;
    } catch (error: unknown) {
      this.logger.error(`Tool ${call.tool} failed: ${errorText(error)}`);
      return failure("The hello-orca server could not execute the call. Please try again.");
    }
  }

  /**
   * `memory_write`: the coordinator replaces the project memory (plugin "Project memory"). Overwriting with
   * the same text is harmless, so no deduplication is needed.
   */
  private async memoryWrite(job: OwnedJob, input: MemoryWriteInput): Promise<AgentOutcome> {
    if (!job.coordinator) {
      return failure("Only the coordinator maintains the project memory.");
    }
    try {
      if (!(await this.harness.memoryEnabled(job.projectId))) {
        return failure("The plugin \"Project memory\" is switched off in this project.");
      }
      await this.harness.writeMemory(job.projectId, input.text.trim(), job.createdByUserId);
      return { ok: true, result: { tool: "memory_write", chars: input.text.trim().length } };
    } catch (error: unknown) {
      this.logger.error(`Tool memory_write failed: ${errorText(error)}`);
      return failure("The hello-orca server could not execute the call. Please try again.");
    }
  }

  private async dispatch(tx: Transaction, job: OwnedJob, request: AgentRequestMessage): Promise<ActionEffects> {
    const call = request.call;
    switch (call.tool) {
      case "request_job":
        return this.requestJob(tx, job, call.input);
      case "propose_plan":
        if (job.recoversJobId !== null) {
          return { projectId: job.projectId, notes: [], updatedMessageIds: [], jobIds: [], outcome: failure("In the failure analysis you do not propose a plan. Use retry_job.") };
        }
        return this.plans.propose(tx, job, call.input);
      case "retry_job":
        return this.retryJob(tx, job, call.input);
      case "release_job":
        return this.releaseJob(tx, job, call.input);
      case "close_job":
        return this.closeJob(tx, job, call.input);
      case "close_plan":
        return this.closePlan(tx, job, call.input);
      case "continue_work":
        return this.continueWork(tx, job, call.input);
      default:
        return { projectId: job.projectId, notes: [], updatedMessageIds: [], jobIds: [], outcome: failure("This tool is not available here.") };
    }
  }

  /**
   * `request_job`: creates a job for another team (FR-MCP-04). It belongs to the creator of the requesting job,
   * is announced in the requester's thread (a sub-task of its work) as "Task from @agent" and is linked to the requester. At most
   * `REQUEST_JOB_MAX_PER_JOB` tasks per job and `REQUEST_JOB_MAX_DEPTH` levels.
   */
  private async requestJob(tx: Transaction, job: OwnedJob, input: RequestJobInput): Promise<ActionEffects> {
    const base = { projectId: job.projectId, updatedMessageIds: [], jobIds: [] };
    const depth = job.requestDepth + 1;
    if (depth > REQUEST_JOB_MAX_DEPTH) {
      return { ...base, notes: [], outcome: failure(`The chain of tasks is too deep: at most ${String(REQUEST_JOB_MAX_DEPTH)} levels are allowed.`) };
    }
    const [requested] = await tx.select({ value: count() }).from(jobs).where(eq(jobs.requestedByJobId, job.id));
    if ((requested?.value ?? 0) >= REQUEST_JOB_MAX_PER_JOB) {
      return { ...base, notes: [], outcome: failure(`This job has already placed ${String(REQUEST_JOB_MAX_PER_JOB)} tasks; more are not allowed.`) };
    }
    const target = await resolveTarget(tx, job.projectId, input.target);
    if (target === undefined) {
      return { ...base, notes: [], outcome: failure(`Unknown target @${input.target}. Only teams and agents of the project are possible.`) };
    }
    const known = (await tx.select({ alias: projectRepositories.alias }).from(projectRepositories).where(eq(projectRepositories.projectId, job.projectId))).map(
      (row) => row.alias,
    );
    const unknown = (input.repositories ?? []).find((alias) => !known.includes(alias));
    if (unknown !== undefined) {
      return { ...base, notes: [], outcome: failure(`Unknown repository "${unknown}".`) };
    }
    const aliases = input.repositories !== undefined && input.repositories.length > 0 ? input.repositories : await this.jobs.repositoryAliasesFor(tx, job.projectId, target.agent);
    const instruction = instructionWithTitle(input);
    // The task is a sub-task of the coordinator's work: its root goes into the same thread, not into the main channel.
    const root = await this.chat.insert(tx, {
      projectId: job.projectId,
      threadId: job.threadRootMessageId,
      kind: "agent",
      authorAgentId: job.agentId ?? undefined,
      body: `Task from @${job.agentHandle}: ${instruction}`,
    });
    const created = await this.jobs.insertJob(tx, {
      projectId: job.projectId,
      agent: target.agent,
      team: target.team,
      instruction,
      repositoryAliases: aliases,
      createdByUserId: job.createdByUserId,
      threadRoot: root,
      requestedByJobId: job.id,
      requestDepth: depth,
      dependsOn: input.dependsOnCurrent ? [job.id] : [],
      // If the task builds on this job, it ends up on the same branch and thus in the same pull request.
      ...(input.dependsOnCurrent ? { branch: job.branch } : {}),
    });
    return {
      projectId: job.projectId,
      notes: [root],
      updatedMessageIds: [],
      jobIds: [created.id],
      outcome: { ok: true, result: { tool: "request_job", jobId: created.id, jobNumber: created.number } },
    };
  }

  /**
   * `retry_job`: the coordinator restarts a failed or cancelled job, optionally with an adjusted
   * task or to another target. Whoever waits for the old job then waits for the new one (`createRetry`). A job
   * gets only one new attempt; a failure analysis may restart only once.
   */
  private async retryJob(tx: Transaction, job: OwnedJob, input: RetryJobInput): Promise<ActionEffects> {
    const base = { projectId: job.projectId, notes: [], updatedMessageIds: [], jobIds: [] };
    if (!job.coordinator) {
      return { ...base, outcome: failure("Only the coordinator can restart jobs.") };
    }
    const [origin] = await tx
      .select()
      .from(jobs)
      .where(and(eq(jobs.projectId, job.projectId), eq(jobs.number, input.job)))
      .orderBy(desc(jobs.attempt))
      .limit(1)
      .for("update");
    if (origin === undefined) {
      return { ...base, outcome: failure(`There is no job #${String(input.job)} in this project.`) };
    }
    if (origin.coordinator) {
      return { ...base, outcome: failure("A coordinator run is not restarted.") };
    }
    if (origin.status !== "failed" && origin.status !== "cancelled") {
      return { ...base, outcome: failure(`Job #${String(origin.number)} has not failed (status: ${origin.status}).`) };
    }
    const [newer] = await tx.select({ attempt: jobs.attempt }).from(jobs).where(eq(jobs.retryOfJobId, origin.id)).limit(1);
    if (newer !== undefined) {
      return { ...base, outcome: failure(`Attempt ${String(newer.attempt)} is already running for #${String(origin.number)}.`) };
    }
    if (job.recoversJobId !== null) {
      const [done] = await tx
        .select({ value: count() })
        .from(jobs)
        .where(and(eq(jobs.requestedByJobId, job.id), isNotNull(jobs.retryOfJobId)));
      if ((done?.value ?? 0) > 0) {
        return { ...base, outcome: failure("This failure analysis has already started a new attempt.") };
      }
    }
    const target = input.target === undefined ? undefined : await resolveTarget(tx, job.projectId, input.target);
    if (input.target !== undefined && target === undefined) {
      return { ...base, outcome: failure(`Unknown target @${input.target}. Only teams and agents of the project are possible.`) };
    }
    const created = await this.jobs.createRetry(tx, origin, {
      createdByUserId: origin.createdByUserId,
      instruction: input.instruction,
      target,
      requestedByJobId: job.id,
    });
    return {
      projectId: job.projectId,
      notes: created.notes,
      updatedMessageIds: created.updatedMessageIds,
      jobIds: [created.job.id],
      outcome: { ok: true, result: { tool: "retry_job", jobId: created.job.id, jobNumber: created.job.number } },
    };
  }

  /**
   * `release_job`: a waiting job hangs on a failed predecessor whose work another job has done.
   * The dependency is dissolved and optionally switched to that job; a note appears in the job's thread. A
   * successful predecessor stays (its work is already in the branch).
   */
  private async releaseJob(tx: Transaction, job: OwnedJob, input: ReleaseJobInput): Promise<ActionEffects> {
    const base = { projectId: job.projectId, notes: [], updatedMessageIds: [], jobIds: [] };
    if (!job.coordinator) {
      return { ...base, outcome: failure("Only the coordinator can release waiting jobs.") };
    }
    const waiting = await this.latestByNumber(tx, job.projectId, input.job);
    if (waiting === undefined) {
      return { ...base, outcome: failure(`There is no job #${String(input.job)} in this project.`) };
    }
    if (waiting.status !== "queued") {
      return { ...base, outcome: failure(`Job #${String(waiting.number)} is not waiting (status: ${waiting.status}).`) };
    }
    const predecessors = await tx
      .select({ id: jobs.id, number: jobs.number, status: jobs.status })
      .from(jobDependencies)
      .innerJoin(jobs, eq(jobs.id, jobDependencies.dependsOnJobId))
      .where(eq(jobDependencies.jobId, waiting.id))
      .orderBy(asc(jobs.number));
    const released = predecessors.filter((row) =>
      input.from === undefined ? row.status === "failed" || row.status === "cancelled" : row.number === input.from && row.status !== "succeeded",
    );
    let replacement: JobRow | undefined;
    if (input.replaceWith !== undefined) {
      replacement = await this.latestByNumber(tx, job.projectId, input.replaceWith);
      if (replacement === undefined) {
        return { ...base, outcome: failure(`There is no job #${String(input.replaceWith)} in this project.`) };
      }
      if (replacement.id === waiting.id || replacement.coordinator) {
        return { ...base, outcome: failure(`Job #${String(replacement.number)} cannot be the replacement.`) };
      }
    }
    // A plan's `startAfter` can be released the same way, only by naming the number.
    const [gate] = await tx
      .select({ planId: plans.id, startAfter: plans.startAfter })
      .from(planTasks)
      .innerJoin(plans, eq(plans.id, planTasks.planId))
      .where(eq(planTasks.jobId, waiting.id))
      .limit(1);
    const ungated = gate !== undefined && input.from !== undefined && gate.startAfter.includes(input.from) ? gate : undefined;
    if (ungated !== undefined) {
      await tx.update(plans).set({ startAfter: ungated.startAfter.filter((number) => number !== input.from) }).where(eq(plans.id, ungated.planId));
    }
    if (released.length === 0 && replacement === undefined && ungated === undefined) {
      const which = input.from === undefined ? "a failed predecessor" : `#${String(input.from)} (or it has already succeeded)`;
      return { ...base, outcome: failure(`Job #${String(waiting.number)} is not waiting for ${which}.`) };
    }
    if (released.length > 0) {
      await tx.delete(jobDependencies).where(and(eq(jobDependencies.jobId, waiting.id), inArray(jobDependencies.dependsOnJobId, released.map((row) => row.id))));
    }
    if (replacement !== undefined) {
      await tx.insert(jobDependencies).values({ jobId: waiting.id, dependsOnJobId: replacement.id }).onConflictDoNothing();
    }
    // The reason for waiting has to be determined anew; the scheduler sets it on the next pass.
    await tx.update(jobs).set({ queueReason: null }).where(eq(jobs.id, waiting.id));
    const parts: string[] = [];
    if (ungated !== undefined && released.length === 0) {
      parts.push(`(and its plan) no longer waits for #${String(input.from)} to be merged`);
    }
    if (released.length > 0) {
      parts.push(`no longer waits for ${released.map((row) => `#${String(row.number)}`).join(", ")}`);
    }
    if (replacement !== undefined) {
      parts.push(`builds on #${String(replacement.number)}`);
    }
    const note = await this.chat.insert(tx, {
      projectId: job.projectId,
      threadId: waiting.threadRootMessageId,
      kind: "system",
      body: `Job #${String(waiting.number)} ${parts.join(" and ")} (changed by the coordinator).`,
    });
    const remaining = await tx
      .select({ number: jobs.number })
      .from(jobDependencies)
      .innerJoin(jobs, eq(jobs.id, jobDependencies.dependsOnJobId))
      .where(and(eq(jobDependencies.jobId, waiting.id), inArray(jobs.status, ["queued", "assigned", "running", "waiting_for_input", "failed", "cancelled"])))
      .orderBy(asc(jobs.number));
    return {
      projectId: job.projectId,
      notes: [note],
      updatedMessageIds: [],
      jobIds: [waiting.id],
      outcome: { ok: true, result: { tool: "release_job", jobNumber: waiting.number, waitingFor: remaining.map((row) => row.number) } },
    };
  }

  /**
   * `close_job`: the coordinator closes a job whose work is done, replaced or no longer needed, without
   * restarting it. Running and waiting jobs are cancelled. A successful job can only be closed if
   * its change set is still open (e.g. conflict); not during a merge. Whoever waits for the job stays blocked
   * and is listed in the result so that the coordinator releases it or closes it as well.
   */
  private async closeJob(tx: Transaction, job: OwnedJob, input: CloseJobInput): Promise<ActionEffects> {
    const base = { projectId: job.projectId, notes: [], updatedMessageIds: [], jobIds: [] };
    if (!job.coordinator) {
      return { ...base, outcome: failure("Only the coordinator can close jobs.") };
    }
    const target = await this.latestByNumber(tx, job.projectId, input.job);
    if (target === undefined) {
      return { ...base, outcome: failure(`There is no job #${String(input.job)} in this project.`) };
    }
    const problem = await this.closeProblem(tx, job, target);
    if (problem !== undefined) {
      return { ...base, outcome: failure(problem) };
    }
    const closed = await this.jobs.closeForCoordinator(tx, target, { reason: input.reason, coordinatorNumber: job.number, now: new Date() });
    const blocked = await tx
      .select({ number: jobs.number })
      .from(jobDependencies)
      .innerJoin(jobs, eq(jobs.id, jobDependencies.jobId))
      .where(and(eq(jobDependencies.dependsOnJobId, target.id), eq(jobs.status, "queued")))
      .orderBy(asc(jobs.number));
    return {
      projectId: job.projectId,
      notes: [closed.note],
      updatedMessageIds: [],
      jobIds: [target.id],
      cancelledJobIds: closed.cancelled ? [target.id] : [],
      outcome: { ok: true, result: { tool: "close_job", jobNumber: target.number, cancelled: closed.cancelled, blockedJobs: blocked.map((row) => row.number) } },
    };
  }

  /** Why `close_job` does not close this job; `undefined` if nothing speaks against it. */
  private async closeProblem(tx: Transaction, job: OwnedJob, target: JobRow): Promise<string | undefined> {
    const label = `Job #${String(target.number)}`;
    if (target.id === job.id) {
      return "You do not close your own run; it ends with your answer.";
    }
    if (target.coordinator) {
      return `${label} is a coordinator run; you do not close that.`;
    }
    if (target.closedAt !== null) {
      return `${label} is already closed.`;
    }
    if (target.status !== "succeeded") {
      return undefined;
    }
    const [changeSet] = await tx.select({ status: changeSets.status }).from(changeSets).where(eq(changeSets.jobId, target.id)).limit(1);
    if (changeSet === undefined || changeSet.status === "merged") {
      return `${label} succeeded and has nothing open; there is nothing to close.`;
    }
    if (changeSet.status === "approved" || changeSet.status === "merging") {
      return `The change set of ${label} is being merged right now.`;
    }
    return undefined;
  }

  /**
   * `close_plan`: the coordinator closes a plan whose work was done otherwise or became obsolete. Subtasks
   * that are still running or waiting, as well as failed and cancelled ones, are closed (running ones cancelled in the process);
   * successful ones stay as they are. A plan not yet approved counts as rejected afterwards, otherwise as done.
   */
  private async closePlan(tx: Transaction, job: OwnedJob, input: ClosePlanInput): Promise<ActionEffects> {
    const base = { projectId: job.projectId, notes: [], updatedMessageIds: [], jobIds: [] };
    if (!job.coordinator) {
      return { ...base, outcome: failure("Only the coordinator can close plans.") };
    }
    const proposer = await this.latestByNumber(tx, job.projectId, input.plan);
    const [plan] =
      proposer === undefined
        ? []
        : await tx
            .select()
            .from(plans)
            .where(and(eq(plans.projectId, job.projectId), eq(plans.coordinatorJobId, proposer.id)))
            .for("update")
            .limit(1);
    if (plan === undefined) {
      return { ...base, outcome: failure(`There is no plan for #${String(input.plan)}. Give the number of the coordinator job that proposed the plan.`) };
    }
    if (plan.closedAt !== null) {
      return { ...base, outcome: failure(`The plan of #${String(input.plan)} is already closed.`) };
    }
    if (plan.status === "done" || plan.status === "rejected") {
      return { ...base, outcome: failure(`The plan of #${String(input.plan)} is already finished (${plan.status === "done" ? "done" : "rejected"}).`) };
    }
    const now = new Date();
    // First the plan: cancelled subtasks should then no longer report it as failed.
    await tx
      .update(plans)
      .set({ status: plan.status === "proposed" ? "rejected" : "done", closedAt: now, closeReason: input.reason })
      .where(eq(plans.id, plan.id));
    const taskJobs = await tx
      .select({ job: jobs })
      .from(planTasks)
      .innerJoin(jobs, eq(jobs.id, planTasks.jobId))
      .where(eq(planTasks.planId, plan.id))
      .orderBy(asc(jobs.number));
    const notes: ChatMessageRow[] = [];
    const closedIds: string[] = [];
    const cancelledIds: string[] = [];
    const closedNumbers: number[] = [];
    for (const { job: task } of taskJobs) {
      if (task.closedAt !== null || task.status === "succeeded") {
        continue;
      }
      const closed = await this.jobs.closeForCoordinator(tx, task, { reason: `Plan closed: ${input.reason}`, coordinatorNumber: job.number, now });
      notes.push(closed.note);
      closedIds.push(task.id);
      closedNumbers.push(task.number);
      if (closed.cancelled) {
        cancelledIds.push(task.id);
      }
    }
    const closedText = closedNumbers.length === 0 ? "" : ` Closed: ${closedNumbers.map((number) => `#${String(number)}`).join(", ")}.`;
    if (proposer !== undefined) {
      notes.push(
        await this.chat.insert(tx, {
          projectId: job.projectId,
          threadId: proposer.threadRootMessageId,
          kind: "system",
          body: `Plan closed by the coordinator (#${String(job.number)}): ${input.reason}${closedText}`,
        }),
      );
    }
    return {
      projectId: job.projectId,
      notes,
      updatedMessageIds: planMessageIds(plan),
      // The proposing job is announced too: it carries the plan's status ("waits on you").
      jobIds: [...closedIds, plan.coordinatorJobId],
      cancelledJobIds: cancelledIds,
      outcome: { ok: true, result: { tool: "close_plan", plan: input.plan, closedJobs: closedNumbers } },
    };
  }

  /** The newest attempt of a job with this number. */
  /**
   * `continue_work`: a coordinator run started from the main chat continues an earlier work instead of opening a
   * new one. The human's message (the run's root) and everything the run posted so far move into that work's
   * thread; the run thereby becomes a step of that work, and whatever it posts or starts from now on lands there.
   */
  private async continueWork(tx: Transaction, job: OwnedJob, input: ContinueWorkInput): Promise<ActionEffects> {
    const base = { projectId: job.projectId, notes: [], updatedMessageIds: [], jobIds: [] };
    if (!job.coordinator || job.recoversJobId !== null || job.reviewsJobId !== null) {
      return { ...base, outcome: failure("Only a coordinator run started from the main chat can continue an earlier work.") };
    }
    const [root] = await tx.select({ id: chatMessages.id, threadId: chatMessages.threadId, chatId: chatMessages.chatId }).from(chatMessages).where(eq(chatMessages.id, job.threadRootMessageId)).limit(1);
    if (root?.threadId !== null) {
      return { ...base, outcome: failure("You already work in the thread of a work; just continue here.") };
    }
    const target = await this.latestByNumber(tx, job.projectId, input.work);
    if (target === undefined || target.id === job.id) {
      return { ...base, outcome: failure(`There is no earlier job #${String(input.work)} in this project.`) };
    }
    const [targetRoot] = await tx.select({ threadId: chatMessages.threadId }).from(chatMessages).where(eq(chatMessages.id, target.threadRootMessageId)).limit(1);
    // A step's root lies in its work's thread; the work itself has its root in the main channel.
    const workThreadId = targetRoot?.threadId ?? target.threadRootMessageId;
    const [workRoot] = await tx.select({ threadId: chatMessages.threadId, chatId: chatMessages.chatId }).from(chatMessages).where(eq(chatMessages.id, workThreadId)).limit(1);
    if (workRoot?.threadId !== null) {
      return { ...base, outcome: failure(`#${String(input.work)} has no work thread to continue in.`) };
    }
    if (workRoot.chatId !== root.chatId) {
      return { ...base, outcome: failure(`The work of #${String(input.work)} belongs to another chat; start a new work here instead.`) };
    }
    const [work] = await tx.select({ number: jobs.number }).from(jobs).where(eq(jobs.threadRootMessageId, workThreadId)).limit(1);
    const moved = await tx.update(chatMessages).set({ threadId: workThreadId }).where(eq(chatMessages.threadId, root.id)).returning({ id: chatMessages.id });
    await tx.update(chatMessages).set({ threadId: workThreadId }).where(eq(chatMessages.id, root.id));
    const recent = await tx
      .select({ kind: chatMessages.kind, body: chatMessages.body, user: users.displayName, agent: projectAgents.name })
      .from(chatMessages)
      .leftJoin(users, eq(users.id, chatMessages.authorUserId))
      .leftJoin(projectAgents, eq(projectAgents.id, chatMessages.authorAgentId))
      .where(and(eq(chatMessages.threadId, workThreadId), ne(chatMessages.id, root.id)))
      .orderBy(desc(chatMessages.seq))
      .limit(CONTINUE_WORK_CONTEXT_MESSAGES);
    const context = recent.reverse().map((message) => {
      const author = message.user ?? message.agent ?? (message.kind === "human" ? "Human" : "hello-orca");
      return `${author}: ${message.body}`.slice(0, 2000);
    });
    return {
      projectId: job.projectId,
      notes: [],
      updatedMessageIds: [root.id, ...moved.map((row) => row.id)],
      jobIds: [job.id],
      outcome: { ok: true, result: { tool: "continue_work", workJobNumber: work?.number ?? target.number, context } },
    };
  }

  private async latestByNumber(tx: Transaction, projectId: string, number: number): Promise<JobRow | undefined> {
    const [row] = await tx
      .select()
      .from(jobs)
      .where(and(eq(jobs.projectId, projectId), eq(jobs.number, number)))
      .orderBy(desc(jobs.attempt))
      .limit(1);
    return row;
  }

  /** Creates the request; `false` if it already exists (retry). */
  private async claim(tx: Transaction, jobId: string, requestId: string, tool: AgentRequestRow["tool"]): Promise<boolean> {
    const rows = await tx
      .insert(agentRequests)
      .values({ jobId, requestId, tool })
      .onConflictDoNothing({ target: [agentRequests.jobId, agentRequests.requestId] })
      .returning({ requestId: agentRequests.requestId });
    return rows.length > 0;
  }

  private async complete(tx: Transaction, jobId: string, requestId: string, outcome: AgentOutcome): Promise<void> {
    await tx.update(agentRequests).set({ outcome, completedAt: new Date() }).where(and(eq(agentRequests.jobId, jobId), eq(agentRequests.requestId, requestId)));
  }

  private async storedOutcome(jobId: string, requestId: string): Promise<AgentOutcome | undefined> {
    const [row] = await this.db
      .select({ outcome: agentRequests.outcome })
      .from(agentRequests)
      .where(and(eq(agentRequests.jobId, jobId), eq(agentRequests.requestId, requestId)))
      .limit(1);
    return row?.outcome ?? undefined;
  }

  /** The job if its runner is on this host; otherwise `undefined`. */
  private async ownedJob(hostId: string, jobId: string): Promise<OwnedJob | undefined> {
    const [row] = await this.db
      .select({ job: jobs })
      .from(jobs)
      .innerJoin(runners, eq(runners.id, jobs.runnerId))
      .where(and(eq(jobs.id, jobId), eq(runners.hostId, hostId)))
      .limit(1);
    if (row === undefined) {
      return undefined;
    }
    const job = row.job;
    return {
      id: job.id,
      projectId: job.projectId,
      number: job.number,
      status: job.status,
      agentId: job.agentId,
      agentHandle: job.agentHandle,
      threadRootMessageId: job.threadRootMessageId,
      chatId: job.chatId,
      createdByUserId: job.createdByUserId,
      coordinator: job.coordinator,
      requestDepth: job.requestDepth,
      branch: job.branch,
      recoversJobId: job.recoversJobId,
      reviewsJobId: job.reviewsJobId,
    };
  }
}

function reply(jobId: string, requestId: string, outcome: AgentOutcome | undefined): AgentResponseMessage {
  if (outcome === undefined) {
    return { type: "agentResponse", jobId, requestId, outcome: failure("The call has not been answered yet.") };
  }
  return { type: "agentResponse", jobId, requestId, outcome };
}

function failure(error: string): AgentOutcome {
  return { ok: false, error };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
