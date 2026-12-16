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

describe("Runner-MCP: Eingaben der Werkzeuge", () => {
  it("post_message braucht einen nicht leeren, getrimmten Text", () => {
    expect(PostMessageInput.parse({ text: "  Hallo  " })).toEqual({ text: "Hallo" });
    expect(PostMessageInput.safeParse({ text: "   " }).success).toBe(false);
    expect(PostMessageInput.safeParse({ text: "x".repeat(10_001) }).success).toBe(false);
    expect(PostMessageInput.safeParse({}).success).toBe(false);
  });

  it("post_image braucht Base64-Daten, einen Rastertyp (kein SVG) und einen Dateinamen", () => {
    const ok = { data: "iVBORw0KGgo=", mimeType: "image/png", fileName: "shot.png" };
    expect(PostImageInput.parse({ ...ok, caption: "  Startseite " })).toEqual({ ...ok, caption: "Startseite" });
    expect(PostImageInput.safeParse({ ...ok, mimeType: "image/svg+xml" }).success).toBe(false);
    expect(PostImageInput.safeParse({ ...ok, data: "kein base64!" }).success).toBe(false);
    expect(PostImageInput.safeParse({ ...ok, data: "" }).success).toBe(false);
    expect(PostImageInput.safeParse({ ...ok, data: "A".repeat(5_600_000) }).success).toBe(false);
    expect(PostImageInput.safeParse({ ...ok, fileName: "" }).success).toBe(false);
    expect(AgentToolCall.parse({ tool: "post_image", input: ok }).tool).toBe("post_image");
    expect(PostImageToolInput.parse({ path: "shot.png" })).toEqual({ path: "shot.png" });
    expect(PostImageToolInput.safeParse({ path: "" }).success).toBe(false);
  });

  it("ask_human braucht eine Frage; das optionale Handle muss ein gültiges Handle sein", () => {
    expect(AskHumanInput.parse({ question: "Welche Datei?" })).toEqual({ question: "Welche Datei?" });
    expect(AskHumanInput.parse({ question: "Welche?", mention: "ada" })).toEqual({ question: "Welche?", mention: "ada" });
    expect(AskHumanInput.safeParse({ question: "Welche?", mention: "Ada Admin" }).success).toBe(false);
    expect(AskHumanInput.safeParse({ question: "" }).success).toBe(false);
  });

  it("read_messages setzt Limit 20 und mentionsMe false; das Limit ist höchstens 100", () => {
    expect(ReadMessagesInput.parse({ scope: "thread" })).toEqual({ scope: "thread", limit: 20, mentionsMe: false });
    expect(ReadMessagesInput.parse({ scope: "main", limit: 100, before: "42", mentionsMe: true })).toEqual({
      scope: "main",
      limit: 100,
      before: "42",
      mentionsMe: true,
    });
    expect(ReadMessagesInput.safeParse({ scope: "main", limit: 101 }).success).toBe(false);
    expect(ReadMessagesInput.safeParse({ scope: "projekt" }).success).toBe(false);
    expect(ReadMessagesInput.safeParse({ scope: "main", before: "abc" }).success).toBe(false);
  });

  it("ein Werkzeugaufruf ist je Werkzeug typisiert und unbekannte Werkzeuge sind ungültig", () => {
    expect(AgentToolCall.parse({ tool: "post_message", input: { text: "x" } })).toEqual({ tool: "post_message", input: { text: "x" } });
    expect(AgentToolCall.safeParse({ tool: "request_job", input: { text: "x" } }).success).toBe(false);
    expect(AgentToolCall.safeParse({ tool: "ask_human", input: { text: "falsch" } }).success).toBe(false);
  });
});

describe("Runner-MCP: Nachrichten zwischen Host und Server", () => {
  it("agentRequest ist eine Host-Nachricht mit Job, Anfrage und Aufruf", () => {
    const message = { type: "agentRequest", jobId: JOB, requestId: REQUEST, call: { tool: "ask_human", input: { question: "Ja?" } } };
    expect(parseWireMessage(HostToServerMessage, JSON.stringify(message))).toEqual(message);
    expect(AgentRequestMessage.safeParse({ ...message, jobId: "kein-uuid" }).success).toBe(false);
    expect(parseWireMessage(ServerToHostMessage, JSON.stringify(message))).toBeUndefined();
  });

  it("agentResponse ist eine Server-Nachricht mit Erfolg oder Fehler, nie mit beidem", () => {
    const ok = { type: "agentResponse", jobId: JOB, requestId: REQUEST, outcome: { ok: true, result: { tool: "post_message", messageId: MESSAGE } } };
    const failed = { type: "agentResponse", jobId: JOB, requestId: REQUEST, outcome: { ok: false, error: "Der Job läuft nicht mehr." } };
    expect(parseWireMessage(ServerToHostMessage, JSON.stringify(ok))).toEqual(ok);
    expect(parseWireMessage(ServerToHostMessage, JSON.stringify(failed))).toEqual(failed);
    expect(AgentResponseMessage.safeParse({ ...ok, outcome: { ok: true } }).success).toBe(false);
    expect(AgentOutcome.safeParse({ ok: false, error: "" }).success).toBe(false);
    expect(parseWireMessage(HostToServerMessage, JSON.stringify(ok))).toBeUndefined();
  });

  it("das Ergebnis von ask_human trägt Antwort, Autor und die Nachricht der Antwort", () => {
    const outcome = {
      ok: true,
      result: { tool: "ask_human", messageId: MESSAGE, answer: "a.ts", author: null },
    };
    expect(AgentOutcome.parse(outcome)).toEqual(outcome);
    expect(AgentOutcome.safeParse({ ok: true, result: { tool: "ask_human", messageId: MESSAGE } }).success).toBe(false);
  });

  it("die Socket-Zeilen zwischen MCP-Server und Host tragen die requestId und den Aufruf bzw. das Ergebnis", () => {
    expect(AgentSocketRequest.parse({ requestId: REQUEST, call: { tool: "read_messages", input: { scope: "main" } } })).toEqual({
      requestId: REQUEST,
      call: { tool: "read_messages", input: { scope: "main", limit: 20, mentionsMe: false } },
    });
    expect(AgentSocketResponse.parse({ requestId: REQUEST, outcome: { ok: false, error: "Fehler" } })).toEqual({
      requestId: REQUEST,
      outcome: { ok: false, error: "Fehler" },
    });
    expect(AgentSocketRequest.safeParse({ requestId: "x", call: { tool: "post_message", input: { text: "y" } } }).success).toBe(false);
  });

  it("eine Chat-Nachricht trägt den Zustand ihrer Frage (oder null)", () => {
    const base = {
      id: MESSAGE,
      projectId: JOB,
      threadId: JOB,
      kind: "agent",
      authorUserId: null,
      authorName: "Code",
      authorAgentId: JOB,
      body: "Frage?",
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
    expect(ChatMessage.safeParse({ ...base, question: { status: "geklärt", answerMessageId: null } }).success).toBe(false);
  });

  it("Pub/Sub kennt das Ändern einer Nachricht und die Antwort an einen Host", () => {
    expect(PubSubEvent.parse({ type: "messageUpdated", projectId: JOB, messageId: MESSAGE }).type).toBe("messageUpdated");
    expect(PubSubEvent.parse({ type: "hostAgentResponse", hostId: JOB, jobId: JOB, requestId: REQUEST }).type).toBe("hostAgentResponse");
  });
});
