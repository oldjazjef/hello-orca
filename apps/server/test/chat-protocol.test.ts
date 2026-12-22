import {
  AssignJobMessage,
  CancelJobMessage,
  boardMentionKey,
  contextMentionToken,
  extractContextMentions,
  extractMentionHandles,
  HOST_PROTOCOL_VERSION,
  HostToServerMessage,
  Job,
  jobBranchName,
  ListMessagesQuery,
  MESSAGE_MAX_LENGTH,
  PostMessageRequest,
  CHAT_UPLOAD_NAME_MAX_LENGTH,
  filePathProblem,
  MESSAGE_FILES_MAX,
  safeUploadName,
  ProjectClientMessage,
  ProjectServerMessage,
  PubSubEvent,
  ServerToHostMessage,
  TeamInput,
} from "@orca/protocol";
import { describe, expect, it } from "vitest";

describe("PostMessageRequest", () => {
  it("trims the text and sets threadId to null", () => {
    expect(PostMessageRequest.parse({ body: "  Hello  " })).toEqual({ body: "Hello", threadId: null, chatId: null, fileIds: [], boardElementIds: [] });
  });

  it("allows empty text with files, but no duplicate or too many files", () => {
    const id = "6f9619ff-8b86-4d01-b42d-00cf4fc964ff";
    expect(PostMessageRequest.parse({ fileIds: [id] })).toEqual({ body: "", threadId: null, chatId: null, fileIds: [id], boardElementIds: [] });
    expect(PostMessageRequest.safeParse({ body: "", fileIds: [] }).success).toBe(false);
    expect(PostMessageRequest.safeParse({ body: "a", fileIds: [id, id] }).success).toBe(false);
    expect(PostMessageRequest.safeParse({ body: "a", fileIds: ["not-a-uuid"] }).success).toBe(false);
    expect(PostMessageRequest.safeParse({ body: "a", boardElementIds: [id, id] }).success).toBe(false);
    const many = Array.from({ length: MESSAGE_FILES_MAX + 1 }, (_, index) => `6f9619ff-8b86-4d01-b42d-${index.toString().padStart(12, "0")}`);
    expect(PostMessageRequest.safeParse({ body: "a", fileIds: many }).success).toBe(false);
  });

  it("rejects empty text and too long texts", () => {
    expect(PostMessageRequest.safeParse({ body: "   " }).success).toBe(false);
    expect(PostMessageRequest.safeParse({ body: "x".repeat(MESSAGE_MAX_LENGTH + 1) }).success).toBe(false);
    expect(PostMessageRequest.safeParse({ body: "x".repeat(MESSAGE_MAX_LENGTH) }).success).toBe(true);
  });

  it("accepts only a UUID as threadId", () => {
    expect(PostMessageRequest.safeParse({ body: "a", threadId: "not-a-uuid" }).success).toBe(false);
  });
});

describe("safeUploadName", () => {
  it("turns arbitrary names into valid path parts of Files", () => {
    expect(safeUploadName("Report Q4.pdf")).toBe("Report Q4.pdf");
    expect(safeUploadName("../a/b\\c:d.txt")).toBe("_a_b_c_d.txt");
    expect(safeUploadName("...")).toBe("file");
    const long = safeUploadName(`${"x".repeat(300)}.docx`);
    expect(long).toHaveLength(CHAT_UPLOAD_NAME_MAX_LENGTH);
    expect(long.endsWith(".docx")).toBe(true);
    expect(filePathProblem(`chat/2026-12-08/abcd1234-${long}`)).toBeUndefined();
  });
});

describe("ListMessagesQuery", () => {
  it("converts limit from the URL to a number and sets the default", () => {
    expect(ListMessagesQuery.parse({ limit: "20" })).toEqual({ limit: 20 });
    expect(ListMessagesQuery.parse({})).toEqual({ limit: 50 });
  });

  it("rejects invalid cursors and limits", () => {
    expect(ListMessagesQuery.safeParse({ before: "abc" }).success).toBe(false);
    expect(ListMessagesQuery.safeParse({ limit: "0" }).success).toBe(false);
    expect(ListMessagesQuery.safeParse({ limit: "101" }).success).toBe(false);
  });
});

