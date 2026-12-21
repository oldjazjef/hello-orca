import type { SidebarJob } from "@orca/protocol";

export const TEST_PROJECT_ID = "5b0f7a0e-8f0e-4c53-8f6d-1d2e3f4a5b6c";

/** A running job for tests of the «Runs» sidebar. */
export function sidebarJob(overrides: Partial<SidebarJob>): SidebarJob {
  return {
    id: "6c1e2f3a-4b5c-4d6e-8f7a-8b9c0d1e2f3a",
    projectId: TEST_PROJECT_ID,
    number: 3,
    agentId: null,
    agentHandle: "coder",
    agentName: "Coder",
    teamId: null,
    teamName: "Code",
    model: null,
    effort: null,
    instruction: "@coder Make the login nicer",
    repositoryAliases: [],
    createdById: null,
    createdByName: null,
    priority: 0,
    status: "running",
    runnerId: null,
    hostName: "Mini",
    runnerOwnerName: null,
    queueReason: null,
    waitingForLogin: null,
    usageLimitUntil: null,
    error: null,
    threadRootMessageId: "7d2f3a4b-5c6d-4e7f-8a9b-0c1d2e3f4a5b",
    workJobId: null,
    workThreadId: "7d2f3a4b-5c6d-4e7f-8a9b-0c1d2e3f4a5b",
    branch: "orca/job-3",
    attempt: 1,
    retryOfJobId: null,
    requestedByJobId: null,
    coordinator: false,
    verify: null,
    chainHeld: false,
    activity: "Liest README.md",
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
    createdAt: "2026-12-16T10:00:00.000Z",
    startedAt: "2026-12-16T10:05:00.000Z",
    finishedAt: null,
    pullRequests: [],
    ...overrides,
  };
}

/** A sequential test ID (`00000000-0000-4000-8000-00000000000n`). */
export function testId(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}
