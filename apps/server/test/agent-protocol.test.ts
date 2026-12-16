import {
  AgentOutcome,
  AgentRequestMessage,
  AgentResponseMessage,
  AgentSocketRequest,
  AgentSocketResponse,
  AgentToolCall,
  AskHumanInput,
  ChatMessage,
  HostToServerMessage,
  parseWireMessage,
  PostImageInput,
  PostImageToolInput,
  PostMessageInput,
  ReadMessagesInput,
  PubSubEvent,
  ServerToHostMessage,
} from "@orca/protocol";
import { describe, expect, it } from "vitest";

const REQUEST = "f47ac10b-58cc-4372-a567-0e02b2c3d479";
const JOB = "6c1a8b1f-9a1f-4d64-9a7e-2e3f4a5b6c7d";
const MESSAGE = "9b2d6e1a-7c3f-4a8b-9e0d-1f2a3b4c5d6e";

describe("Runner MCP: inputs of the tools", () => {
  it("post_message needs a non-empty, trimmed text", () => {
    expect(PostMessageInput.parse({ text: "  Hello  " })).toEqual({ text: "Hello" });
    expect(PostMessageInput.safeParse({ text: "   " }).success).toBe(false);
    expect(PostMessageInput.safeParse({ text: "x".repeat(10_001) }).success).toBe(false);
    expect(PostMessageInput.safeParse({}).success).toBe(false);
  });

  it("post_image needs base64 data, a raster type (no SVG) and a file name", () => {
    const ok = { data: "iVBORw0KGgo=", mimeType: "image/png", fileName: "shot.png" };
    expect(PostImageInput.parse({ ...ok, caption: "  Home page " })).toEqual({ ...ok, caption: "Home page" });
    expect(PostImageInput.safeParse({ ...ok, mimeType: "image/svg+xml" }).success).toBe(false);
    expect(PostImageInput.safeParse({ ...ok, data: "not base64!" }).success).toBe(false);
    expect(PostImageInput.safeParse({ ...ok, data: "" }).success).toBe(false);
    expect(PostImageInput.safeParse({ ...ok, data: "A".repeat(5_600_000) }).success).toBe(false);
    expect(PostImageInput.safeParse({ ...ok, fileName: "" }).success).toBe(false);
    expect(AgentToolCall.parse({ tool: "post_image", input: ok }).tool).toBe("post_image");
    expect(PostImageToolInput.parse({ path: "shot.png" })).toEqual({ path: "shot.png" });
    expect(PostImageToolInput.safeParse({ path: "" }).success).toBe(false);
  });

  it("ask_human needs a question; the optional handle must be a valid handle", () => {
    expect(AskHumanInput.parse({ question: "Which file?" })).toEqual({ question: "Which file?" });
    expect(AskHumanInput.parse({ question: "Which?", mention: "ada" })).toEqual({ question: "Which?", mention: "ada" });
    expect(AskHumanInput.safeParse({ question: "Which?", mention: "Ada Admin" }).success).toBe(false);
    expect(AskHumanInput.safeParse({ question: "" }).success).toBe(false);
  });

  it("read_messages sets limit 20 and mentionsMe false; the limit is at most 100", () => {
    expect(ReadMessagesInput.parse({ scope: "thread" })).toEqual({ scope: "thread", limit: 20, mentionsMe: false });
    expect(ReadMessagesInput.parse({ scope: "main", limit: 100, before: "42", mentionsMe: true })).toEqual({
      scope: "main",
      limit: 100,
      before: "42",
      mentionsMe: true,
    });
    expect(ReadMessagesInput.safeParse({ scope: "main", limit: 101 }).success).toBe(false);
    expect(ReadMessagesInput.safeParse({ scope: "project" }).success).toBe(false);
    expect(ReadMessagesInput.safeParse({ scope: "main", before: "abc" }).success).toBe(false);
  });

  it("a tool call is typed per tool and unknown tools are invalid", () => {
    expect(AgentToolCall.parse({ tool: "post_message", input: { text: "x" } })).toEqual({ tool: "post_message", input: { text: "x" } });
    expect(AgentToolCall.safeParse({ tool: "request_job", input: { text: "x" } }).success).toBe(false);
    expect(AgentToolCall.safeParse({ tool: "ask_human", input: { text: "wrong" } }).success).toBe(false);
  });
});

