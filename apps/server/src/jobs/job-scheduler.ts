import { Inject, Injectable } from "@nestjs/common";
import { type ChainLimitsConfig, type JobStatus } from "@orca/protocol";
import { and, asc, count, desc, eq, gt, inArray, isNotNull, isNull, ne, sql } from "drizzle-orm";
import { ChatService } from "../chat/chat.service.js";
import { CONFIG } from "../config/config.module.js";
import type { AppConfig } from "../config/env.js";
import { DATABASE, type Database, type Transaction } from "../db/database.module.js";
import { agentQuestions, hosts, type JobRow, jobDependencies, jobs, planTasks, plans, projects, runners, usageLimits, users } from "../db/schema.js";
import { PUBSUB, type PubSub } from "../realtime/pubsub.js";
import { formatUtcClock } from "../common/time.js";
import { HarnessService } from "../harness/harness.service.js";
import { startGateReason } from "../plans/start-gate.js";
import { chainHoldReason, chainLimitReached, chainMembers, chainUsageOf } from "./chain-guard.js";
import {
  type ActiveUsageLimits,
  hostHasCapability,
  loginBlock,
  loginExpired,
  policyAllows,
  reasonFor,
  type SchedulingRunner,
  splitByUsageLimit,
  usageLimitKey,
  usageLimitReason,
} from "./scheduling.js";

/** No usage limits: for jobs on a model provider, whose allowance is not the host subscription's. */
const NO_USAGE_LIMITS: ActiveUsageLimits = new Map();

/** Upper limit for jobs that one pass touches; the rest follows at the next trigger. */
const PASS_LIMIT = 50;
const ACTIVE_JOB_STATUSES: readonly JobStatus[] = ["assigned", "running", "waiting_for_input"];

/** Queue reason of a job for which a slot is free, but too many jobs of the runner wait for a human (see OPEN_JOBS_PER_SLOT). */
export const TOO_MANY_WAITING_REASON = "Too many jobs wait for an answer or a review. This job starts when one of them has ended.";

/** Queue reason of an answered job that waits to continue. Starts with "Waiting" so that clients show it as it is. */
export const WAITING_FOR_SLOT_REASON = "Waiting for a free slot (answered, continues when a running job ends)";

/** An answered job whose answer is held back until its runner has a free slot; shown to humans as queued. */
export function waitsForSlot(job: Pick<JobRow, "status" | "resumeRequestId">): boolean {
  return job.status === "waiting_for_input" && job.resumeRequestId !== null;
}

/** Capacity of a runner: project setting, limited by the instance's upper limit (at least 1). */
export function runnerCapacity(projectMaxParallelJobs: number | undefined, instanceMax: number): number {
  return Math.max(1, Math.min(projectMaxParallelJobs ?? instanceMax, instanceMax));
}

/**
 * Slots per runner for coordinator runs, in addition to the project's parallel jobs. Coordinator runs change no
 * files and are short; a question like "Are all jobs done?" should not wait until a work job is finished.
 */
export const COORDINATOR_SLOTS_PER_RUNNER = 2;

/**
 * Jobs that wait for a human (question, image review) do not use a slot: their CLI is idle, and a review can take
 * hours. So that a runner does not collect any number of open sessions, all its jobs together, waiting ones
 * included, stay below this multiple of its slots. An idle session holds about 200 MB of memory.
 */
export const OPEN_JOBS_PER_SLOT = 3;

/** Jobs of a runner: those that work, and all that are open including those that wait for a human. */
interface RunnerLoad {
  readonly working: number;
  readonly open: number;
}

const NO_LOAD: RunnerLoad = { working: 0, open: 0 };

/** Whether a runner with this load takes another job. */
export function hasFreeSlot(load: RunnerLoad, limit: number): boolean {
  return load.working < limit && load.open < limit * OPEN_JOBS_PER_SLOT;
}

/** Whether a runner has a free slot, but takes no more jobs because too many of its jobs wait for a human. */
export function heldByWaitingJobs(load: RunnerLoad, limit: number): boolean {
  return load.working < limit && !hasFreeSlot(load, limit);
}

/** An assignment that goes to the host after the commit. */
export interface Assignment {
  readonly jobId: string;
  readonly hostId: string;
}

/** The answer of a waiting job that goes to its host after the commit: the job works again. */
export interface Resume {
  readonly job: JobRow;
  readonly hostId: string | null;
  readonly requestId: string;
}

