import { describe, expect, it } from "vitest";
import { ago, effectiveJobLabel, type ProjectStatus, projectStatusText, type StatusJob } from "../src/plans/project-status.js";

const now = new Date("2026-12-08T12:00:00Z");

function job(overrides: Partial<StatusJob>): StatusJob {
  return {
    number: 1,
    agentHandle: "coder",
    coordinator: false,
    status: "succeeded",
    instruction: "Build X",
    queueReason: null,
    activity: null,
    error: null,
    createdAt: new Date("2026-12-08T11:00:00Z"),
    finishedAt: new Date("2026-12-08T11:50:00Z"),
    retriedBy: null,
    closed: null,
    changeSet: null,
    pullRequests: [],
    ...overrides,
  };
}

function status(jobs: StatusJob[], overrides: Partial<ProjectStatus> = {}): ProjectStatus {
  return { now, totals: { succeeded: jobs.length }, jobs, omittedJobs: 0, plans: [], schedules: [], coordinatorMayManageSchedules: false, ...overrides };
}

describe("Project status for the coordinator", () => {
  it("names relative times", () => {
    expect(ago(new Date("2026-12-08T11:59:50Z"), now)).toBe("just now");
    expect(ago(new Date("2026-12-08T11:48:00Z"), now)).toBe("12 min ago");
    expect(ago(new Date("2026-12-08T09:00:00Z"), now)).toBe("3 h ago");
    expect(ago(new Date("2026-12-05T12:00:00Z"), now)).toBe("3 days ago");
  });

  it("shows conflict instead of \"succeeded\" and retried failures as handled", () => {
    expect(effectiveJobLabel({ status: "succeeded", changeSet: { status: "conflict", error: null }, retriedBy: null, closed: null })).toContain("Conflict");
    expect(effectiveJobLabel({ status: "succeeded", changeSet: { status: "merged", error: null }, retriedBy: null, closed: null })).toBe("succeeded");
    expect(effectiveJobLabel({ status: "failed", changeSet: null, retriedBy: 7, closed: null })).toBe("failed, retried as #7");
  });

  it("reports \"all done\" when nothing is open anymore", () => {
    const text = projectStatusText(status([job({ number: 2, changeSet: { status: "merged", error: null } }), job({ number: 1, status: "failed", retriedBy: 2 })]));
    expect(text).toContain("Data conclusion: no job is running or waiting");
  });

  it("lists open jobs, PRs with checks and open plans", () => {
    const text = projectStatusText(
      status(
        [
          job({ number: 4, status: "running", finishedAt: null, activity: "Reads login.ts" }),
          job({
            number: 3,
            changeSet: { status: "open", error: null },
            pullRequests: [{ alias: "web", number: 12, url: "https://github.com/o/web/pull/12", state: "open", checks: "passing", pushed: true, commitCount: 2 }],
          }),
        ],
        { plans: [{ summary: "Build the menu", status: "executing", coordinatorJobNumber: 2, createdAt: new Date("2026-12-08T11:00:00Z"), closed: null, tasks: [{ key: "a", target: "coder", job: { number: 3, status: "succeeded" } }, { key: "b", target: "coder", job: { number: 4, status: "running" } }] }] },
      ),
    );
    expect(text).toContain("#4 @coder: running – now: Reads login.ts");
    expect(text).toContain("PR web#12 (open, checks green) https://github.com/o/web/pull/12");
    expect(text).toContain("Change set: waiting for approval");
    expect(text).toContain("Plan \"Build the menu\" (coordinator job #2, 1 h ago): running, 1 of 2 subtasks done (a #3 succeeded, b #4 running)");
    expect(text).toContain("still open are #4, #3; open plans: \"Build the menu\" (running).");
  });

  it("no longer counts jobs and plans closed by the coordinator as open", () => {
    const text = projectStatusText(
      status(
        [
          job({ number: 31, changeSet: { status: "conflict", error: null }, closed: { reason: "Conflict with #34 resolved, PR #117 merged." } }),
          job({ number: 26, status: "failed", closed: { reason: "Replaced by #27." } }),
          job({ number: 24, status: "cancelled", closed: { reason: "Images came with #38." } }),
        ],
        { plans: [{ summary: "Embed images", status: "done", coordinatorJobNumber: 16, createdAt: new Date("2026-12-08T11:00:00Z"), closed: { reason: "Done another way." }, tasks: [] }] },
      ),
    );
    expect(text).toContain("#26 @coder: closed (was failed): Replaced by #27.");
    expect(text).toContain("#31 @coder: closed (was succeeded): Conflict with #34 resolved, PR #117 merged.");
    expect(text).toContain("0 failed without a new attempt, 0 with a merge conflict");
    expect(text).toContain("Plan \"Embed images\" (coordinator job #16, 1 h ago): closed (Done another way.)");
    expect(text).toContain("Data conclusion: no job is running or waiting");
  });
});
