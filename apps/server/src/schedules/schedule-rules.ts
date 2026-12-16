import { ACTIVE_JOB_STATUSES, type JobStatus, SCHEDULE_CATCH_UP_GRACE_MS, type ScheduleCatchUp, type ScheduleOverlap, type ScheduleTrigger } from "@orca/protocol";

/** What the scheduler does with a schedule whose time has come. */
export type DueDecision =
  | { readonly action: "start" }
  /** Leave this run out and plan the next one. */
  | { readonly action: "skip"; readonly reason: string }
  /** Stay due and check again on the next tick (overlap `queue`). */
  | { readonly action: "wait"; readonly reason: string }
  /** Switch the schedule off: too many failed runs in a row. */
  | { readonly action: "pause"; readonly failures: number };

export interface DueFacts {
  readonly now: Date;
  /** The planned time that has come. */
  readonly dueAt: Date;
  readonly catchUp: ScheduleCatchUp;
  readonly overlap: ScheduleOverlap;
  readonly pauseAfterFailures: number;
  /** A run of this schedule is still queued or running. */
  readonly previousActive: boolean;
  /** Failed runs in a row (since switching on or the last change). */
  readonly failureStreak: number;
}

/**
 * The decision for a due run, in this order: too many failures pause; a run that was missed by far (server down) is
 * caught up once or skipped; a still busy previous run leads to skip, wait or a parallel start.
 */
export function decideDue(facts: DueFacts): DueDecision {
  if (facts.pauseAfterFailures > 0 && facts.failureStreak >= facts.pauseAfterFailures) {
    return { action: "pause", failures: facts.failureStreak };
  }
  const late = facts.now.getTime() - facts.dueAt.getTime();
  if (late > SCHEDULE_CATCH_UP_GRACE_MS && facts.catchUp === "skip") {
    return { action: "skip", reason: "missed" };
  }
  if (facts.previousActive) {
    switch (facts.overlap) {
      case "skip":
        return { action: "skip", reason: "previous_running" };
      case "queue":
        return { action: "wait", reason: "waiting_for_previous" };
      case "parallel":
        return { action: "start" };
    }
  }
  return { action: "start" };
}

/**
 * Failed runs in a row from the newest run backwards. Runs that are still active at the top do not count yet; a
 * succeeded or cancelled run ends the streak.
 */
export function failureStreak(statusesNewestFirst: readonly JobStatus[]): number {
  let streak = 0;
  for (const status of statusesNewestFirst) {
    if (ACTIVE_JOB_STATUSES.includes(status)) {
      if (streak === 0) {
        continue;
      }
      break;
    }
    if (status !== "failed") {
      break;
    }
    streak += 1;
  }
  return streak;
}

/** Short English description of a trigger for chat notes and the coordinator. */
export function describeTrigger(trigger: ScheduleTrigger, timezone: string): string {
  if (trigger.kind === "interval") {
    return trigger.minutes % 60 === 0 ? `every ${String(trigger.minutes / 60)} h` : `every ${String(trigger.minutes)} min`;
  }
  return `cron "${trigger.expression}" (${timezone})`;
}