interface PassOutcome {
  readonly resumes: Resume[];
  readonly scanned: number;
  readonly assignments: Assignment[];
  /** Job status messages after the commit (reason for waiting, assignment). */
  readonly notices: { readonly job: JobRow; readonly body: string }[];
  /** Notices for the main chat (loop protection: a chain has reached its limit). */
  readonly chatNotices: { readonly job: JobRow; readonly body: string }[];
}

/**
 * Scheduling (FR-JOB-03/04): assigns a project's waiting jobs to suitable runners.
 *
 * A pass runs in one transaction. The waiting jobs are locked with `FOR UPDATE SKIP LOCKED`, the project's
 * runners with `FOR UPDATE`, so that two replicas do not occupy a runner's capacity twice.
 * Messages and assignments only go out after the commit; `hostAssignJob` runs via pub/sub because the host's socket
 * is attached to a specific replica.
 */
@Injectable()
export class JobScheduler {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(PUBSUB) private readonly pubsub: PubSub,
    private readonly chat: ChatService,
    private readonly harness: HarnessService,
  ) {}

  /** Schedules the project of a job whose slot has become free although the job goes on (it waits for a human). */
  async scheduleForJob(jobId: string): Promise<void> {
    const [job] = await this.db.select({ projectId: jobs.projectId }).from(jobs).where(eq(jobs.id, jobId)).limit(1);
    if (job !== undefined) {
      await this.schedule(job.projectId);
    }
  }

  /** Projects with answered jobs that wait for a slot: a safety net, should a trigger have been lost (watchdog). */
  async scheduleResumes(): Promise<void> {
    const rows = await this.db
      .selectDistinct({ projectId: jobs.projectId })
      .from(jobs)
      .where(and(eq(jobs.status, "waiting_for_input"), isNotNull(jobs.resumeRequestId)));
    for (const row of rows) {
      await this.schedule(row.projectId);
    }
  }

  /** Schedules the project's waiting jobs. Called after every trigger (schedule trigger, see module). */
  async schedule(projectId: string): Promise<void> {
    for (;;) {
      const limits = await this.harness.chainLimits(projectId);
      const outcome = await this.db.transaction((tx) => this.pass(tx, projectId, limits));
      for (const notice of outcome.chatNotices) {
        // Without a job: the held job's card (with the decision) is already in the chat.
        await this.chat.post({ projectId, threadId: notice.job.threadRootMessageId, kind: "system", body: notice.body });
      }
      for (const notice of outcome.notices) {
        await this.chat.post({ projectId, threadId: notice.job.threadRootMessageId, kind: "job_status", body: notice.body, jobId: notice.job.id });
        await this.pubsub.publish({ type: "jobUpdated", projectId, jobId: notice.job.id });
      }
      for (const { job, hostId, requestId } of outcome.resumes) {
        await this.pubsub.publish({ type: "jobUpdated", projectId, jobId: job.id });
        if (hostId !== null) {
          await this.pubsub.publish({ type: "hostAgentResponse", hostId, jobId: job.id, requestId });
        }
      }
      for (const assignment of outcome.assignments) {
        await this.pubsub.publish({ type: "jobUpdated", projectId, jobId: assignment.jobId });
        await this.pubsub.publish({ type: "hostAssignJob", hostId: assignment.hostId, jobId: assignment.jobId });
      }
      // A full pass with assignments can leave further waiting jobs: once more.
      if (outcome.scanned < PASS_LIMIT || outcome.assignments.length === 0) {
        return;
      }
    }
  }

  /** One pass: assign waiting jobs to the runners or record the reason for waiting. */
  private async pass(tx: Transaction, projectId: string, chainLimits: ChainLimitsConfig | undefined): Promise<PassOutcome> {
    // Answered jobs that wait to continue come first: their session is open and their work half done.
    const held = await tx
      .select()
      .from(jobs)
      .where(and(eq(jobs.projectId, projectId), eq(jobs.status, "waiting_for_input"), isNotNull(jobs.resumeRequestId)))
      .orderBy(desc(jobs.priority), asc(jobs.number))
      .for("update", { skipLocked: true });
    const queued = await tx
      .select()
      .from(jobs)
      .where(and(eq(jobs.projectId, projectId), eq(jobs.status, "queued")))
      .orderBy(desc(jobs.priority), asc(jobs.number))
      .limit(PASS_LIMIT)
      .for("update", { skipLocked: true });
    if (queued.length === 0 && held.length === 0) {
      return { scanned: 0, resumes: [], assignments: [], notices: [], chatNotices: [] };
    }
    // Dependencies (FR-JOB-12): a job waits until all predecessors have succeeded; a failed predecessor
    // keeps it in the queue permanently until the predecessor is restarted or the job is redistributed.
    const blockers = await tx
      .select({ jobId: jobDependencies.jobId, number: jobs.number, status: jobs.status })
      .from(jobDependencies)
      .innerJoin(jobs, eq(jobs.id, jobDependencies.dependsOnJobId))
      .where(inArray(jobDependencies.jobId, queued.map((job) => job.id)))
      .orderBy(asc(jobs.number));
    // Plans that wait for earlier work to be merged (`startAfter`) hold back all their tasks.
    const gatedRows = await tx
      .select({ jobId: planTasks.jobId, planId: plans.id, startAfter: plans.startAfter })
      .from(planTasks)
      .innerJoin(plans, eq(plans.id, planTasks.planId))
      .where(inArray(planTasks.jobId, queued.map((job) => job.id)));
    const gateByPlan = new Map<string, string | undefined>();
    const gateByJob = new Map<string, string>();
    for (const row of gatedRows) {
      if (row.jobId === null || row.startAfter.length === 0) {
        continue;
      }
      if (!gateByPlan.has(row.planId)) {
        gateByPlan.set(row.planId, await startGateReason(tx, projectId, row.startAfter));
      }
      const reason = gateByPlan.get(row.planId);
      if (reason !== undefined) {
        gateByJob.set(row.jobId, reason);
      }
    }
    const candidates = await tx
      .select({
        runner: runners,
        hostName: hosts.name,
        hostStatus: hosts.status,
        hostCapabilities: hosts.capabilities,
        hostLogins: hosts.agentLogins,
        ownerName: users.displayName,
      })
      .from(runners)
      .innerJoin(hosts, eq(hosts.id, runners.hostId))
      .innerJoin(users, eq(users.id, runners.ownerUserId))
      .where(and(eq(runners.projectId, projectId), eq(runners.state, "running"), isNull(hosts.revokedAt)))
      .orderBy(asc(runners.createdAt), asc(runners.id))
      .for("update", { of: runners });
    const busy = await tx
      .select({
        runnerId: jobs.runnerId,
        coordinator: jobs.coordinator,
        open: count(),
        working: sql<number>`count(*) filter (where ${jobs.status} <> 'waiting_for_input')`.mapWith(Number),
      })
      .from(jobs)
      .where(and(eq(jobs.projectId, projectId), inArray(jobs.status, ACTIVE_JOB_STATUSES)))
      .groupBy(jobs.runnerId, jobs.coordinator);

    // Only hosts that are online (not paused, not offline) come into question.
    const available: SchedulingRunner[] = candidates
      .filter((candidate) => candidate.hostStatus === "online")
      .map((candidate) => ({
        id: candidate.runner.id,
        hostId: candidate.runner.hostId,
        hostName: candidate.hostName,
        ownerUserId: candidate.runner.ownerUserId,
        ownerName: candidate.ownerName,
        policy: candidate.runner.policy,
        capabilities: candidate.hostCapabilities,
        logins: candidate.hostLogins,
      }));
    // Work jobs and coordinator runs are counted separately (see COORDINATOR_SLOTS_PER_RUNNER).
    const load = new Map<string, RunnerLoad>();
    const coordinatorLoad = new Map<string, RunnerLoad>();
    for (const row of busy) {
      if (row.runnerId !== null) {
        (row.coordinator ? coordinatorLoad : load).set(row.runnerId, { working: row.working, open: row.open });
      }
    }
    const [project] = await tx.select({ maxParallelJobs: projects.maxParallelJobs }).from(projects).where(eq(projects.id, projectId)).limit(1);
    const capacity = runnerCapacity(project?.maxParallelJobs, this.config.runnerMaxConcurrentJobs);

    // Hosts whose CLI has reached its usage limit: jobs of the capability only start there after the reset.
    const now = new Date();
    const limitRows = await tx
      .select({ hostId: usageLimits.hostId, capability: usageLimits.capability, resetsAt: usageLimits.resetsAt })
      .from(usageLimits)
      .where(and(inArray(usageLimits.hostId, [...new Set(available.map((runner) => runner.hostId))]), gt(usageLimits.resetsAt, now)));
    const limits: ActiveUsageLimits = new Map(limitRows.map((row) => [usageLimitKey(row.hostId, row.capability), row.resetsAt]));

    const assignments: Assignment[] = [];
    const notices: { job: JobRow; body: string }[] = [];
    const chatNotices: { job: JobRow; body: string }[] = [];
    // Chains already reported as held in this pass (one main chat notice per chain).
    const reportedChains = new Set<string>();
    const resumes: Resume[] = [];
    for (const job of held) {
      const requestId = job.resumeRequestId;
      if (requestId === null) {
        continue;
      }
      const slots = job.coordinator ? coordinatorLoad : load;
      const limit = job.coordinator ? COORDINATOR_SLOTS_PER_RUNNER : capacity;
      const current = job.runnerId === null ? NO_LOAD : (slots.get(job.runnerId) ?? NO_LOAD);
      // The job is already open on its runner, so only the working jobs count.
      if (current.working >= limit) {
        if (job.queueReason !== WAITING_FOR_SLOT_REASON) {
          await tx.update(jobs).set({ queueReason: WAITING_FOR_SLOT_REASON }).where(eq(jobs.id, job.id));
          notices.push({ job, body: `Answer received: job #${String(job.number)} continues as soon as a slot is free.` });
        }
        continue;
      }
      // An agent that reported itself blocked while it waited has its answer now: the old reason no longer applies.
      await tx.update(jobs).set({ status: "running", resumeRequestId: null, queueReason: null, blockedReason: null }).where(eq(jobs.id, job.id));
      await tx.update(agentQuestions).set({ resumedAt: now }).where(and(eq(agentQuestions.jobId, job.id), eq(agentQuestions.requestId, requestId)));
      if (job.runnerId !== null) {
        slots.set(job.runnerId, { working: current.working + 1, open: current.open });
      }
      const runner = candidates.find((candidate) => candidate.runner.id === job.runnerId);
      const hostId = runner?.runner.hostId ?? (job.runnerId === null ? null : await this.hostOf(tx, job.runnerId));
      resumes.push({ job, hostId, requestId });
      notices.push({ job, body: `Answer received: job #${String(job.number)} continues.` });
    }
    for (const job of queued) {
      const waitingFor = blockers.filter((blocker) => blocker.jobId === job.id && blocker.status !== "succeeded");
      const firstWaiting = waitingFor[0];
      if (firstWaiting !== undefined) {
        const failedWaiting = waitingFor.find((blocker) => blocker.status === "failed" || blocker.status === "cancelled");
        const reason =
          failedWaiting === undefined ? `Waiting for #${String(firstWaiting.number)}` : `Waiting for #${String(failedWaiting.number)} (failed)`;
        if (job.queueReason !== reason || job.usageLimitUntil !== null || job.waitingForLogin !== null) {
          await tx.update(jobs).set({ queueReason: reason, usageLimitUntil: null, waitingForLogin: null }).where(eq(jobs.id, job.id));
          if (job.queueReason !== reason) {
            notices.push({ job, body: `Job #${String(job.number)}: ${reason}.` });
          }
        }
        continue;
      }
      const gate = gateByJob.get(job.id);
      if (gate !== undefined) {
        if (job.queueReason !== gate || job.usageLimitUntil !== null || job.waitingForLogin !== null) {
          await tx.update(jobs).set({ queueReason: gate, usageLimitUntil: null, waitingForLogin: null }).where(eq(jobs.id, job.id));
          if (job.queueReason !== gate) {
            notices.push({ job, body: `Job #${String(job.number)}: ${gate}.` });
          }
        }
        continue;
      }
      // Loop protection: a job that hello-orca or the coordinator started on its own waits once its chain has reached a limit.
      const held = chainLimits === undefined || job.chainRootJobId === null ? undefined : await this.chainHold(tx, job, chainLimits, now);
      if (held !== undefined) {
        const reason = chainHoldReason(held.limit);
        if (job.queueReason !== reason || job.chainHeldAt === null) {
          await tx.update(jobs).set({ queueReason: reason, chainHeldAt: job.chainHeldAt ?? now, usageLimitUntil: null, waitingForLogin: null }).where(eq(jobs.id, job.id));
          notices.push({ job, body: `Job #${String(job.number)} is waiting: ${reason}. A human decides whether the chain continues.` });
          if (!held.alreadyHeld && !reportedChains.has(held.rootId)) {
            reportedChains.add(held.rootId);
            chatNotices.push({
              job,
              body: `Loop protection: the automatic chain started by #${String(held.rootNumber)} has reached its limit (${held.limit}). #${String(job.number)} and further jobs of the chain wait. Continue or stop the chain at job #${String(job.number)}.`,
            });
          }
        }
        continue;
      }
      const capable = available.filter((runner) => hostHasCapability(runner, job.capability));
      // A runner whose host is signed out for this capability does not get the job (it would fail again right away).
      // Jobs on a model provider (API key, endpoint) need neither the host's login nor its subscription's usage allowance.
      const usesProvider = job.providerId !== null;
      const signedIn = usesProvider ? capable : capable.filter((runner) => !loginExpired(runner, job.capability));
      const allowed = signedIn.filter((runner) => policyAllows(runner, job.createdByUserId));
      const slots = job.coordinator ? coordinatorLoad : load;
      const limit = job.coordinator ? COORDINATOR_SLOTS_PER_RUNNER : capacity;
      const { usable, resetsAt } = splitByUsageLimit(allowed, job.capability, usesProvider ? NO_USAGE_LIMITS : limits);
      if (resetsAt !== undefined) {
        const reason = usageLimitReason(job.capability, formatUtcClock(resetsAt, now));
        if (job.queueReason !== reason || job.usageLimitUntil?.getTime() !== resetsAt.getTime() || job.waitingForLogin !== null) {
          await tx.update(jobs).set({ queueReason: reason, usageLimitUntil: resetsAt, waitingForLogin: null }).where(eq(jobs.id, job.id));
          if (job.queueReason !== reason) {
            notices.push({ job, body: `Job #${String(job.number)} is waiting: ${reason}` });
          }
        }
        continue;
      }
      const target = usable.find((runner) => hasFreeSlot(slots.get(runner.id) ?? NO_LOAD, limit));
      if (target === undefined) {
        const blocked = usesProvider ? undefined : loginBlock(job.capability, capable, signedIn, job.createdByUserId);
        const held = usable.some((runner) => heldByWaitingJobs(slots.get(runner.id) ?? NO_LOAD, limit));
        const reason = blocked?.reason ?? (held ? TOO_MANY_WAITING_REASON : reasonFor(job.capability, capable, allowed));
        const waiting = blocked?.waiting ?? null;
        if (job.queueReason !== reason || job.usageLimitUntil !== null || (job.waitingForLogin === null) !== (waiting === null)) {
          await tx.update(jobs).set({ queueReason: reason, usageLimitUntil: null, waitingForLogin: waiting }).where(eq(jobs.id, job.id));
          if (job.queueReason !== reason) {
            notices.push({ job, body: `Job #${String(job.number)} is waiting: ${reason}` });
          }
        }
        continue;
      }
      const updated = await tx
        .update(jobs)
        .set({ status: "assigned", runnerId: target.id, resumeRequestId: null, queueReason: null, waitingForLogin: null, usageLimitUntil: null, chainHeldAt: null, assignedAt: new Date() })
        .where(and(eq(jobs.id, job.id), eq(jobs.status, "queued")))
        .returning({ id: jobs.id });
      if (updated.length === 0) {
        continue;
      }
      const before = slots.get(target.id) ?? NO_LOAD;
      slots.set(target.id, { working: before.working + 1, open: before.open + 1 });
      assignments.push({ jobId: job.id, hostId: target.hostId });
      notices.push({ job, body: `Job #${String(job.number)} assigned to the runner of ${target.ownerName} on host ${target.hostName}.` });
    }
    return { scanned: queued.length, resumes, assignments, notices, chatNotices };
  }

  private async hostOf(tx: Transaction, runnerId: string): Promise<string | null> {
    const [runner] = await tx.select({ hostId: runners.hostId }).from(runners).where(eq(runners.id, runnerId)).limit(1);
    return runner?.hostId ?? null;
  }

  /**
   * Whether `job` (part of a chain) must wait because its chain has reached a limit: the limit, the chain's root and
   * whether another job of the chain was already held (then the main chat already knows). `undefined` if it may start.
   */
  private async chainHold(
    tx: Transaction,
    job: JobRow,
    limits: ChainLimitsConfig,
    now: Date,
  ): Promise<{ readonly limit: string; readonly rootId: string; readonly rootNumber: number; readonly alreadyHeld: boolean } | undefined> {
    const rootId = job.chainRootJobId ?? job.id;
    const [root] = await tx.select({ number: jobs.number, extensions: jobs.chainExtensions }).from(jobs).where(eq(jobs.id, rootId)).limit(1);
    const limit = chainLimitReached(await chainUsageOf(tx, job, now), limits, root?.extensions ?? 0);
    if (limit === undefined) {
      return undefined;
    }
    const [other] = await tx
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(chainMembers(rootId), eq(jobs.status, "queued"), isNotNull(jobs.chainHeldAt), ne(jobs.id, job.id)))
      .limit(1);
    return { limit, rootId, rootNumber: root?.number ?? job.number, alreadyHeld: other !== undefined };
  }
}
