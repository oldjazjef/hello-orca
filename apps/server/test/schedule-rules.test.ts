import { cronProblem, nextScheduleRun, nextScheduleRuns, SaveScheduleInput, ScheduleInput } from "@orca/protocol";
import { describe, expect, it } from "vitest";
import { decideDue, describeTrigger, failureStreak } from "../src/schedules/schedule-rules.js";

describe("Schedule triggers", () => {
  it("accepts five-field cron expressions and rejects invalid or too frequent ones", () => {
    expect(cronProblem("0 3 * * *")).toBeUndefined();
    expect(cronProblem("*/15 * * * 1-5")).toBeUndefined();
    expect(cronProblem("* * * * *")).toMatch(/5 minutes/);
    expect(cronProblem("0,2 * * * *")).toMatch(/5 minutes/);
    expect(cronProblem("0 3 * * * *")).toBeDefined();
    expect(cronProblem("nonsense")).toBeDefined();
  });

  it("computes cron times in the schedule's time zone, across daylight saving time", () => {
    const winter = nextScheduleRun({ kind: "cron", expression: "0 3 * * *" }, "Europe/Zurich", new Date("2026-12-16T21:00:00Z"));
    expect(winter?.toISOString()).toBe("2026-12-17T02:00:00.000Z");
    const summer = nextScheduleRun({ kind: "cron", expression: "0 3 * * *" }, "Europe/Zurich", new Date("2026-07-01T12:00:00Z"));
    expect(summer?.toISOString()).toBe("2026-07-02T01:00:00.000Z");
    const weekdays = nextScheduleRuns({ kind: "cron", expression: "30 7 * * 1-5" }, "UTC", new Date("2026-12-18T08:00:00Z"), 2).map((run) => run.toISOString());
    expect(weekdays).toEqual(["2026-12-21T07:30:00.000Z", "2026-12-22T07:30:00.000Z"]);
  });

  it("keeps the rhythm of intervals from the last planned time", () => {
    const trigger = { kind: "interval", minutes: 60 } as const;
    expect(nextScheduleRun(trigger, "UTC", new Date("2026-12-16T21:10:00Z"), new Date("2026-12-16T21:00:00Z"))?.toISOString()).toBe("2026-12-16T22:00:00.000Z");
    // Several missed intervals become one: the next time after now.
    expect(nextScheduleRun(trigger, "UTC", new Date("2026-12-16T21:10:00Z"), new Date("2026-12-16T15:00:00Z"))?.toISOString()).toBe("2026-12-16T22:00:00.000Z");
    expect(nextScheduleRun(trigger, "UTC", new Date("2026-12-16T21:10:00Z"))?.toISOString()).toBe("2026-12-16T22:10:00.000Z");
  });

  it("validates the input with safe defaults", () => {
    const parsed = ScheduleInput.parse({ title: "T", instruction: "Do it", target: "Dev", trigger: { kind: "interval", minutes: 30 } });
    expect(parsed).toMatchObject({ target: "dev", timezone: "Europe/Zurich", enabled: true, overlap: "skip", catchUp: "once", pauseAfterFailures: 3 });
    expect(ScheduleInput.safeParse({ ...parsed, pauseAfterFailures: 11 }).success).toBe(false);
    expect(SaveScheduleInput.safeParse({ title: "T", instruction: "x", target: "dev" }).success).toBe(false);
    expect(SaveScheduleInput.safeParse({ title: "T", instruction: "x", target: "dev", cron: "0 3 * * *", everyMinutes: 60 }).success).toBe(false);
    expect(SaveScheduleInput.safeParse({ title: "T", instruction: "x", target: "dev", everyMinutes: 60 }).success).toBe(true);
  });
});

describe("Decision for a due run", () => {
  const now = new Date("2026-12-16T03:00:30Z");
  const base = { now, dueAt: new Date("2026-12-16T03:00:00Z"), catchUp: "once", overlap: "skip", pauseAfterFailures: 3, previousActive: false, failureStreak: 0 } as const;

  it("starts normally", () => {
    expect(decideDue(base)).toEqual({ action: "start" });
  });

  it("handles a busy previous run per overlap setting", () => {
    expect(decideDue({ ...base, previousActive: true })).toEqual({ action: "skip", reason: "previous_running" });
    expect(decideDue({ ...base, previousActive: true, overlap: "queue" })).toEqual({ action: "wait", reason: "waiting_for_previous" });
    expect(decideDue({ ...base, previousActive: true, overlap: "parallel" })).toEqual({ action: "start" });
  });

  it("catches up a run missed by far once or skips it", () => {
    const late = { ...base, now: new Date("2026-12-16T05:00:00Z") };
    expect(decideDue(late)).toEqual({ action: "start" });
    expect(decideDue({ ...late, catchUp: "skip" })).toEqual({ action: "skip", reason: "missed" });
    // A few minutes late is not missed.
    expect(decideDue({ ...base, now: new Date("2026-12-16T03:04:00Z"), catchUp: "skip" })).toEqual({ action: "start" });
  });

  it("pauses after too many failures, never with 0", () => {
    expect(decideDue({ ...base, failureStreak: 3 })).toEqual({ action: "pause", failures: 3 });
    expect(decideDue({ ...base, failureStreak: 9, pauseAfterFailures: 0 })).toEqual({ action: "start" });
  });

  it("counts failures in a row, ignoring a run that is still active", () => {
    expect(failureStreak(["failed", "failed", "succeeded", "failed"])).toBe(2);
    expect(failureStreak(["running", "failed", "failed"])).toBe(2);
    expect(failureStreak(["cancelled", "failed"])).toBe(0);
    expect(failureStreak([])).toBe(0);
  });

  it("describes the trigger for chat notes", () => {
    expect(describeTrigger({ kind: "interval", minutes: 120 }, "UTC")).toBe("every 2 h");
    expect(describeTrigger({ kind: "interval", minutes: 45 }, "UTC")).toBe("every 45 min");
    expect(describeTrigger({ kind: "cron", expression: "0 3 * * *" }, "Europe/Zurich")).toBe('cron "0 3 * * *" (Europe/Zurich)');
  });
});
