import { Cron } from "croner";
import { z } from "zod";
import { JobStatus } from "./host.js";
import { HANDLE_PATTERN, IsoTimestamp } from "./workspaces.js";

// Schedules: recurring jobs per project (e.g. "every night check the dependencies"). hello-orca starts the task at the
// configured times as if someone had written it in the chat, and shows it in the jobs flow and the Runs sidebar.

/** At most this many schedules per project. */
export const SCHEDULES_MAX_PER_PROJECT = 25;
/** Two runs of one schedule are at least this far apart (cron and interval); protects against runaway costs. */
export const SCHEDULE_MIN_GAP_MINUTES = 5;
/** Longest interval: 31 days. Anything rarer is a cron expression (e.g. once a quarter). */
export const SCHEDULE_MAX_INTERVAL_MINUTES = 31 * 24 * 60;
/** How many failed runs in a row at most pause a schedule (0 = never pause). */
export const SCHEDULE_PAUSE_AFTER_FAILURES_MAX = 10;
/** Default time zone of new schedules when the browser does not provide one. */
export const SCHEDULE_DEFAULT_TIMEZONE = "Europe/Zurich";
/**
 * A run counts as missed (server down, host overloaded) when its time is more than this far in the past. Within this
 * window it simply starts a little late.
 */
export const SCHEDULE_CATCH_UP_GRACE_MS = 5 * 60 * 1000;

/** Whether `zone` is a known IANA time zone name. */
export function isTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** A cron expression with five fields (minute hour day-of-month month day-of-week), as in crontab. */
function cronOf(expression: string, timezone?: string): Cron {
  // `domAndDow: false` keeps the crontab rule: day of month OR day of week if both are restricted.
  return new Cron(expression, { mode: "5-part", paused: true, domAndDow: false, ...(timezone === undefined ? {} : { timezone }) });
}

/** Error text for an invalid cron expression; `undefined` if it is valid and not too frequent. */
export function cronProblem(expression: string): string | undefined {
  let cron: Cron;
  try {
    cron = cronOf(expression.trim());
  } catch (error: unknown) {
    return `Invalid cron expression: ${error instanceof Error ? error.message : String(error)}`;
  }
  // Check the gap over a few runs: "*/2 * * * *" or "0,1 * * * *" would start too often.
  const runs = cron.nextRuns(12, new Date(Date.UTC(2026, 0, 5, 0, 0)));
  if (runs.length === 0) {
    return "The cron expression never fires.";
  }
  for (let index = 1; index < runs.length; index += 1) {
    const current = runs[index];
    const previous = runs[index - 1];
    if (current !== undefined && previous !== undefined && current.getTime() - previous.getTime() < SCHEDULE_MIN_GAP_MINUTES * 60_000) {
      return `Runs must be at least ${String(SCHEDULE_MIN_GAP_MINUTES)} minutes apart.`;
    }
  }
  return undefined;
}

/**
 * When a schedule fires: a cron expression (five fields, in the schedule's time zone) or a fixed interval in minutes.
 * The web UI offers "hourly", "daily", "weekdays" and "weekly" as presets that produce a cron expression.
 */
export const ScheduleTrigger = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("cron"),
    expression: z
      .string()
      .trim()
      .min(9, { error: "The cron expression is too short (five fields: minute hour day month weekday)." })
      .max(120)
      .superRefine((expression, context) => {
        const problem = cronProblem(expression);
        if (problem !== undefined) {
          context.addIssue({ code: "custom", message: problem });
        }
      }),
  }),
  z.object({
    kind: z.literal("interval"),
    minutes: z
      .number()
      .int()
      .min(SCHEDULE_MIN_GAP_MINUTES, { error: `At least every ${String(SCHEDULE_MIN_GAP_MINUTES)} minutes.` })
      .max(SCHEDULE_MAX_INTERVAL_MINUTES, { error: "At most every 31 days; use a cron expression for rarer runs." }),
  }),
]);
export type ScheduleTrigger = z.infer<typeof ScheduleTrigger>;

/**
 * What happens when a run is due while the previous run of the same schedule is still queued or running:
 * `skip` leaves this run out, `queue` starts it as soon as the previous one has finished (several missed runs
 * become one), `parallel` starts it anyway.
 */
export const ScheduleOverlap = z.enum(["skip", "queue", "parallel"]);
export type ScheduleOverlap = z.infer<typeof ScheduleOverlap>;

