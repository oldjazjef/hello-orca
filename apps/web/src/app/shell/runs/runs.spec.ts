import { DEFAULT_ATTENTION_SETTINGS } from "../../attention/attention-settings";
import { applyRunUpdate, compactDuration, runGroups } from "./runs";
import { sidebarJob, TEST_PROJECT_ID as PROJECT, testId } from "./runs-test-helpers";

const NOW = Date.parse("2026-12-16T10:30:00.000Z");
const names = new Map([[PROJECT, "Game"]]);

function grouped(jobs: Parameters<typeof runGroups>[0]) {
  const groups = runGroups(jobs, names, NOW);
  return Object.fromEntries(groups.map((group) => [group.key, group.items.map((item) => item.job.number)]));
}

describe("runGroups", () => {
  it("splits into Active, Inactive and Resolved as in Claude", () => {
    const jobs = [
      sidebarJob({ id: testId(1), number: 1 }),
      sidebarJob({ id: testId(2), number: 2, status: "waiting_for_input", createdAt: "2026-12-16T10:20:00.000Z" }),
      sidebarJob({ id: testId(3), number: 3, status: "queued", startedAt: null, createdAt: "2026-12-16T10:25:00.000Z" }),
      // Waiting for days: inactive.
      sidebarJob({ id: testId(4), number: 4, status: "queued", startedAt: null, createdAt: "2026-12-08T10:00:00.000Z" }),
      // Waits for a predecessor that is not done yet: inactive.
      sidebarJob({ id: testId(5), number: 5, status: "queued", startedAt: null, createdAt: "2026-12-16T10:29:00.000Z", dependsOnJobIds: [testId(4)] }),
      sidebarJob({ id: testId(6), number: 6, status: "succeeded", changeSetStatus: "open", finishedAt: "2026-12-16T09:00:00.000Z" }),
      sidebarJob({ id: testId(7), number: 7, status: "failed", error: "Timeout", finishedAt: "2026-12-16T08:00:00.000Z" }),
      sidebarJob({ id: testId(8), number: 8, status: "succeeded", changeSetStatus: "merged", finishedAt: "2026-12-16T07:00:00.000Z" }),
      sidebarJob({ id: testId(9), number: 9, status: "failed", closedAt: "2026-12-16T09:30:00.000Z", finishedAt: "2026-12-16T06:00:00.000Z" }),
      sidebarJob({ id: testId(10), number: 10, status: "cancelled", finishedAt: "2026-12-16T05:00:00.000Z" }),
    ];
    // Waiting on you first; Inactive and Resolved newest first.
    expect(grouped(jobs)).toEqual({ active: [2, 1, 3], inactive: [5, 6, 7, 4], resolved: [8, 9, 10] });
  });

  it("folds the sub-tasks of a work into one entry led by the step that needs you", () => {
    const work = sidebarJob({ id: testId(1), number: 1, coordinator: true, instruction: "Build the weather warning", status: "succeeded", finishedAt: "2026-12-16T10:10:00.000Z" });
    const code = sidebarJob({
      id: testId(2),
      number: 2,
      workJobId: testId(1),
      status: "succeeded",
      changeSetStatus: "open",
      pendingDecision: "approval",
      finishedAt: "2026-12-16T10:20:00.000Z",
      pullRequests: [{ number: 41, url: "https://github.com/o/r/pull/41", state: "open" }],
    });
    const check = sidebarJob({ id: testId(3), number: 3, workJobId: testId(1), status: "succeeded", finishedAt: "2026-12-16T10:25:00.000Z" });
    const other = sidebarJob({ id: testId(4), number: 4, status: "cancelled", finishedAt: "2026-12-16T09:00:00.000Z" });
    const groups = runGroups([work, code, check, other], names, NOW);
    const [active, , resolved] = groups;
    expect(active?.items).toHaveLength(1);
    const item = active?.items[0];
    // The entry names the work, but links to and shows the step that needs you.
    expect(item).toMatchObject({ title: "Build the weather warning", steps: 2, attention: true, badge: "Approval needed" });
    expect(item?.job.id).toBe(testId(2));
    expect(item?.meta).toContain("2 steps");
    expect(item?.pullRequests.map((pr) => pr.number)).toEqual([41]);
    expect(resolved?.items.map((entry) => entry.job.number)).toEqual([4]);
  });

  it("shows title, project and agent, status, time and hints", () => {
    const [active, inactive] = runGroups(
      [
        sidebarJob({ id: testId(1), number: 1, waitingForLogin: { hostId: testId(9), hostName: "Mini", provider: "claude" }, status: "queued" }),
        sidebarJob({ id: testId(2), number: 2, status: "succeeded", changeSetStatus: "open", finishedAt: "2026-12-15T10:30:00.000Z", pullRequests: [{ number: 67, url: "https://github.com/o/r/pull/67", state: "open" }] }),
      ],
      names,
      NOW,
    );
    expect(active?.items[0]).toMatchObject({ title: "Make the login nicer", meta: "Game · Coder #1", badge: "Sign-in needed", detail: "Mini is signed out", attention: true, time: "25 min" });
    expect(inactive?.items[0]).toMatchObject({ detail: "PR open, waiting for approval", time: "1 d ago", icon: "open" });
    expect(inactive?.items[0]?.pullRequests.map((pr) => pr.number)).toEqual([67]);
  });
});

