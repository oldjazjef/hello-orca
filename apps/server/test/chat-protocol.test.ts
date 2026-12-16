import {
  AssignJobMessage,
  CancelJobMessage,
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
  it("trimmt den Text und setzt threadId auf null", () => {
    expect(PostMessageRequest.parse({ body: "  Hallo  " })).toEqual({ body: "Hallo", threadId: null, chatId: null, fileIds: [], boardElementIds: [] });
  });

  it("erlaubt leeren Text mit Dateien, aber keine doppelten oder zu vielen Dateien", () => {
    const id = "6f9619ff-8b86-4d01-b42d-00cf4fc964ff";
    expect(PostMessageRequest.parse({ fileIds: [id] })).toEqual({ body: "", threadId: null, chatId: null, fileIds: [id], boardElementIds: [] });
    expect(PostMessageRequest.safeParse({ body: "", fileIds: [] }).success).toBe(false);
    expect(PostMessageRequest.safeParse({ body: "a", fileIds: [id, id] }).success).toBe(false);
    expect(PostMessageRequest.safeParse({ body: "a", fileIds: ["nicht-uuid"] }).success).toBe(false);
    expect(PostMessageRequest.safeParse({ body: "a", boardElementIds: [id, id] }).success).toBe(false);
    const many = Array.from({ length: MESSAGE_FILES_MAX + 1 }, (_, index) => `6f9619ff-8b86-4d01-b42d-${index.toString().padStart(12, "0")}`);
    expect(PostMessageRequest.safeParse({ body: "a", fileIds: many }).success).toBe(false);
  });

  it("lehnt leeren Text und zu lange Texte ab", () => {
    expect(PostMessageRequest.safeParse({ body: "   " }).success).toBe(false);
    expect(PostMessageRequest.safeParse({ body: "x".repeat(MESSAGE_MAX_LENGTH + 1) }).success).toBe(false);
    expect(PostMessageRequest.safeParse({ body: "x".repeat(MESSAGE_MAX_LENGTH) }).success).toBe(true);
  });

  it("akzeptiert nur eine UUID als threadId", () => {
    expect(PostMessageRequest.safeParse({ body: "a", threadId: "nicht-uuid" }).success).toBe(false);
  });
});

describe("safeUploadName", () => {
  it("macht aus beliebigen Namen gültige Pfadteile der Ablage", () => {
    expect(safeUploadName("Bericht Q4.pdf")).toBe("Bericht Q4.pdf");
    expect(safeUploadName("../a/b\\c:d.txt")).toBe("_a_b_c_d.txt");
    expect(safeUploadName("...")).toBe("datei");
    const long = safeUploadName(`${"x".repeat(300)}.docx`);
    expect(long).toHaveLength(CHAT_UPLOAD_NAME_MAX_LENGTH);
    expect(long.endsWith(".docx")).toBe(true);
    expect(filePathProblem(`chat/2026-12-08/abcd1234-${long}`)).toBeUndefined();
  });
});

describe("ListMessagesQuery", () => {
  it("wandelt limit aus der URL in eine Zahl und setzt den Standard", () => {
    expect(ListMessagesQuery.parse({ limit: "20" })).toEqual({ limit: 20 });
    expect(ListMessagesQuery.parse({})).toEqual({ limit: 50 });
  });

  it("lehnt ungültige Cursor und Grenzen ab", () => {
    expect(ListMessagesQuery.safeParse({ before: "abc" }).success).toBe(false);
    expect(ListMessagesQuery.safeParse({ limit: "0" }).success).toBe(false);
    expect(ListMessagesQuery.safeParse({ limit: "101" }).success).toBe(false);
  });
});

describe("extractMentionHandles", () => {
  it("findet Handles am Wortanfang, kleingeschrieben und ohne Doppelte", () => {
    expect(extractMentionHandles("@Grafik bitte, und @grafik nochmal, dann @code-reviewer.")).toEqual(["grafik", "code-reviewer"]);
  });

  it("ignoriert E-Mail-Adressen, Pfade und Zeichen davor", () => {
    expect(extractMentionHandles("mail an ada@example.com oder src/@team und x-@y")).toEqual([]);
  });

  it("liefert nichts ohne Erwähnung", () => {
    expect(extractMentionHandles("kein Name hier")).toEqual([]);
  });
});

