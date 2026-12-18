import {
  JobDetail,
  JobOutputEntry,
  JobOutputPage,
  JobOutputQuery,
  JobRepository,
  JobResultMessage,
  JobOutputMessage,
  JobOutputEvent,
  ProjectServerMessage,
  PubSubEvent,
  HostToServerMessage,
} from "@orca/protocol";
import { describe, expect, it } from "vitest";

const jobId = "2f6a1c2e-7d1b-4c1e-9a55-0f1c2d3e4f50";
const projectId = "9b1d3f4a-1111-4222-8333-444455556666";
const repo: JobRepository = {
  alias: "hello",
  branch: "orca/job-3",
  pushed: true,
  commitCount: 1,
  pullRequestUrl: "https://github.com/o/r/pull/1",
  compareUrl: null,
  error: null,
  prNumber: 1,
  prState: "open",
  mergeable: true,
  mergeCommitSha: null,
  mergeError: null,
  mergeOrder: 0,
};

describe("Job output and change set (protocol)", () => {
  it("JobOutputMessage requires seq from 1 and at most 16 KB of text", () => {
    expect(JobOutputMessage.safeParse({ type: "jobOutput", jobId, seq: 1, chunks: [{ kind: "text", text: "ok" }] }).success).toBe(true);
    expect(JobOutputMessage.safeParse({ type: "jobOutput", jobId, seq: 0, chunks: [{ kind: "text", text: "ok" }] }).success).toBe(false);
    expect(JobOutputMessage.safeParse({ type: "jobOutput", jobId, seq: 1, chunks: [{ kind: "text", text: "x".repeat(20_000) }] }).success).toBe(false);
  });

  it("JobResultMessage accepts repositories with PR, comparison or without changes and rejects invalid URLs", () => {
    // The host omits non-existent URLs (optional) instead of sending `null`.
    const hostRepo = { alias: "hello", branch: "orca/job-3", pushed: true, commitCount: 1, pullRequestUrl: "https://github.com/o/r/pull/1" };
    const base = { type: "jobResult", jobId, status: "succeeded", repositories: [hostRepo, { alias: "docs", branch: "orca/job-3", pushed: false, commitCount: 0 }] };
    expect(JobResultMessage.safeParse(base).success).toBe(true);
    expect(JobResultMessage.safeParse({ ...base, repositories: [{ ...hostRepo, pullRequestUrl: "no url" }] }).success).toBe(false);
    expect(HostToServerMessage.safeParse(base).success).toBe(true);
  });

  it("JobRepository and JobDetail describe the change set", () => {
    expect(JobRepository.parse(repo)).toEqual(repo);
    const detail = {
      id: jobId,
      projectId,
      number: 3,
      agentId: null,
      agentHandle: "code-reviewer",
      agentName: "Reviewer",
      teamId: null,
      teamName: "Code",
      model: null,
      instruction: "check",
      repositoryAliases: ["hello"],
      createdById: null,
      createdByName: "Ada",
      priority: 0,
      status: "succeeded",
      runnerId: null,
      hostName: null,
      runnerOwnerName: null,
      queueReason: null,
      waitingForLogin: null,
      usageLimitUntil: null,
      error: null,
      threadRootMessageId: "2f6a1c2e-7d1b-4c1e-9a55-0f1c2d3e4f51",
      workJobId: null,
      workThreadId: "2f6a1c2e-7d1b-4c1e-9a55-0f1c2d3e4f51",
      branch: "orca/job-3",
      attempt: 1,
      retryOfJobId: null,
      requestedByJobId: null,
      coordinator: false,
      verify: { ok: true, repairRounds: 1, command: "pnpm test" },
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
      createdAt: "2026-12-06T10:00:00.000Z",
      startedAt: null,
      finishedAt: "2026-12-06T10:05:00.000Z",
      repositories: [repo],
      summaryLength: 42,
      changeSet: null,
    };
    expect(JobDetail.parse(detail).repositories).toHaveLength(1);
    expect(JobDetail.safeParse({ ...detail, summaryLength: -1 }).success).toBe(false);
  });

  it("JobOutputQuery paginates with defaults and limits", () => {
    expect(JobOutputQuery.parse({})).toEqual({ afterSeq: 0, limit: 100 });
    expect(JobOutputQuery.parse({ afterSeq: "5", limit: "20" })).toEqual({ afterSeq: 5, limit: 20 });
    expect(JobOutputQuery.safeParse({ limit: "0" }).success).toBe(false);
    expect(JobOutputQuery.safeParse({ limit: "201" }).success).toBe(false);
  });

  it("JobOutputPage and JobOutputEntry are closed-typed", () => {
    const entry = { seq: 1, chunks: [{ kind: "tool", text: "Read a.ts" }], createdAt: "2026-12-06T10:00:00.000Z" };
    expect(JobOutputEntry.parse(entry)).toEqual(entry);
    expect(JobOutputPage.parse({ entries: [entry], nextAfterSeq: 1 }).nextAfterSeq).toBe(1);
    expect(JobOutputEntry.safeParse({ ...entry, chunks: [{ kind: "unknown", text: "x" }] }).success).toBe(false);
  });

  it("the jobOutput event carries only IDs and goes via pub/sub and browser stream", () => {
    const event = { type: "jobOutput", projectId, jobId, seq: 7 };
    expect(JobOutputEvent.parse(event)).toEqual(event);
    expect(PubSubEvent.parse(event)).toEqual(event);
    expect(ProjectServerMessage.parse(event)).toEqual(event);
    expect(PubSubEvent.safeParse({ ...event, seq: 0 }).success).toBe(false);
  });
});