describe("extractMentionHandles", () => {
  it("finds handles at the start of a word, lowercased and without duplicates", () => {
    expect(extractMentionHandles("@Graphics please, and @graphics again, then @code-reviewer.")).toEqual(["graphics", "code-reviewer"]);
  });

  it("ignores email addresses, paths and characters before", () => {
    expect(extractMentionHandles("mail to ada@example.com or src/@team and x-@y")).toEqual([]);
  });

  it("returns nothing without a mention", () => {
    expect(extractMentionHandles("no name here")).toEqual([]);
  });

  it("does not take @ref:, @board: or @job: for a person, team or agent", () => {
    expect(extractMentionHandles("@coder use @ref:mira, @board:ideas and @job:12")).toEqual(["coder"]);
  });
});

describe("extractContextMentions", () => {
  it("finds references, boards and jobs, lowercased and without duplicates", () => {
    expect(extractContextMentions("Use @Ref:Mira and @ref:mira on @board:level-ideas- like @job:#12 and @job:12.")).toEqual([
      { kind: "ref", key: "mira" },
      { kind: "board", key: "level-ideas" },
      { kind: "job", key: "12" },
    ]);
  });

  it("ignores emails, paths, unknown kinds and jobs without a number", () => {
    expect(extractContextMentions("a@ref:x src/@board:y @team:z @job:abc @ref: @file:")).toEqual([]);
  });

  it("finds files by path, keeps their case and leaves the punctuation of the sentence out", () => {
    expect(extractContextMentions('Like @file:Drafts/logo-v2.png, (@file:a/b.md) and @file:"Ideen/Logo neu.png".')).toEqual([
      { kind: "file", key: "Drafts/logo-v2.png" },
      { kind: "file", key: "a/b.md" },
      { kind: "file", key: "Ideen/Logo neu.png" },
    ]);
    expect(extractMentionHandles("@coder see @file:drafts/a.png")).toEqual(["coder"]);
  });

  it("writes mentions so that they are read back the same", () => {
    for (const key of ["drafts/logo.png", "Ideen/Logo neu.png", "notes (1)", "Entwürfe/ä.md"]) {
      expect(extractContextMentions(`x @${contextMentionToken({ kind: "file", key })} y`)).toEqual([{ kind: "file", key }]);
    }
  });
});

describe("boardMentionKey", () => {
  it("lowercases, simplifies umlauts and replaces everything else by dashes", () => {
    expect(boardMentionKey("Level Ideen Ä")).toBe("level-ideen-a");
    expect(boardMentionKey("  Straße / Süd!! ")).toBe("strasse-sud");
    expect(boardMentionKey("🎨")).toBe("board");
  });
});

describe("TeamInput", () => {
  const agent = { name: "Reviewer", handle: "reviewer", capability: "claude" };

  it("accepts a team with agents and sets defaults", () => {
    const parsed = TeamInput.parse({ name: "Code", handle: "Code", agents: [agent] });
    expect(parsed.handle).toBe("code");
    expect(parsed.agents[0]).toMatchObject({ rolePrompt: "", repositoryAliases: [] });
  });

  it("requires unique handles within the team and different from the team handle", () => {
    expect(TeamInput.safeParse({ name: "Code", handle: "code", agents: [agent, { ...agent, name: "Two" }] }).success).toBe(false);
    expect(TeamInput.safeParse({ name: "Code", handle: "reviewer", agents: [agent] }).success).toBe(false);
  });

  it("checks the capability form", () => {
    expect(TeamInput.safeParse({ name: "Code", handle: "code", agents: [{ ...agent, capability: "Claude Code" }] }).success).toBe(false);
  });
});

