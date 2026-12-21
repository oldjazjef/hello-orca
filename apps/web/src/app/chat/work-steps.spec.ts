import type { Job } from "@orca/protocol";
import { proposedPlanId, workState, workSteps } from "./work-steps";

const ROOT_ID = "9a8b7c6d-1111-4222-8333-444455556666";
const JOB_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PLAN_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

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


const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

describe("Steps of a work", () => {
  const work = job({ status: "succeeded" });
  const step = (n: number, overrides: Partial<Job>): Job => job({ id: id(n), number: n, workJobId: JOB_ID, coordinator: false, threadRootMessageId: id(100 + n), ...overrides });

  it("lists the work's sub-tasks by number, without other jobs", () => {
    const subTasks = new Map([[JOB_ID, [step(5, {}), step(4, {})]]]);
    expect(workSteps(work, subTasks).map((job) => job.number)).toEqual([4, 5]);
    expect(workSteps(step(4, {}), subTasks)).toEqual([]);
  });

  it("finds the plan that waits for approval, the work's own or a sub-task's", () => {
    expect(proposedPlanId(job({ plan: { id: PLAN_ID, status: "proposed" } }), [])).toBe(PLAN_ID);
    expect(proposedPlanId(work, [step(4, { coordinator: true, plan: { id: PLAN_ID, status: "proposed" } })])).toBe(PLAN_ID);
    expect(proposedPlanId(job({ plan: { id: PLAN_ID, status: "executing" } }), [])).toBeNull();
  });

  it("shows «Waiting on you» while a step needs you and «Running» while a step works", () => {
    expect(workState(work, [step(4, { status: "succeeded", pendingDecision: "approval" })])?.label).toBe("Waiting on you");
    expect(workState(work, [step(4, { status: "waiting_for_input" })])?.label).toBe("Waiting on you");
    expect(workState(work, [step(4, { status: "running" })])).toEqual({ label: "Running", variant: "warning" });
    expect(workState(work, [step(4, { status: "succeeded" })])).toBeUndefined();
  });
});
