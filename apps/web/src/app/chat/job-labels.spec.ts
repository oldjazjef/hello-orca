import type { ChatMessage, Job } from "@orca/protocol";
import { setLocale } from "../i18n/i18n";
import { continuesOnReply, jobChipText, jobNumberLabel, latestThreadJob, jobProgressText, jobStatusDisplay, usageLimitText, withLatestReply } from "./job-labels";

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

function agentMessage(overrides: Partial<ChatMessage>): ChatMessage {
  return {
    id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
    projectId: "5b0f7a0e-8f0e-4c53-8f6d-1d2e3f4a5b6c",
    threadId: ROOT_ID,
    chatId: null,
    kind: "agent",
    authorUserId: null,
    authorAgentId: null,
    authorName: "Coordinator",
    body: "All right, I will look at the login.",
    mentions: [],
    jobId: JOB_ID,
    question: null,
    planId: null,
    attachments: [],
    files: [],
    knowledgeHint: null,
    createdAt: "2026-12-08T10:00:20.000Z",
    ...overrides,
  };
}

describe("jobProgressText (where the work stands)", () => {
  it("confirms at once that the message arrived", () => {
    expect(jobProgressText(job({}))).toBe("Coordinator received the message and is waiting for a free runner");
    expect(jobProgressText(job({ queueReason: "Waiting for #2" }))).toBe("Waiting for #2");
    expect(jobProgressText(job({ queueReason: "All runners are busy." }))).toBe("Waiting: All runners are busy.");
  });

  it("shows start, activity and follow-up question", () => {
    expect(jobProgressText(job({ status: "assigned", hostName: "My-PC" }))).toBe("Coordinator is starting on My-PC");
    expect(jobProgressText(job({ status: "running" }))).toBe("Coordinator is getting up to speed");
    expect(jobProgressText(job({ status: "running", activity: "Reading README.md" }))).toBe("Reading README.md");
    expect(jobProgressText(job({ status: "waiting_for_input" }))).toBe("Waiting for a reply in the thread");
  });

  it("shows nothing once the job is done", () => {
    expect(jobProgressText(job({ status: "succeeded", activity: "Reading README.md" }))).toBeUndefined();
  });
});

