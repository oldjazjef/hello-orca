import { BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException } from "@nestjs/common";
import {
  ACTIVE_JOB_STATUSES,
  type AgentOutcome,
  type DeleteScheduleInput,
  JobStatus,
  nextScheduleRun,
  type SaveScheduleInput,
  type Schedule,
  ScheduleInput,
  type ScheduleListResponse,
  type ScheduleRun,
  SCHEDULE_DEFAULT_TIMEZONE,
  SCHEDULES_MAX_PER_PROJECT,
  type ScheduleSettings,
  type SidebarScheduleListResponse,
  triggerOfSaveInput,
} from "@orca/protocol";
import { and, asc, count, eq, isNull, lte, sql } from "drizzle-orm";
import { z } from "zod";
import { AuditService } from "../audit/audit.service.js";
import { ChatService } from "../chat/chat.service.js";
import { requireProject } from "../common/project-lookup.js";
import { toIso } from "../common/time.js";
import { DATABASE, type Database, type Transaction } from "../db/database.module.js";
import { type ChatMessageRow, type JobRow, jobs, type ProjectScheduleRow, projectSchedules, projects, users } from "../db/schema.js";
import { JobScheduler } from "../jobs/job-scheduler.js";
import { JobsService } from "../jobs/jobs.service.js";
import { resolveTarget } from "../plans/coordinator.js";
import { PUBSUB, type PubSub } from "../realtime/pubsub.js";
import type { WorkspaceMembership } from "../workspaces/workspace-access.guard.js";
import { decideDue, describeTrigger, failureStreak } from "./schedule-rules.js";

/** How many recent runs are looked at for the failure streak (the highest pause limit plus one). */
const STREAK_LOOKBACK = 11;

/** The coordinator job that calls `save_schedule`/`delete_schedule`. */
export interface CoordinatorCaller {
  readonly projectId: string;
  readonly number: number;
  readonly coordinator: boolean;
  readonly createdByUserId: string | null;
}

/** What a tick started or changed, for announcing after the transaction. */
interface TickEffect {
  readonly projectId: string;
  readonly messages: ChatMessageRow[];
  readonly job?: JobRow | undefined;
}

/** Statuses of a schedule's runs, newest first; per job number the newest attempt (a successful retry counts). */
function runStatusesSql(scheduleId: string, since: Date | null, limit: number) {
  return sql<{ id: string; number: number; status: string; thread_root_message_id: string; created_at: Date }>`
    select j.id, j.number, j.thread_root_message_id, j.created_at,
      coalesce((select n.status from ${jobs} n where n.project_id = j.project_id and n.number = j.number order by n.attempt desc limit 1), j.status) as status
    from ${jobs} j
    where j.schedule_id = ${scheduleId} ${since === null ? sql`` : sql`and j.created_at >= ${since.toISOString()}::timestamptz`}
    order by j.created_at desc
    limit ${limit}`;
}

const RunRow = z.object({ id: z.uuid(), number: z.number().int(), status: JobStatus, thread_root_message_id: z.uuid(), created_at: z.union([z.date(), z.string()]) });

/**
 * Schedules: recurring jobs per project. Humans (owners, admins) manage them in the settings, the coordinator with
 * `save_schedule`/`delete_schedule` if the project allows it. `tick` starts the due ones (see `ScheduleRunner`).
 */