describe("TeamInput", () => {
  const agent = { name: "Reviewer", handle: "reviewer", capability: "claude" };

  it("akzeptiert ein Team mit Agents und setzt Vorgaben", () => {
    const parsed = TeamInput.parse({ name: "Code", handle: "Code", agents: [agent] });
    expect(parsed.handle).toBe("code");
    expect(parsed.agents[0]).toMatchObject({ rolePrompt: "", repositoryAliases: [] });
  });

  it("verlangt eindeutige Handles innerhalb des Teams und verschieden vom Team-Handle", () => {
    expect(TeamInput.safeParse({ name: "Code", handle: "code", agents: [agent, { ...agent, name: "Zwei" }] }).success).toBe(false);
    expect(TeamInput.safeParse({ name: "Code", handle: "reviewer", agents: [agent] }).success).toBe(false);
  });

  it("prüft die Capability-Form", () => {
    expect(TeamInput.safeParse({ name: "Code", handle: "code", agents: [{ ...agent, capability: "Claude Code" }] }).success).toBe(false);
  });
});

describe("Job und Branch", () => {
  it("benennt den Branch nach der Projektnummer", () => {
    expect(jobBranchName(142)).toBe("orca/job-142");
  });

  it("parst einen Job mit allen Feldern", () => {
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
      instruction: "Bitte prüfen",
      repositoryAliases: [],
      createdById: id,
      createdByName: "Ada",
      priority: 0,
      status: "queued",
      runnerId: null,
      hostName: null,
      runnerOwnerName: null,
      queueReason: "Kein Runner mit Capability claude verfügbar.",
      waitingForLogin: null,
      usageLimitUntil: null,
      error: null,
      threadRootMessageId: id,
      branch: "orca/job-1",
      attempt: 1,
      retryOfJobId: null,
      requestedByJobId: null,
      coordinator: false,
      activity: null,
      latestReply: null,
      changeSetStatus: null,
      dependsOnJobIds: [],
      plannedByJobId: null,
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

describe("Host-Drahtprotokoll für Jobs", () => {
  const jobId = "5b0f7a0e-8f0e-4c53-8f6d-1d2e3f4a5b6c";
  const runnerId = "11111111-2222-4333-8444-555555555555";

  it("ist in Version 12", () => {
    expect(HOST_PROTOCOL_VERSION).toBe(12);
  });

  it("akzeptiert assignJob und cancelJob vom Server", () => {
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

  it("lässt den Host nur running, waiting_for_input, succeeded, failed und cancelled melden", () => {
    expect(HostToServerMessage.parse({ type: "jobStatus", jobId, status: "running" }).type).toBe("jobStatus");
    expect(HostToServerMessage.parse({ type: "jobStatus", jobId, status: "failed", error: "CLI beendet" })).toMatchObject({ error: "CLI beendet" });
    expect(HostToServerMessage.safeParse({ type: "jobStatus", jobId, status: "queued" }).success).toBe(false);
    expect(HostToServerMessage.safeParse({ type: "jobStatus", jobId, status: "assigned" }).success).toBe(false);
  });
});

describe("Stream- und Pub/Sub-Nachrichten", () => {
  const projectId = "0c9c4a3e-5f7a-4f55-9d5e-6f5d1d1c9b01";

  it("parst Abo-Nachrichten und lehnt zu viele Projekte ab", () => {
    expect(ProjectClientMessage.parse({ type: "subscribe", projectIds: [projectId] }).type).toBe("subscribe");
    expect(ProjectClientMessage.safeParse({ type: "subscribe", projectIds: [] }).success).toBe(false);
    expect(ProjectClientMessage.safeParse({ type: "subscribe", projectIds: Array.from({ length: 51 }, () => projectId) }).success).toBe(false);
  });

  it("kennt die Fehlercodes des Streams", () => {
    expect(ProjectServerMessage.parse({ type: "error", code: "forbidden", message: "nein", projectIds: [projectId] }).type).toBe("error");
    expect(ProjectServerMessage.safeParse({ type: "error", code: "egal", message: "x" }).success).toBe(false);
  });

  it("enthält im Pub/Sub nur IDs", () => {
    expect(PubSubEvent.parse({ type: "messageCreated", projectId, messageId: projectId }).type).toBe("messageCreated");
    expect(PubSubEvent.safeParse({ type: "messageCreated", projectId, message: { body: "zu viel" } }).success).toBe(false);
    expect(PubSubEvent.parse({ type: "hostAssignJob", hostId: projectId, jobId: projectId }).type).toBe("hostAssignJob");
  });
});