/**
 * Runs missed while the server was down: `once` starts one run as soon as the server is back (several missed runs
 * become one), `skip` waits for the next regular time.
 */
export const ScheduleCatchUp = z.enum(["once", "skip"]);
export type ScheduleCatchUp = z.infer<typeof ScheduleCatchUp>;

/** Why a schedule was switched off automatically; `null` if it is on or a human switched it off. */
export const SchedulePausedReason = z.enum(["failures", "target_missing"]);
export type SchedulePausedReason = z.infer<typeof SchedulePausedReason>;

/** Create or change a schedule (`POST …/schedules`, `PUT …/schedules/:id`). */
export const ScheduleInput = z.object({
  title: z.string().trim().min(1, { error: "The title is missing." }).max(120),
  /** Task for the agent, like a message in the chat. */
  instruction: z.string().trim().min(1, { error: "The task is missing." }).max(4000),
  /** Handle of an agent or team of the project, without `@`. */
  target: z.string().trim().toLowerCase().regex(HANDLE_PATTERN, { error: "Invalid handle." }),
  trigger: ScheduleTrigger,
  timezone: z.string().trim().max(60).refine(isTimeZone, { error: "Unknown time zone." }).default(SCHEDULE_DEFAULT_TIMEZONE),
  enabled: z.boolean().default(true),
  overlap: ScheduleOverlap.default("skip"),
  catchUp: ScheduleCatchUp.default("once"),
  /** After this many failed runs in a row the schedule pauses itself (0 = never). */
  pauseAfterFailures: z.number().int().min(0).max(SCHEDULE_PAUSE_AFTER_FAILURES_MAX).default(3),
});
export type ScheduleInput = z.output<typeof ScheduleInput>;
export type ScheduleInputFields = z.input<typeof ScheduleInput>;

/** The last run of a schedule, for the settings, the jobs flow and the sidebar. */
export const ScheduleRun = z.object({
  jobId: z.uuid(),
  number: z.number().int().min(1),
  // Lazy: host.ts → agent.ts → schedules.ts would otherwise read JobStatus before it exists.
  status: z.lazy(() => JobStatus),
  threadRootMessageId: z.uuid(),
  createdAt: IsoTimestamp,
});
export type ScheduleRun = z.infer<typeof ScheduleRun>;

export const Schedule = z.object({
  id: z.uuid(),
  projectId: z.uuid(),
  title: z.string(),
  instruction: z.string(),
  target: z.string(),
  trigger: ScheduleTrigger,
  timezone: z.string(),
  enabled: z.boolean(),
  overlap: ScheduleOverlap,
  catchUp: ScheduleCatchUp,
  pauseAfterFailures: z.number().int().min(0),
  pausedReason: SchedulePausedReason.nullable(),
  /** Failed runs in a row since the schedule was last switched on or changed. */
  consecutiveFailures: z.number().int().min(0),
  /** Next planned start; `null` if the schedule is off. */
  nextRunAt: IsoTimestamp.nullable(),
  lastRunAt: IsoTimestamp.nullable(),
  /** Why the last due run did not start (e.g. the previous run was still busy); `null` if it started. */
  lastSkipReason: z.string().nullable(),
  lastRun: ScheduleRun.nullable(),
  /** Who created it: a human (name) or the coordinator. */
  createdBy: z.object({ kind: z.enum(["user", "coordinator"]), name: z.string().nullable() }),
  createdAt: IsoTimestamp,
  updatedAt: IsoTimestamp,
});
export type Schedule = z.infer<typeof Schedule>;

/** Project settings for schedules. */
export const ScheduleSettings = z.object({
  /** The coordinator may create, change and delete schedules with `save_schedule`/`delete_schedule`. */
  coordinatorMayManage: z.boolean(),
});
export type ScheduleSettings = z.infer<typeof ScheduleSettings>;

export const ScheduleListResponse = z.object({ schedules: z.array(Schedule), settings: ScheduleSettings });
export type ScheduleListResponse = z.infer<typeof ScheduleListResponse>;

