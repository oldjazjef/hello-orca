import type { Job } from "@orca/protocol";
import { waitingItems } from "./waiting-bar";

const ROOT_ID = "9a8b7c6d-1111-4222-8333-444455556666";
const JOB_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function job(overrides: Partial<Job>): Job {
  return {
    id: JOB_ID,
    projectId: "5b0f7a0e-8f0e-4c53-8f6d-1d2e3f4a5b6c",
    number: 3,
    agentId: null,
    agentHandle: "koordinator",
    agentName: "Coordinator",
    teamId: null,
    teamName: "Coordination",
    model: null,
    effort: null,
    instruction: "Make the login prettier",
    repositoryAliases: [],
    createdById: null,
    createdByName: null,
    priority: 0,
    status: "queued",
    runnerId: null,
    hostName: null,
    runnerOwnerName: null,
    queueReason: null,
    waitingForLogin: null,
    usageLimitUntil: null,
    error: null,
    threadRootMessageId: ROOT_ID,
    workJobId: null,
    workThreadId: ROOT_ID,
    branch: "orca/job-3",
    attempt: 1,
    retryOfJobId: null,
    requestedByJobId: null,
    coordinator: true,
    verify: null,
    chainHeld: false,
    activity: null,
    latestReply: null,
    changeSetStatus: null,
    pendingDecision: null,
    dependsOnJobIds: [],
    plannedByJobId: null,
    plan: null,
    schedule: null,
    reviewsJobId: null,
    closedAt: null,
    closeReason: null,
    flowArchivedAt: null,
    usage: null,
    createdAt: "2026-12-08T10:00:00.000Z",
    startedAt: null,
    finishedAt: null,
    ...overrides,
  };
}

describe("waitingItems (main chat bar «Waiting on you»)", () => {
  it("lists approvals, conflicts, questions and plans, newest first, with approve only for approvals", () => {
    const items = waitingItems([
      job({ id: "a1", number: 1, pendingDecision: "approval", status: "succeeded" }),
      job({ id: "a2", number: 2, status: "waiting_for_input" }),
      job({ id: "a3", number: 3, pendingDecision: "conflict", status: "succeeded" }),
      job({ id: "a4", number: 4, status: "running" }),
    ]);
    expect(items.map((item) => [item.job.number, item.tone, item.approve])).toEqual([
      [3, "danger", false],
      [2, "warning", false],
      [1, "purple", true],
    ]);
  });

  it("counts only the newest attempt and never closed jobs", () => {
    const items = waitingItems([
      job({ id: "old", number: 5, attempt: 1, pendingDecision: "approval" }),
      job({ id: "new", number: 5, attempt: 2, status: "running" }),
      job({ id: "closed", number: 6, pendingDecision: "approval", closedAt: "2026-12-06T10:00:00.000Z" }),
    ]);
    expect(items).toEqual([]);
  });
});