@Injectable()
export class SchedulesService {
  private readonly logger = new Logger("Schedules");

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(PUBSUB) private readonly pubsub: PubSub,
    private readonly chat: ChatService,
    private readonly jobs: JobsService,
    private readonly scheduler: JobScheduler,
    private readonly audit: AuditService,
  ) {}

  // ------------------------------------------------------------------ Reading

  async list(workspaceId: string, projectId: string): Promise<ScheduleListResponse> {
    const project = await requireProject(this.db, workspaceId, projectId);
    const rows = await this.db
      .select({ schedule: projectSchedules, creatorName: users.displayName })
      .from(projectSchedules)
      .leftJoin(users, eq(users.id, projectSchedules.createdByUserId))
      .where(eq(projectSchedules.projectId, projectId))
      .orderBy(asc(projectSchedules.createdAt), asc(projectSchedules.id));
    const schedules: Schedule[] = [];
    for (const row of rows) {
      schedules.push(await this.toSchedule(row.schedule, row.creatorName));
    }
    return { schedules, settings: { coordinatorMayManage: project.coordinatorSchedules } };
  }

  /** Switched-on schedules of all projects of the workspace for the "Runs" sidebar, the next first. */
  async listSidebar(workspaceId: string): Promise<SidebarScheduleListResponse> {
    const rows = await this.db
      .select({ schedule: projectSchedules })
      .from(projectSchedules)
      .innerJoin(projects, eq(projects.id, projectSchedules.projectId))
      .where(and(eq(projects.workspaceId, workspaceId), isNull(projects.archivedAt), eq(projectSchedules.enabled, true)))
      .orderBy(sql`${projectSchedules.nextRunAt} asc nulls last`, asc(projectSchedules.id))
      .limit(100);
    const schedules = [];
    for (const { schedule } of rows) {
      const [lastRun] = await this.runs(schedule.id, null, 1);
      schedules.push({
        id: schedule.id,
        projectId: schedule.projectId,
        title: schedule.title,
        target: schedule.target,
        trigger: schedule.trigger,
        timezone: schedule.timezone,
        nextRunAt: schedule.nextRunAt === null ? null : toIso(schedule.nextRunAt),
        lastRun: lastRun ?? null,
      });
    }
    return { schedules };
  }

  // ------------------------------------------------------------------ Changing (humans)

  async create(membership: WorkspaceMembership, projectId: string, input: ScheduleInput): Promise<Schedule> {
    await requireProject(this.db, membership.workspaceId, projectId);
    const row = await this.db.transaction(async (tx) => {
      await this.checkTarget(tx, projectId, input.target);
      await this.checkCount(tx, projectId);
      const created = await this.insert(tx, projectId, input, { userId: membership.userId, coordinator: false });
      await this.audit.record(tx, { workspaceId: membership.workspaceId, actorUserId: membership.userId, action: "schedule.changed", target: { projectId, schedule: created.title, change: "created" } });
      return created;
    });
    await this.changed(projectId);
    return this.view(row.id);
  }

  async update(membership: WorkspaceMembership, projectId: string, scheduleId: string, input: ScheduleInput): Promise<Schedule> {
    await requireProject(this.db, membership.workspaceId, projectId);
    await this.db.transaction(async (tx) => {
      const current = await this.requireSchedule(tx, projectId, scheduleId);
      await this.checkTarget(tx, projectId, input.target);
      await this.write(tx, current, input, new Date());
      await this.audit.record(tx, { workspaceId: membership.workspaceId, actorUserId: membership.userId, action: "schedule.changed", target: { projectId, schedule: input.title, change: "updated" } });
    });
    await this.changed(projectId);
    return this.view(scheduleId);
  }

  async remove(membership: WorkspaceMembership, projectId: string, scheduleId: string): Promise<void> {
    await requireProject(this.db, membership.workspaceId, projectId);
    await this.db.transaction(async (tx) => {
      const current = await this.requireSchedule(tx, projectId, scheduleId);
      await tx.delete(projectSchedules).where(eq(projectSchedules.id, current.id));
      await this.audit.record(tx, { workspaceId: membership.workspaceId, actorUserId: membership.userId, action: "schedule.changed", target: { projectId, schedule: current.title, change: "deleted" } });
    });
    await this.changed(projectId);
  }

  /**
   * Starts a run right away ("Run now"), independent of the time; the planned next time stays. With overlap `skip`
   * a still busy run is an error, so that a double click does not start two runs.
   */
  async runNow(membership: WorkspaceMembership, projectId: string, scheduleId: string): Promise<Schedule> {
    await requireProject(this.db, membership.workspaceId, projectId);
    const effect = await this.db.transaction(async (tx) => {
      const schedule = await this.requireSchedule(tx, projectId, scheduleId, true);
      if (schedule.overlap !== "parallel" && (await this.previousActive(tx, schedule.id))) {
        throw new ConflictException("The previous run of this schedule is still queued or running.");
      }
      const started = await this.startRun(tx, schedule, membership.userId, "manual");
      if (started === undefined) {
        throw new BadRequestException(`The target @${schedule.target} no longer exists in the project.`);
      }
      await tx.update(projectSchedules).set({ lastRunAt: new Date(), lastSkipReason: null }).where(eq(projectSchedules.id, schedule.id));
      return started;
    });
    await this.announce([effect]);
    return this.view(scheduleId);
  }

  async updateSettings(membership: WorkspaceMembership, projectId: string, settings: ScheduleSettings): Promise<ScheduleSettings> {
    await requireProject(this.db, membership.workspaceId, projectId);
    await this.db.transaction(async (tx) => {
      await tx.update(projects).set({ coordinatorSchedules: settings.coordinatorMayManage }).where(eq(projects.id, projectId));
      await this.audit.record(tx, {
        workspaceId: membership.workspaceId,
        actorUserId: membership.userId,
        action: "schedule.changed",
        target: { projectId, change: settings.coordinatorMayManage ? "coordinator_allowed" : "coordinator_forbidden" },
      });
    });
    await this.changed(projectId);
    return settings;
  }

  // ------------------------------------------------------------------ Coordinator tools

  /** `save_schedule`: create (without id) or change a schedule; only if the project allows it. */
  async saveForCoordinator(caller: CoordinatorCaller, input: SaveScheduleInput): Promise<AgentOutcome> {
    const denied = await this.coordinatorDenied(caller);
    if (denied !== undefined) {
      return { ok: false, error: denied };
    }
    try {
      const result = await this.db.transaction(async (tx) => {
        const current = input.id === undefined ? undefined : await this.findSchedule(tx, caller.projectId, input.id);
        if (input.id !== undefined && current === undefined) {
          return { error: `There is no schedule with the ID ${input.id} in this project.` };
        }
        const parsed = ScheduleInput.safeParse({
          title: input.title,
          instruction: input.instruction,
          target: input.target,
          trigger: triggerOfSaveInput(input),
          timezone: input.timezone ?? current?.timezone ?? SCHEDULE_DEFAULT_TIMEZONE,
          enabled: input.enabled ?? current?.enabled ?? true,
          overlap: input.overlap ?? current?.overlap ?? "skip",
          catchUp: current?.catchUp ?? "once",
          pauseAfterFailures: current?.pauseAfterFailures ?? 3,
        });
        if (!parsed.success) {
          return { error: parsed.error.issues.map((issue) => issue.message).join(" ") };
        }
        if ((await resolveTarget(tx, caller.projectId, parsed.data.target)) === undefined) {
          return { error: `Unknown target @${parsed.data.target}. Only teams and agents of the project are possible.` };
        }
        let row: ProjectScheduleRow;
        if (current === undefined) {
          if (!(await this.hasRoom(tx, caller.projectId))) {
            return { error: `A project has at most ${String(SCHEDULES_MAX_PER_PROJECT)} schedules.` };
          }
          row = await this.insert(tx, caller.projectId, parsed.data, { userId: caller.createdByUserId, coordinator: true });
        } else {
          row = await this.write(tx, current, parsed.data, new Date());
        }
        const verb = current === undefined ? "created" : "changed";
        const note = await this.chat.insert(tx, {
          projectId: caller.projectId,
          threadId: null,
          chatId: null,
          kind: "system",
          body: `The coordinator (#${String(caller.number)}) ${verb} the schedule "${row.title}" for @${row.target}: ${describeTrigger(row.trigger, row.timezone)}${row.enabled ? "" : ", switched off"}. It can be changed under Settings → Schedules.`,
        });
        return { row, created: current === undefined, note };
      });
      if ("error" in result) {
        return { ok: false, error: result.error };
      }
      await this.chat.announce([result.note]);
      await this.changed(caller.projectId);
      return {
        ok: true,
        result: { tool: "save_schedule", scheduleId: result.row.id, created: result.created, nextRunAt: result.row.nextRunAt === null ? null : toIso(result.row.nextRunAt) },
      };
    } catch (error: unknown) {
      this.logger.error(`save_schedule failed: ${error instanceof Error ? error.message : String(error)}`);
      return { ok: false, error: "The hello-orca server could not execute the call. Please try again." };
    }
  }

  /** `delete_schedule`. */
  async deleteForCoordinator(caller: CoordinatorCaller, input: DeleteScheduleInput): Promise<AgentOutcome> {
    const denied = await this.coordinatorDenied(caller);
    if (denied !== undefined) {
      return { ok: false, error: denied };
    }
    const note = await this.db.transaction(async (tx) => {
      const current = await this.findSchedule(tx, caller.projectId, input.id);
      if (current === undefined) {
        return undefined;
      }
      await tx.delete(projectSchedules).where(eq(projectSchedules.id, current.id));
      return this.chat.insert(tx, {
        projectId: caller.projectId,
        threadId: null,
        chatId: null,
        kind: "system",
        body: `The coordinator (#${String(caller.number)}) deleted the schedule "${current.title}".`,
      });
    });
    if (note === undefined) {
      return { ok: false, error: `There is no schedule with the ID ${input.id} in this project.` };
    }
    await this.chat.announce([note]);
    await this.changed(caller.projectId);
    return { ok: true, result: { tool: "delete_schedule", scheduleId: input.id } };
  }

  /** Schedules of a project for the coordinator's project status (compact). */
  async forProjectStatus(projectId: string): Promise<readonly Schedule[]> {
    const rows = await this.db.select().from(projectSchedules).where(eq(projectSchedules.projectId, projectId)).orderBy(asc(projectSchedules.createdAt));
    const result: Schedule[] = [];
    for (const row of rows) {
      result.push(await this.toSchedule(row, null));
    }
    return result;
  }

  private async coordinatorDenied(caller: CoordinatorCaller): Promise<string | undefined> {
    if (!caller.coordinator) {
      return "Only the coordinator manages schedules.";
    }
    const [project] = await this.db.select({ allowed: projects.coordinatorSchedules }).from(projects).where(eq(projects.id, caller.projectId)).limit(1);
    return project?.allowed === true
      ? undefined
      : "This project does not allow the coordinator to manage schedules. A human can switch it on under Settings → Schedules, or create the schedule there.";
  }

  // ------------------------------------------------------------------ Scheduler

  /**
   * One pass of the scheduler: computes the first time of new schedules (without starting them right away), then
   * handles every due schedule. Several servers may tick at the same time: `for update skip locked` and the
   * conditional write on `nextRunAt` let exactly one of them act. Returns the number of started runs.
   */
  async tick(now: Date = new Date()): Promise<number> {
    const fresh = await this.db
      .select()
      .from(projectSchedules)
      .where(and(eq(projectSchedules.enabled, true), isNull(projectSchedules.nextRunAt)));
    const touched = new Set<string>();
    for (const row of fresh) {
      const next = nextScheduleRun(row.trigger, row.timezone, now, null);
      await this.db.update(projectSchedules).set({ nextRunAt: next }).where(and(eq(projectSchedules.id, row.id), isNull(projectSchedules.nextRunAt)));
      touched.add(row.projectId);
    }
    const due = await this.db
      .select({ id: projectSchedules.id })
      .from(projectSchedules)
      .where(and(eq(projectSchedules.enabled, true), lte(projectSchedules.nextRunAt, now)))
      .orderBy(asc(projectSchedules.nextRunAt));
    let started = 0;
    for (const { id } of due) {
      try {
        const effect = await this.db.transaction((tx) => this.handleDue(tx, id, now));
        if (effect !== undefined) {
          await this.announce([effect]);
          started += effect.job === undefined ? 0 : 1;
          touched.delete(effect.projectId);
        }
      } catch (error: unknown) {
        this.logger.error(`Schedule ${id} not handled: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    for (const projectId of touched) {
      await this.changed(projectId);
    }
    return started;
  }

  private async handleDue(tx: Transaction, id: string, now: Date): Promise<TickEffect | undefined> {
    const locked = await tx.execute(sql`select id from ${projectSchedules} where id = ${id} and enabled and next_run_at <= ${now.toISOString()}::timestamptz for update skip locked`);
    if (locked.length === 0) {
      return undefined;
    }
    const [schedule] = await tx.select().from(projectSchedules).where(eq(projectSchedules.id, id)).limit(1);
    if (schedule === undefined || schedule.nextRunAt === null) {
      return undefined;
    }
    const dueAt = schedule.nextRunAt;
    const statuses = (await this.runs(schedule.id, schedule.failuresSince, STREAK_LOOKBACK, tx)).map((run) => run.status);
    const decision = decideDue({
      now,
      dueAt,
      catchUp: schedule.catchUp,
      overlap: schedule.overlap,
      pauseAfterFailures: schedule.pauseAfterFailures,
      previousActive: await this.previousActive(tx, schedule.id),
      failureStreak: failureStreak(statuses),
    });
    const next = nextScheduleRun(schedule.trigger, schedule.timezone, now, dueAt);
    switch (decision.action) {
      case "wait":
        if (schedule.lastSkipReason !== decision.reason) {
          await tx.update(projectSchedules).set({ lastSkipReason: decision.reason }).where(eq(projectSchedules.id, schedule.id));
          return { projectId: schedule.projectId, messages: [] };
        }
        return undefined;
      case "skip":
        await tx.update(projectSchedules).set({ nextRunAt: next, lastSkipReason: decision.reason }).where(eq(projectSchedules.id, schedule.id));
        return { projectId: schedule.projectId, messages: [] };
      case "pause": {
        await tx.update(projectSchedules).set({ enabled: false, pausedReason: "failures", nextRunAt: null }).where(eq(projectSchedules.id, schedule.id));
        const note = await this.chat.insert(tx, {
          projectId: schedule.projectId,
          threadId: null,
          chatId: null,
          kind: "system",
          body: `The schedule "${schedule.title}" was paused after ${String(decision.failures)} failed runs in a row. Check the last runs and switch it on again under Settings → Schedules.`,
        });
        return { projectId: schedule.projectId, messages: [note] };
      }
      case "start": {
        const started = await this.startRun(tx, schedule, null, "scheduled");
        if (started === undefined) {
          await tx.update(projectSchedules).set({ enabled: false, pausedReason: "target_missing", nextRunAt: null }).where(eq(projectSchedules.id, schedule.id));
          const note = await this.chat.insert(tx, {
            projectId: schedule.projectId,
            threadId: null,
            chatId: null,
            kind: "system",
            body: `The schedule "${schedule.title}" was paused: its target @${schedule.target} no longer exists in the project.`,
          });
          return { projectId: schedule.projectId, messages: [note] };
        }
        await tx.update(projectSchedules).set({ nextRunAt: next, lastRunAt: now, lastSkipReason: null }).where(eq(projectSchedules.id, schedule.id));
        return started;
      }
    }
  }

  /** Creates the job of a run with its thread in the main chat; `undefined` if the target no longer exists. */
  private async startRun(tx: Transaction, schedule: ProjectScheduleRow, userId: string | null, how: "scheduled" | "manual"): Promise<TickEffect | undefined> {
    const target = await resolveTarget(tx, schedule.projectId, schedule.target);
    if (target === undefined) {
      return undefined;
    }
    const root = await this.chat.insert(tx, {
      projectId: schedule.projectId,
      threadId: null,
      chatId: null,
      kind: "system",
      body: how === "manual" ? `Schedule "${schedule.title}" started by hand for @${target.agent.handle}.` : `Schedule "${schedule.title}" for @${target.agent.handle}.`,
    });
    const job = await this.jobs.insertJob(tx, {
      projectId: schedule.projectId,
      agent: target.agent,
      team: target.team,
      instruction: `${schedule.instruction}\n\n(Schedule "${schedule.title}", ${describeTrigger(schedule.trigger, schedule.timezone)}: hello-orca started this task automatically.)`,
      repositoryAliases: await this.jobs.repositoryAliasesFor(tx, schedule.projectId, target.agent),
      createdByUserId: userId ?? schedule.createdByUserId,
      threadRoot: root,
      scheduleId: schedule.id,
    });
    return { projectId: schedule.projectId, messages: [root], job };
  }

  // ------------------------------------------------------------------ Helpers

  private async announce(effects: readonly TickEffect[]): Promise<void> {
    for (const effect of effects) {
      await this.chat.announce(effect.messages);
      if (effect.job !== undefined) {
        await this.jobs.announce(effect.projectId, effect.job.id);
        await this.scheduler.schedule(effect.projectId);
      }
      await this.changed(effect.projectId);
    }
  }

  private async changed(projectId: string): Promise<void> {
    await this.pubsub.publish({ type: "schedulesChanged", projectId });
  }

  private async insert(tx: Transaction, projectId: string, input: ScheduleInput, creator: { readonly userId: string | null; readonly coordinator: boolean }): Promise<ProjectScheduleRow> {
    const now = new Date();
    const [row] = await tx
      .insert(projectSchedules)
      .values({
        projectId,
        title: input.title,
        instruction: input.instruction,
        target: input.target,
        trigger: input.trigger,
        timezone: input.timezone,
        enabled: input.enabled,
        overlap: input.overlap,
        catchUp: input.catchUp,
        pauseAfterFailures: input.pauseAfterFailures,
        nextRunAt: input.enabled ? nextScheduleRun(input.trigger, input.timezone, now, null) : null,
        createdByUserId: creator.userId,
        createdByCoordinator: creator.coordinator,
        failuresSince: now,
      })
      .returning();
    if (row === undefined) {
      throw new Error("Schedule not created.");
    }
    return row;
  }

  /**
   * Stores a change. A new trigger or switching on plans the next time anew and starts the failure count from
   * zero; otherwise the planned time stays.
   */
  private async write(tx: Transaction, current: ProjectScheduleRow, input: ScheduleInput, now: Date): Promise<ProjectScheduleRow> {
    const timing = JSON.stringify(current.trigger) !== JSON.stringify(input.trigger) || current.timezone !== input.timezone;
    const switchedOn = input.enabled && !current.enabled;
    const nextRunAt = !input.enabled ? null : timing || switchedOn || current.nextRunAt === null ? nextScheduleRun(input.trigger, input.timezone, now, null) : current.nextRunAt;
    const [row] = await tx
      .update(projectSchedules)
      .set({
        title: input.title,
        instruction: input.instruction,
        target: input.target,
        trigger: input.trigger,
        timezone: input.timezone,
        enabled: input.enabled,
        overlap: input.overlap,
        catchUp: input.catchUp,
        pauseAfterFailures: input.pauseAfterFailures,
        nextRunAt,
        pausedReason: input.enabled ? null : current.pausedReason,
        ...(switchedOn ? { failuresSince: now, lastSkipReason: null } : {}),
        updatedAt: now,
      })
      .where(eq(projectSchedules.id, current.id))
      .returning();
    if (row === undefined) {
      throw new NotFoundException("Schedule not found.");
    }
    return row;
  }

  private async checkTarget(tx: Transaction, projectId: string, target: string): Promise<void> {
    if ((await resolveTarget(tx, projectId, target)) === undefined) {
      throw new BadRequestException(`The target @${target} does not exist in the project (or the team has no agent).`);
    }
  }

  private async checkCount(tx: Transaction, projectId: string): Promise<void> {
    if (!(await this.hasRoom(tx, projectId))) {
      throw new BadRequestException(`A project has at most ${String(SCHEDULES_MAX_PER_PROJECT)} schedules.`);
    }
  }

  private async hasRoom(tx: Transaction, projectId: string): Promise<boolean> {
    const [row] = await tx.select({ value: count() }).from(projectSchedules).where(eq(projectSchedules.projectId, projectId));
    return (row?.value ?? 0) < SCHEDULES_MAX_PER_PROJECT;
  }

  private async findSchedule(tx: Database | Transaction, projectId: string, scheduleId: string): Promise<ProjectScheduleRow | undefined> {
    const [row] = await tx
      .select()
      .from(projectSchedules)
      .where(and(eq(projectSchedules.id, scheduleId), eq(projectSchedules.projectId, projectId)))
      .limit(1);
    return row;
  }

  private async requireSchedule(tx: Transaction, projectId: string, scheduleId: string, lock = false): Promise<ProjectScheduleRow> {
    if (lock) {
      await tx.execute(sql`select id from ${projectSchedules} where id = ${scheduleId} for update`);
    }
    const row = await this.findSchedule(tx, projectId, scheduleId);
    if (row === undefined) {
      throw new NotFoundException("Schedule not found.");
    }
    return row;
  }

  private async previousActive(tx: Database | Transaction, scheduleId: string): Promise<boolean> {
    const runs = await this.runs(scheduleId, null, 3, tx);
    return runs.some((run) => ACTIVE_JOB_STATUSES.includes(run.status));
  }

  /** The newest runs of a schedule (newest attempt per job number). */
  private async runs(scheduleId: string, since: Date | null, limit: number, executor: Database | Transaction = this.db): Promise<ScheduleRun[]> {
    const rows = await executor.execute(runStatusesSql(scheduleId, since, limit));
    return rows.map((raw) => {
      const row = RunRow.parse(raw);
      return { jobId: row.id, number: row.number, status: row.status, threadRootMessageId: row.thread_root_message_id, createdAt: toIso(new Date(row.created_at)) };
    });
  }

  private async view(scheduleId: string): Promise<Schedule> {
    const [row] = await this.db
      .select({ schedule: projectSchedules, creatorName: users.displayName })
      .from(projectSchedules)
      .leftJoin(users, eq(users.id, projectSchedules.createdByUserId))
      .where(eq(projectSchedules.id, scheduleId))
      .limit(1);
    if (row === undefined) {
      throw new NotFoundException("Schedule not found.");
    }
    return this.toSchedule(row.schedule, row.creatorName);
  }

  private async toSchedule(row: ProjectScheduleRow, creatorName: string | null): Promise<Schedule> {
    const recent = await this.runs(row.id, null, 1);
    const streak = failureStreak((await this.runs(row.id, row.failuresSince, STREAK_LOOKBACK)).map((run) => run.status));
    return {
      id: row.id,
      projectId: row.projectId,
      title: row.title,
      instruction: row.instruction,
      target: row.target,
      trigger: row.trigger,
      timezone: row.timezone,
      enabled: row.enabled,
      overlap: row.overlap,
      catchUp: row.catchUp,
      pauseAfterFailures: row.pauseAfterFailures,
      pausedReason: row.pausedReason,
      consecutiveFailures: streak,
      nextRunAt: row.nextRunAt === null ? null : toIso(row.nextRunAt),
      lastRunAt: row.lastRunAt === null ? null : toIso(row.lastRunAt),
      lastSkipReason: row.lastSkipReason,
      lastRun: recent[0] ?? null,
      createdBy: { kind: row.createdByCoordinator ? "coordinator" : "user", name: creatorName },
      createdAt: toIso(row.createdAt),
      updatedAt: toIso(row.updatedAt),
    };
  }
}