describe("withLatestReply (interim state on the job card)", () => {
  it("takes over a new agent message from the job's thread", () => {
    const updated = withLatestReply(job({}), agentMessage({}));
    expect(updated.latestReply).toEqual({ messageId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", body: "All right, I will look at the login.", createdAt: "2026-12-08T10:00:20.000Z" });
  });

  it("ignores plan messages, status messages, other jobs and older messages", () => {
    const original = job({ latestReply: { messageId: "x", body: "new", createdAt: "2026-12-08T10:05:00.000Z" } });
    expect(withLatestReply(original, agentMessage({}))).toBe(original);
    const empty = job({});
    expect(withLatestReply(empty, agentMessage({ planId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee" }))).toBe(empty);
    expect(withLatestReply(empty, agentMessage({ kind: "job_status" }))).toBe(empty);
    expect(withLatestReply(empty, agentMessage({ jobId: "ffffffff-ffff-4fff-8fff-ffffffffffff" }))).toBe(empty);
  });
});

describe("jobStatusDisplay (outcome instead of just the run status)", () => {
  it("shows a job closed by the coordinator as \"Closed\" instead of error or conflict", () => {
    const closedAt = "2026-12-08T19:00:00.000Z";
    expect(jobStatusDisplay({ status: "failed", changeSetStatus: null, closedAt })).toEqual({ label: "Closed", variant: "neutral" });
    expect(jobStatusDisplay({ status: "succeeded", changeSetStatus: "conflict", closedAt })).toEqual({ label: "Closed", variant: "neutral" });
    expect(jobChipText(job({ status: "cancelled", closedAt }))).toBe("#3 · Closed");
  });
  it("shows a successful run with a merge conflict in red as a conflict", () => {
    expect(jobStatusDisplay({ status: "succeeded", changeSetStatus: "conflict" })).toEqual({ label: "Conflict", variant: "danger" });
    expect(jobChipText({ number: 20, status: "succeeded", changeSetStatus: "conflict", usageLimitUntil: null })).toBe("#20 · Conflict");
  });

  it("shows failed, running and finished merges", () => {
    expect(jobStatusDisplay({ status: "succeeded", changeSetStatus: "failed" })).toEqual({ label: "Merge failed", variant: "danger" });
    expect(jobStatusDisplay({ status: "succeeded", changeSetStatus: "merging" })).toEqual({ label: "Merging", variant: "warning" });
    expect(jobStatusDisplay({ status: "succeeded", changeSetStatus: "merged" })).toEqual({ label: "Merged", variant: "success" });
  });

  it("shows a change set that waits for your approval instead of \"Succeeded\"", () => {
    expect(jobStatusDisplay({ status: "succeeded", changeSetStatus: "open", pendingDecision: "approval" })).toEqual({ label: "Waiting for approval", variant: "purple" });
    expect(jobChipText({ number: 21, status: "succeeded", changeSetStatus: "open", pendingDecision: "approval" })).toBe("#21 · Waiting for approval");
    expect(jobStatusDisplay({ status: "succeeded", changeSetStatus: "open", pendingDecision: "approval", closedAt: "2026-12-18T10:00:00.000Z" }).label).toBe("Closed");
    expect(jobStatusDisplay({ status: "succeeded", changeSetStatus: "conflict", pendingDecision: "conflict" })).toEqual({ label: "Conflict", variant: "danger" });
  });

  it("keeps the run status for an open or missing change set", () => {
    expect(jobStatusDisplay({ status: "succeeded", changeSetStatus: "open" })).toEqual({ label: "Succeeded", variant: "success" });
    expect(jobStatusDisplay({ status: "succeeded", changeSetStatus: null })).toEqual({ label: "Succeeded", variant: "success" });
    expect(jobStatusDisplay({ status: "failed", changeSetStatus: "conflict" })).toEqual({ label: "Failed", variant: "danger" });
  });
});

describe("Waiting for usage", () => {
  // Browser local time: the timestamps are built from local parts so that the test holds in every time zone.
  const now = new Date(2026, 11, 8, 10, 0).getTime();
  const sameDay = new Date(2026, 11, 8, 15, 4).toISOString();
  const nextDay = new Date(2026, 11, 9, 15, 4).toISOString();

  it("shows waiting jobs with a usage limit in yellow instead of as an ordinary queue", () => {
    expect(jobStatusDisplay({ status: "queued", changeSetStatus: null, usageLimitUntil: sameDay })).toEqual({ label: "Waiting for usage", variant: "warning" });
    expect(jobStatusDisplay({ status: "queued", changeSetStatus: null, usageLimitUntil: null })).toEqual({ label: "Queued", variant: "neutral" });
    expect(jobChipText(job({ number: 7, usageLimitUntil: sameDay }))).toBe("#7 · Waiting for usage");
  });

  it("names the time in local time, with the date on another day", () => {
    expect(usageLimitText({ usageLimitUntil: sameDay }, now)).toBe("Resumes at 15:04");
    expect(usageLimitText({ usageLimitUntil: nextDay }, now)).toBe("Resumes on 09/12 at 15:04");
    expect(usageLimitText({ usageLimitUntil: null }, now)).toBeUndefined();
  });

  it("appends the time to the progress text", () => {
    expect(jobProgressText(job({ queueReason: "Waiting for usage allowance (Claude) until approx. 14:04 UTC", usageLimitUntil: sameDay }), now)).toBe(
      `Resumes at 15:04 · ${job({}).agentName} is waiting for usage`,
    );
  });
});

describe("jobNumberLabel", () => {
  it("shows the number with the attempt from the second attempt on", () => {
    expect(jobNumberLabel({ number: 19, attempt: 1 })).toBe("#19");
    expect(jobNumberLabel({ number: 19, attempt: 2 })).toBe("#19 (attempt 2)");
    expect(jobChipText({ number: 19, attempt: 3, status: "queued", changeSetStatus: null })).toBe("#19 (attempt 3) · Queued");
  });
});

describe("job labels in German", () => {
  afterEach(() => {
    setLocale("en");
  });

  it("follows the active language", () => {
    setLocale("de");
    expect(jobStatusDisplay({ status: "running", changeSetStatus: null }).label).toBe("Läuft");
    expect(jobNumberLabel({ number: 19, attempt: 2 })).toBe("#19 (Versuch 2)");
    expect(jobProgressText(job({ status: "running" }))).toBe("Coordinator liest sich ein");
  });
});

describe("continuing a job from its thread", () => {
  it("finds the latest continuation of the same agent and ignores coordinator status replies", () => {
    const root = job({ number: 5, agentHandle: "coder", coordinator: false, status: "succeeded" });
    const statusReply = job({ id: "s", number: 6, agentHandle: "koordinator", coordinator: true, status: "succeeded" });
    const continuation = job({ id: "c", number: 7, agentHandle: "coder", coordinator: false, status: "running" });
    expect(latestThreadJob(root, [statusReply])).toBe(root);
    expect(latestThreadJob(root, [statusReply, continuation])).toBe(continuation);
  });

  it("continues finished or stopped jobs and finished coordinator runs, not failed or running jobs", () => {
    expect(continuesOnReply(job({ coordinator: false, status: "succeeded" }))).toBe(true);
    expect(continuesOnReply(job({ coordinator: false, status: "cancelled" }))).toBe(true);
    expect(continuesOnReply(job({ coordinator: false, status: "failed" }))).toBe(false);
    expect(continuesOnReply(job({ coordinator: false, status: "running" }))).toBe(false);
    expect(continuesOnReply(job({ coordinator: true, status: "failed" }))).toBe(true);
    expect(continuesOnReply(job({ coordinator: true, status: "queued" }))).toBe(false);
  });
});