describe("Runner MCP: messages between host and server", () => {
  it("agentRequest is a host message with job, request and call", () => {
    const message = { type: "agentRequest", jobId: JOB, requestId: REQUEST, call: { tool: "ask_human", input: { question: "Ja?" } } };
    expect(parseWireMessage(HostToServerMessage, JSON.stringify(message))).toEqual(message);
    expect(AgentRequestMessage.safeParse({ ...message, jobId: "not-a-uuid" }).success).toBe(false);
    expect(parseWireMessage(ServerToHostMessage, JSON.stringify(message))).toBeUndefined();
  });

  it("agentResponse is a server message with success or error, never with both", () => {
    const ok = { type: "agentResponse", jobId: JOB, requestId: REQUEST, outcome: { ok: true, result: { tool: "post_message", messageId: MESSAGE } } };
    const failed = { type: "agentResponse", jobId: JOB, requestId: REQUEST, outcome: { ok: false, error: "The job is no longer running." } };
    expect(parseWireMessage(ServerToHostMessage, JSON.stringify(ok))).toEqual(ok);
    expect(parseWireMessage(ServerToHostMessage, JSON.stringify(failed))).toEqual(failed);
    expect(AgentResponseMessage.safeParse({ ...ok, outcome: { ok: true } }).success).toBe(false);
    expect(AgentOutcome.safeParse({ ok: false, error: "" }).success).toBe(false);
    expect(parseWireMessage(HostToServerMessage, JSON.stringify(ok))).toBeUndefined();
  });

  it("the result of ask_human carries answer, author and the answer's message", () => {
    const outcome = {
      ok: true,
      result: { tool: "ask_human", messageId: MESSAGE, answer: "a.ts", author: null },
    };
    expect(AgentOutcome.parse(outcome)).toEqual(outcome);
    expect(AgentOutcome.safeParse({ ok: true, result: { tool: "ask_human", messageId: MESSAGE } }).success).toBe(false);
  });

  it("the socket lines between MCP server and host carry the requestId and the call or the result", () => {
    expect(AgentSocketRequest.parse({ requestId: REQUEST, call: { tool: "read_messages", input: { scope: "main" } } })).toEqual({
      requestId: REQUEST,
      call: { tool: "read_messages", input: { scope: "main", limit: 20, mentionsMe: false } },
    });
    expect(AgentSocketResponse.parse({ requestId: REQUEST, outcome: { ok: false, error: "Error" } })).toEqual({
      requestId: REQUEST,
      outcome: { ok: false, error: "Error" },
    });
    expect(AgentSocketRequest.safeParse({ requestId: "x", call: { tool: "post_message", input: { text: "y" } } }).success).toBe(false);
  });

  it("a chat message carries the state of its question (or null)", () => {
    const base = {
      id: MESSAGE,
      projectId: JOB,
      threadId: JOB,
      kind: "agent",
      authorUserId: null,
      authorName: "Code",
      authorAgentId: JOB,
      body: "Question?",
      mentions: [],
      jobId: JOB,
      question: null,
      planId: null,
      attachments: [],
      files: [],
      createdAt: "2026-12-06T10:00:00.000Z",
    };
    expect(ChatMessage.parse({ ...base, question: null }).question).toBeNull();
    expect(ChatMessage.parse({ ...base, question: { status: "pending", answerMessageId: null } }).question).toMatchObject({ status: "pending", answerMessageId: null, options: [], mirror: false });
    expect(ChatMessage.safeParse({ ...base, question: { status: "resolved", answerMessageId: null } }).success).toBe(false);
  });

  it("pub/sub knows the change of a message and the answer to a host", () => {
    expect(PubSubEvent.parse({ type: "messageUpdated", projectId: JOB, messageId: MESSAGE }).type).toBe("messageUpdated");
    expect(PubSubEvent.parse({ type: "hostAgentResponse", hostId: JOB, jobId: JOB, requestId: REQUEST }).type).toBe("hostAgentResponse");
  });
});