/** A schedule for the "Runs" sidebar (`GET /api/workspaces/:id/sidebar-schedules`): only switched-on ones. */
export const SidebarSchedule = z.object({
  id: z.uuid(),
  projectId: z.uuid(),
  title: z.string(),
  target: z.string(),
  trigger: ScheduleTrigger,
  timezone: z.string(),
  nextRunAt: IsoTimestamp.nullable(),
  lastRun: ScheduleRun.nullable(),
});
export type SidebarSchedule = z.infer<typeof SidebarSchedule>;

export const SidebarScheduleListResponse = z.object({ schedules: z.array(SidebarSchedule) });
export type SidebarScheduleListResponse = z.infer<typeof SidebarScheduleListResponse>;

/**
 * The next start after `after`. Cron: the next time that matches in the time zone. Interval: `anchor` (the last
 * planned start) plus multiples of the interval, the first one after `after`; without an anchor `after` plus the
 * interval.
 */
export function nextScheduleRun(trigger: ScheduleTrigger, timezone: string, after: Date, anchor?: Date | null): Date | null {
  if (trigger.kind === "cron") {
    try {
      return cronOf(trigger.expression, timezone).nextRun(after);
    } catch {
      return null;
    }
  }
  const step = trigger.minutes * 60_000;
  if (anchor === undefined || anchor === null || anchor.getTime() > after.getTime() + step) {
    return new Date(after.getTime() + step);
  }
  const passed = Math.floor((after.getTime() - anchor.getTime()) / step) + 1;
  return new Date(anchor.getTime() + Math.max(1, passed) * step);
}

/** The next `count` starts from `after` (preview in the editor). */
export function nextScheduleRuns(trigger: ScheduleTrigger, timezone: string, after: Date, count: number): Date[] {
  const runs: Date[] = [];
  let cursor = after;
  let anchor: Date | null = null;
  for (let index = 0; index < count; index += 1) {
    const next = nextScheduleRun(trigger, timezone, cursor, anchor);
    if (next === null) {
      break;
    }
    runs.push(next);
    cursor = next;
    anchor = next;
  }
  return runs;
}

// ---------------------------------------------------------------- Coordinator tools

/**
 * Input of `save_schedule`: the coordinator creates a schedule (without `id`) or changes one (with `id`). Only allowed
 * if the project allows it (Settings → Schedules). Exactly one of `cron` and `everyMinutes`.
 */
export const SaveScheduleFields = z.object({
  id: z.uuid().optional(),
  title: z.string().trim().min(1).max(120),
  instruction: z.string().trim().min(1).max(4000),
  target: z.string().trim().toLowerCase().regex(HANDLE_PATTERN, { error: "Invalid handle." }),
  /** Five-field cron expression in `timezone`, e.g. "0 3 * * *" for 03:00 every day. */
  cron: z.string().trim().max(120).optional(),
  /** Alternative to `cron`: every n minutes. */
  everyMinutes: z.number().int().min(SCHEDULE_MIN_GAP_MINUTES).max(SCHEDULE_MAX_INTERVAL_MINUTES).optional(),
  timezone: z.string().trim().max(60).optional(),
  enabled: z.boolean().optional(),
  overlap: ScheduleOverlap.optional(),
});

export const SaveScheduleInput = SaveScheduleFields.refine((input) => (input.cron === undefined) !== (input.everyMinutes === undefined), { error: "Give exactly one of cron and everyMinutes." });
export type SaveScheduleInput = z.output<typeof SaveScheduleInput>;

export const SaveScheduleResult = z.object({
  tool: z.literal("save_schedule"),
  scheduleId: z.uuid(),
  created: z.boolean(),
  nextRunAt: IsoTimestamp.nullable(),
});
export type SaveScheduleResult = z.infer<typeof SaveScheduleResult>;

/** Input of `delete_schedule`. */
export const DeleteScheduleInput = z.object({ id: z.uuid() });
export type DeleteScheduleInput = z.output<typeof DeleteScheduleInput>;

export const DeleteScheduleResult = z.object({ tool: z.literal("delete_schedule"), scheduleId: z.uuid() });
export type DeleteScheduleResult = z.infer<typeof DeleteScheduleResult>;

/** The trigger of a `save_schedule` call. */
export function triggerOfSaveInput(input: Pick<SaveScheduleInput, "cron" | "everyMinutes">): ScheduleTrigger {
  return input.cron !== undefined ? { kind: "cron", expression: input.cron } : { kind: "interval", minutes: input.everyMinutes ?? SCHEDULE_MIN_GAP_MINUTES };
}