describe("Job and branch", () => {
  it("names the branch after the project number", () => {
    expect(jobBranchName(142)).toBe("orca/job-142");
  });

  it("parses a job with all fields", () => {
    const id = "0c9c4a3e-5f7a-4f55-9d5e-6f5d1d1c9b01";
    const job = Job.parse({
      id,
      projectId: id,
      number: 1,
      agentId: null,
      agentHandle: "reviewer",
      agentName: "Reviewer",
      teamId: null,
      teamName: "Code",
      model: null,
      instruction: "Please check",
      repositoryAliases: [],
      createdById: id,
      createdByName: "Ada",
      priority: 0,
      status: "queued",
      runnerId: null,
      hostName: null,
      runnerOwnerName: null,
      queueReason: "No runner with capability claude available.",
      waitingForLogin: null,
      usageLimitUntil: null,
      error: null,
      threadRootMessageId: id,
      workJobId: null,
      workThreadId: id,
      branch: "orca/job-1",
      attempt: 1,
      retryOfJobId: null,
      requestedByJobId: null,
      coordinator: false,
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
      createdAt: "2026-12-06T12:00:00.000Z",
      startedAt: null,
      finishedAt: null,
    });
    expect(job.status).toBe("queued");
  });
});

describe("Host wire protocol for jobs", () => {
  const jobId = "5b0f7a0e-8f0e-4c53-8f6d-1d2e3f4a5b6c";
  const runnerId = "11111111-2222-4333-8444-555555555555";

  it("is at version 14", () => {
    expect(HOST_PROTOCOL_VERSION).toBe(15);
  });

  it("accepts assignJob and cancelJob from the server", () => {
    const assign = {
      type: "assignJob",
      jobId,
      jobNumber: 7,
      projectId: runnerId,
      runnerId,
      branch: "orca/job-7",
      repositories: [{ alias: "hello", url: "https://example.com/hello.git", defaultBranch: "main" }],
      prompt: { team: "Team: Code", agent: "", instruction: "Mach es" },
      limits: { timeoutMs: 3_600_000, maxTurns: 100 },
      capability: "claude",
      permissions: { mode: "edit", allowedCommands: [] },
      commitTrailer: "Orca-Job: #7",
    };
    expect(AssignJobMessage.parse(assign).jobNumber).toBe(7);
    expect(AssignJobMessage.safeParse({ ...assign, limits: undefined }).success).toBe(false);
    expect(ServerToHostMessage.parse(assign).type).toBe("assignJob");
    expect(ServerToHostMessage.parse({ type: "cancelJob", jobId, runnerId }).type).toBe("cancelJob");
    expect(CancelJobMessage.safeParse({ type: "cancelJob", jobId }).success).toBe(false);
  });

  it("lets the host report only running, waiting_for_input, succeeded, failed and cancelled", () => {
    expect(HostToServerMessage.parse({ type: "jobStatus", jobId, status: "running" }).type).toBe("jobStatus");
    expect(HostToServerMessage.parse({ type: "jobStatus", jobId, status: "failed", error: "CLI ended" })).toMatchObject({ error: "CLI ended" });
    expect(HostToServerMessage.safeParse({ type: "jobStatus", jobId, status: "queued" }).success).toBe(false);
    expect(HostToServerMessage.safeParse({ type: "jobStatus", jobId, status: "assigned" }).success).toBe(false);
  });
});

describe("Stream and pub/sub messages", () => {
  const projectId = "0c9c4a3e-5f7a-4f55-9d5e-6f5d1d1c9b01";

  it("parses subscription messages and rejects too many projects", () => {
    expect(ProjectClientMessage.parse({ type: "subscribe", projectIds: [projectId] }).type).toBe("subscribe");
    expect(ProjectClientMessage.safeParse({ type: "subscribe", projectIds: [] }).success).toBe(false);
    expect(ProjectClientMessage.safeParse({ type: "subscribe", projectIds: Array.from({ length: 51 }, () => projectId) }).success).toBe(false);
  });

  it("knows the error codes of the stream", () => {
    expect(ProjectServerMessage.parse({ type: "error", code: "forbidden", message: "no", projectIds: [projectId] }).type).toBe("error");
    expect(ProjectServerMessage.safeParse({ type: "error", code: "whatever", message: "x" }).success).toBe(false);
  });

  it("contains only IDs in pub/sub", () => {
    expect(PubSubEvent.parse({ type: "messageCreated", projectId, messageId: projectId }).type).toBe("messageCreated");
    expect(PubSubEvent.safeParse({ type: "messageCreated", projectId, message: { body: "too much" } }).success).toBe(false);
    expect(PubSubEvent.parse({ type: "hostAssignJob", hostId: projectId, jobId: projectId }).type).toBe("hostAssignJob");
  });
});