describe("runGroups with decisions waiting on you", () => {
  const jobs = [
    sidebarJob({ id: testId(1), number: 1, status: "succeeded", changeSetStatus: "open", pendingDecision: "approval", finishedAt: "2026-12-16T09:00:00.000Z" }),
    sidebarJob({ id: testId(2), number: 2, status: "succeeded", changeSetStatus: "conflict", pendingDecision: "conflict", finishedAt: "2026-12-16T08:00:00.000Z" }),
    // Auto-merge still waits for checks: nothing to decide yet.
    sidebarJob({ id: testId(3), number: 3, status: "succeeded", changeSetStatus: "open", pendingDecision: null, finishedAt: "2026-12-16T07:00:00.000Z" }),
  ];

  it("puts change sets to approve and unhandled conflicts under Active, marked yellow", () => {
    const [active, inactive] = runGroups(jobs, names, NOW);
    expect(active?.items.map((item) => [item.job.number, item.badge, item.detail, item.icon, item.time])).toEqual([
      [1, "Approval needed", "Waiting for your approval to merge", "attention", "1 h ago"],
      [2, "Conflict", "Merge conflict: decide how to go on", "attention", "2 h ago"],
    ]);
    expect(inactive?.items.map((item) => [item.job.number, item.attention])).toEqual([[3, false]]);
  });

  it("leaves them under Inactive when switched off in the settings", () => {
    const settings = { ...DEFAULT_ATTENTION_SETTINGS, reasons: { ...DEFAULT_ATTENTION_SETTINGS.reasons, approval: false } };
    const groups = runGroups(jobs, names, NOW, settings);
    expect(Object.fromEntries(groups.map((group) => [group.key, group.items.map((item) => item.job.number)]))).toEqual({ active: [2], inactive: [1, 3], resolved: [] });
  });
});

describe("applyRunUpdate", () => {
  it("replaces jobs, keeps their pull requests and supersedes older attempts", () => {
    const pr = { number: 5, url: "https://github.com/o/r/pull/5", state: "open" as const };
    const first = sidebarJob({ id: testId(1), number: 1, pullRequests: [pr] });
    let list = applyRunUpdate([first], { ...first, status: "succeeded" });
    expect(list[0]).toMatchObject({ status: "succeeded", pullRequests: [pr] });
    const retry = sidebarJob({ id: testId(2), number: 1, attempt: 2, status: "queued" });
    list = applyRunUpdate(list, retry);
    expect(list.map((job) => job.id)).toEqual([testId(2)]);
    // A late event for the old attempt changes nothing anymore.
    expect(applyRunUpdate(list, first)).toBe(list);
  });
});

describe("compactDuration", () => {
  it("rounds to minutes, hours and days", () => {
    expect(compactDuration(20_000)).toBe("< 1 min");
    expect(compactDuration(4 * 60_000)).toBe("4 min");
    expect(compactDuration(3 * 3_600_000 + 5 * 60_000)).toBe("3 h");
    expect(compactDuration(192 * 3_600_000)).toBe("8 d");
  });
});
