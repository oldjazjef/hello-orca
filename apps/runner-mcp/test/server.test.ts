import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { type AgentSocketCall, type AgentSocketOutcome, type ChatMessage, detectImageType, IMAGE_MAX_BYTES, type KnowledgeBrief, type ProjectFile } from "@orca/protocol";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createRunnerMcpServer, describeResult, type RunnerMcpOptions } from "../src/server.js";
import type { AgentCaller } from "../src/socket-client.js";

const MESSAGE_ID = "6c1a8b1f-9a1f-4d64-9a7e-2e3f4a5b6c7d";
const PROJECT = "3f1c2d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f";

/** Fake of the host: records the calls and responds with `outcome`. */
class RecordingCaller implements AgentCaller {
  readonly calls: AgentSocketCall[] = [];
  outcome: AgentSocketOutcome = { ok: true, result: { tool: "post_message", messageId: MESSAGE_ID } };
  /** Called before the response (e.g. to stage a file like the host does). */
  onCall: ((call: AgentSocketCall) => void) | undefined;

  call(call: AgentSocketCall): Promise<AgentSocketOutcome> {
    this.calls.push(call);
    this.onCall?.(call);
    return Promise.resolve(this.outcome);
  }
}

async function connectClient(caller: AgentCaller, options: RunnerMcpOptions = {}): Promise<{ client: Client; close: () => Promise<void> }> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createRunnerMcpServer(caller, options);
  await server.connect(serverTransport);
  const client = new Client({ name: "test", version: "0.0.0" });
  await client.connect(clientTransport);
  return {
    client,
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}

function textOf(result: unknown): string {
  const parsed = CallToolResultSchema.safeParse(result);
  if (!parsed.success) {
    return "";
  }
  return parsed.data.content.map((part) => (part.type === "text" ? part.text : "")).join("\n");
}

describe("Runner MCP: tools and schemas", () => {
  it("provides the hello-orca tools with input schemas (incl. request_job and propose_plan)", async () => {
    const { client, close } = await connectClient(new RecordingCaller());
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual(["post_message", "post_image", "ask_human", "read_messages", "knowledge_search", "knowledge_get", "knowledge_related", "knowledge_insights", "knowledge_rules", "knowledge_propose", "knowledge_link", "knowledge_documents", "knowledge_document_read", "knowledge_flag", "request_job", "report_blocked", "propose_plan", "retry_job", "release_job", "close_job", "close_plan", "continue_work", "save_schedule", "delete_schedule", "list_pull_requests", "close_pull_request", "merge_change_set", "board_read", "board_view", "board_edit", "board_create", "list_files", "read_file", "write_file", "delete_file", "list_references", "read_reference", "record_reference", "request_review"]);
    const byName = new Map(tools.map((tool) => [tool.name, tool]));
    expect(byName.get("post_message")?.inputSchema.required).toEqual(["text"]);
    expect(Object.keys(byName.get("ask_human")?.inputSchema.properties ?? {})).toEqual(["question", "mention", "options", "recommended"]);
    expect(byName.get("ask_human")?.inputSchema.required).toEqual(["question"]);
    expect(Object.keys(byName.get("read_messages")?.inputSchema.properties ?? {})).toEqual(["scope", "limit", "before", "mentionsMe"]);
    expect(byName.get("read_messages")?.inputSchema.required).toEqual(["scope"]);
    await close();
  });

  it("validates board_edit and passes valid operations on", async () => {
    const caller = new RecordingCaller();
    const { client, close } = await connectClient(caller);
    const bad = await client.callTool({ name: "board_edit", arguments: { ops: [{ op: "create", element: { kind: "note", x: 0 } }] } });
    expect(bad.isError).toBe(true);
    expect(caller.calls).toEqual([]);
    await client.callTool({ name: "board_edit", arguments: { ops: [{ op: "add_image", path: "board/sketch.png", x: 10, y: 20 }, { op: "update", id: MESSAGE_ID, patch: { x: 5 } }] } });
    expect(caller.calls).toEqual([{ tool: "board_edit", input: { ops: [{ op: "add_image", path: "board/sketch.png", x: 10, y: 20 }, { op: "update", id: MESSAGE_ID, patch: { x: 5 } }] } }]);
    await close();
  });

  it("passes the chosen board of board_read and board_edit on", async () => {
    const caller = new RecordingCaller();
    const { client, close } = await connectClient(caller);
    await client.callTool({ name: "board_read", arguments: { board: "Characters" } });
    await client.callTool({ name: "board_edit", arguments: { board: "Characters", ops: [{ op: "delete", id: MESSAGE_ID }] } });
    expect(caller.calls).toEqual([
      { tool: "board_read", input: { board: "Characters" } },
      { tool: "board_edit", input: { board: "Characters", ops: [{ op: "delete", id: MESSAGE_ID }] } },
    ]);
    await close();
  });

  it("validates board_create and passes the name on", async () => {
    const caller = new RecordingCaller();
    const { client, close } = await connectClient(caller);
    const bad = await client.callTool({ name: "board_create", arguments: { name: "   " } });
    expect(bad.isError).toBe(true);
    expect(caller.calls).toEqual([]);
    await client.callTool({ name: "board_create", arguments: { name: " Building style " } });
    expect(caller.calls).toEqual([{ tool: "board_create", input: { name: "Building style" } }]);
    await close();
  });

  it("returns the image of board_view as an image and removes the staged file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "orca-board-"));
    const staged = "11111111-2222-4333-8444-555555555555";
    writeFileSync(join(dir, staged), Buffer.from("PNG-BYTES"));
    const caller = new RecordingCaller();
    caller.outcome = { ok: true, result: { tool: "board_view", staged, region: { x: 0, y: 0, w: 100, h: 50 }, width: 200, height: 100 } };
    const { client, close } = await connectClient(caller, { filesDir: dir });
    const result = await client.callTool({ name: "board_view", arguments: { saveTo: join(dir, "copy.png") } });
    const parsed = CallToolResultSchema.parse(result);
    expect(parsed.content[0]).toEqual({ type: "image", data: Buffer.from("PNG-BYTES").toString("base64"), mimeType: "image/png" });
    expect(textOf(result)).toContain("w=100");
    expect(existsSync(join(dir, staged))).toBe(false);
    expect(readFileSync(join(dir, "copy.png"), "utf8")).toBe("PNG-BYTES");
    await close();
  });

  it("passes post_message on to the host and reports the stored message", async () => {
    const caller = new RecordingCaller();
    const { client, close } = await connectClient(caller);
    const result = await client.callTool({ name: "post_message", arguments: { text: "  Interim state  " } });
    expect(caller.calls).toEqual([{ tool: "post_message", input: { text: "Interim state" } }]);
    expect(result.isError).toBeFalsy();
    expect(textOf(result)).toBe(`Message saved (ID ${MESSAGE_ID}).`);
    await close();
  });

  it("reads an image, detects the type by the magic bytes and sends it as Base64", async () => {
    const dir = mkdtempSync(join(tmpdir(), "orca-img-"));
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("rest")]);
    // Wrong extension: the bytes are what counts.
    writeFileSync(join(dir, "shot.jpg"), png);
    const caller = new RecordingCaller();
    caller.outcome = { ok: true, result: { tool: "post_image", messageId: MESSAGE_ID, attachmentId: MESSAGE_ID } };
    const { client, close } = await connectClient(caller);
    const result = await client.callTool({ name: "post_image", arguments: { path: join(dir, "shot.jpg"), caption: " Home page " } });
    expect(caller.calls).toEqual([{ tool: "post_image", input: { data: png.toString("base64"), mimeType: "image/png", fileName: "shot.jpg", caption: "Home page" } }]);
    expect(textOf(result)).toBe(`Image saved (message ${MESSAGE_ID}).`);
    await close();
  });

  it("detects JPEG, GIF and WebP by the magic bytes and rejects anything else", () => {
    expect(detectImageType(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(detectImageType(Buffer.from("GIF89a....", "latin1"))).toBe("image/gif");
    expect(detectImageType(Buffer.from("RIFF\0\0\0\0WEBPVP8 ", "latin1"))).toBe("image/webp");
    expect(detectImageType(Buffer.from("RIFF\0\0\0\0WAVEfmt ", "latin1"))).toBeUndefined();
    expect(detectImageType(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"))).toBeUndefined();
    expect(detectImageType(Buffer.alloc(0))).toBeUndefined();
  });

  it("rejects a file that is not an image, even with an image extension", async () => {
    const dir = mkdtempSync(join(tmpdir(), "orca-img-"));
    writeFileSync(join(dir, "secret.png"), "AWS_SECRET=abc");
    const caller = new RecordingCaller();
    const { client, close } = await connectClient(caller);
    const result = await client.callTool({ name: "post_image", arguments: { path: join(dir, "secret.png") } });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("not an image");
    expect(caller.calls).toEqual([]);
    await close();
  });

  it("rejects an oversized image, a directory and a missing file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "orca-img-"));
    mkdirSync(join(dir, "folder"));
    writeFileSync(join(dir, "large.png"), Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(IMAGE_MAX_BYTES)]));
    const caller = new RecordingCaller();
    const { client, close } = await connectClient(caller);
    expect(textOf(await client.callTool({ name: "post_image", arguments: { path: join(dir, "large.png") } }))).toContain("larger than 4 MB");
    expect(textOf(await client.callTool({ name: "post_image", arguments: { path: join(dir, "folder") } }))).toContain("not a file");
    expect(textOf(await client.callTool({ name: "post_image", arguments: { path: join(dir, "gone.png") } }))).toContain("does not exist");
    expect(caller.calls).toEqual([]);
    await close();
  });

  it("rejects an empty message before anything goes to the host", async () => {
    const caller = new RecordingCaller();
    const { client, close } = await connectClient(caller);
    const result = await client.callTool({ name: "post_message", arguments: { text: "   " } });
    expect(result.isError).toBe(true);
    expect(caller.calls).toEqual([]);
    await close();
  });

  it("returns the answer to a question as text, with the name of the answerer", async () => {
    const caller = new RecordingCaller();
    caller.outcome = { ok: true, result: { tool: "ask_human", messageId: MESSAGE_ID, answer: "The file a.ts.", author: "Ada Admin" } };
    const { client, close } = await connectClient(caller);
    const result = await client.callTool({ name: "ask_human", arguments: { question: "Which file?", mention: "ada-admin" } });
    expect(caller.calls).toEqual([{ tool: "ask_human", input: { question: "Which file?", mention: "ada-admin" } }]);
    expect(textOf(result)).toBe("Answer from Ada Admin:\nThe file a.ts.");
    await close();
  });

  it("rejects an invalid handle in ask_human", async () => {
    const caller = new RecordingCaller();
    const { client, close } = await connectClient(caller);
    const result = await client.callTool({ name: "ask_human", arguments: { question: "Hello?", mention: "Not a handle!" } });
    expect(result.isError).toBe(true);
    expect(caller.calls).toEqual([]);
    await close();
  });

  it("applies the defaults for chat history (limit 20, main-channel filter off) and returns the page as JSON", async () => {
    const caller = new RecordingCaller();
    const message: ChatMessage = {
      id: MESSAGE_ID,
      projectId: PROJECT,
      threadId: null,
      chatId: null,
      kind: "human",
      authorUserId: null,
      authorName: "Ada",
      authorAgentId: null,
      body: "Please review",
      mentions: [],
      jobId: null,
      question: null,
      planId: null,
      attachments: [],
      files: [],
      knowledgeHint: null,
      createdAt: "2026-12-06T10:00:00.000Z",
    };
    caller.outcome = { ok: true, result: { tool: "read_messages", messages: [message], nextCursor: "41" } };
    const { client, close } = await connectClient(caller);
    const result = await client.callTool({ name: "read_messages", arguments: { scope: "main" } });
    expect(caller.calls).toEqual([{ tool: "read_messages", input: { scope: "main", limit: 20, mentionsMe: false } }]);
    const parsed: unknown = JSON.parse(textOf(result));
    expect(parsed).toEqual({
      messages: [{ id: MESSAGE_ID, kind: "human", author: "Ada", createdAt: "2026-12-06T10:00:00.000Z", threadId: null, body: "Please review" }],
      nextCursor: "41",
    });
    await close();
  });

  describe("knowledge tools", () => {
    const entry: KnowledgeBrief = { id: MESSAGE_ID, kind: "rule", status: "proposed", uncertain: true, scope: "project", title: "Use pnpm", body: "Never npm.", tags: [], confidence: null, sources: [{ kind: "repo_file", ref: "web/CLAUDE.md:3", url: null }] };

    it("passes the calls on with defaults and shows uncertain entries as such, with their IDs", async () => {
      const caller = new RecordingCaller();
      caller.outcome = { ok: true, result: { tool: "knowledge_search", entries: [entry], total: 1 } };
      const { client, close } = await connectClient(caller);
      const result = await client.callTool({ name: "knowledge_search", arguments: { query: "pnpm" } });
      expect(caller.calls).toEqual([{ tool: "knowledge_search", input: { query: "pnpm", limit: 10 } }]);
      expect(textOf(result)).toContain(`[${MESSAGE_ID}] rule: Use pnpm (UNCERTAIN`);
      expect(textOf(result)).toContain("repo_file:web/CLAUDE.md:3");

      await client.callTool({ name: "knowledge_propose", arguments: { kind: "decision", title: "Use Postgres", body: "Because.", sourceKind: "repo_file", sourceRef: "docs/adr/1.md:1", relatesTo: [{ id: MESSAGE_ID, kind: "justifies" }] } });
      expect(caller.calls[1]).toEqual({
        tool: "knowledge_propose",
        input: { kind: "decision", title: "Use Postgres", body: "Because.", sourceKind: "repo_file", sourceRef: "docs/adr/1.md:1", relatesTo: [{ id: MESSAGE_ID, kind: "justifies" }] },
      });
      await close();
    });

    it("rejects invalid input before it reaches the host", async () => {
      const caller = new RecordingCaller();
      const { client, close } = await connectClient(caller);
      expect((await client.callTool({ name: "knowledge_get", arguments: { id: "nope" } })).isError).toBe(true);
      expect((await client.callTool({ name: "knowledge_propose", arguments: { kind: "opinion", title: "x", body: "y" } })).isError).toBe(true);
      expect((await client.callTool({ name: "knowledge_search", arguments: { query: "x", limit: 500 } })).isError).toBe(true);
      expect(caller.calls).toEqual([]);
      await close();
    });

    it("describes results for Claude, including gaps and redactions", () => {
      expect(describeResult({ tool: "knowledge_search", entries: [], total: 0 })).toContain("ask_human");
      expect(describeResult({ tool: "knowledge_rules", entries: [], })).toBe("No approved rules or decisions found.");
      expect(describeResult({ tool: "knowledge_related", related: [], truncated: false })).toBe("No related entries.");
      expect(describeResult({ tool: "knowledge_related", related: [{ direction: "in", kind: "justifies", depth: 1, path: [{ fromId: MESSAGE_ID, kind: "justifies", toId: MESSAGE_ID }], entry }], truncated: false })).toContain("this <- justifies");
      const far = describeResult({ tool: "knowledge_related", related: [{ direction: "in", kind: "justifies", depth: 2, path: [{ fromId: MESSAGE_ID, kind: "justifies", toId: MESSAGE_ID }, { fromId: MESSAGE_ID, kind: "implements", toId: MESSAGE_ID }], entry }], truncated: true });
      expect(far).toContain(`depth 2, path [${MESSAGE_ID}] justifies [${MESSAGE_ID}]; [${MESSAGE_ID}] implements`);
      expect(far).toContain("raise limit");
      expect(describeResult({ tool: "knowledge_insights", matched: 2, gaps: [{ entryId: MESSAGE_ID, title: "Export", kind: "requirement", reason: "requirement_not_implemented" }], contradictions: [], truncated: false })).toBe(
        `2 entries match the topic.\nGaps: \n- [${MESSAGE_ID}] requirement "Export": requirement_not_implemented\nContradictions: none`,
      );
      expect(describeResult({ tool: "knowledge_propose", id: MESSAGE_ID, status: "proposed", redacted: ["JWT"], created: true })).toBe(`Entry saved (ID ${MESSAGE_ID}). It waits for a human review. Secrets were replaced by [redacted]: JWT.`);
      expect(describeResult({ tool: "knowledge_propose", id: MESSAGE_ID, status: "approved", redacted: [], created: false })).toContain("already has this entry");
    });
  });

  it("caps the limit at 100 and rejects an unknown scope", async () => {
    const caller = new RecordingCaller();
    const { client, close } = await connectClient(caller);
    expect((await client.callTool({ name: "read_messages", arguments: { scope: "thread", limit: 500 } })).isError).toBe(true);
    expect((await client.callTool({ name: "read_messages", arguments: { scope: "project" } })).isError).toBe(true);
    expect(caller.calls).toEqual([]);
    await close();
  });

  it("turns a host error into a tool response with isError and the English message", async () => {
    const caller = new RecordingCaller();
    caller.outcome = { ok: false, error: "A question is already waiting for an answer." };
    const { client, close } = await connectClient(caller);
    const result = await client.callTool({ name: "ask_human", arguments: { question: "One more?" } });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe("A question is already waiting for an answer.");
    await close();
  });

  it("describes every result readably", () => {
    expect(describeResult({ tool: "post_message", messageId: MESSAGE_ID })).toBe(`Message saved (ID ${MESSAGE_ID}).`);
    expect(describeResult({ tool: "ask_human", messageId: MESSAGE_ID, answer: "Yes", author: null })).toBe("Answer from a human:\nYes");
  });
});

describe("Runner MCP: request_job and propose_plan (FR-MCP-04, FR-KOOR-03)", () => {
  it("passes request_job on to the host and reports job number and ID", async () => {
    const caller = new RecordingCaller();
    caller.outcome = { ok: true, result: { tool: "request_job", jobId: MESSAGE_ID, jobNumber: 7 } };
    const { client, close } = await connectClient(caller);
    const result = await client.callTool({ name: "request_job", arguments: { target: "graphics", instruction: "A sprite", dependsOnCurrent: true } });
    expect(caller.calls).toEqual([{ tool: "request_job", input: { target: "graphics", instruction: "A sprite", dependsOnCurrent: true } }]);
    expect(textOf(result)).toBe(`Task #7 created (ID ${MESSAGE_ID}).`);
    await close();
  });

  it("passes retry_job with an adjusted task on to the host", async () => {
    const caller = new RecordingCaller();
    caller.outcome = { ok: true, result: { tool: "retry_job", jobId: MESSAGE_ID, jobNumber: 9 } };
    const { client, close } = await connectClient(caller);
    const result = await client.callTool({ name: "retry_job", arguments: { job: 7, instruction: "Create sprite.png first" } });
    expect(caller.calls).toEqual([{ tool: "retry_job", input: { job: 7, instruction: "Create sprite.png first" } }]);
    expect(textOf(result)).toBe(`New attempt of #9 created (ID ${MESSAGE_ID}).`);
    await close();
  });

  it("rejects an invalid target in request_job without asking the host", async () => {
    const caller = new RecordingCaller();
    const { client, close } = await connectClient(caller);
    const result = await client.callTool({ name: "request_job", arguments: { target: "Graphics Team", instruction: "x" } });
    expect(caller.calls).toEqual([]);
    expect(result.isError).toBe(true);
    await close();
  });

  it("rejects a plan with a cycle without asking the host, and gives the reason in English", async () => {
    const caller = new RecordingCaller();
    const { client, close } = await connectClient(caller);
    const plan = {
      summary: "Cyclic",
      tasks: [
        { key: "a", target: "code", instruction: "a", dependsOn: ["b"] },
        { key: "b", target: "code", instruction: "b", dependsOn: ["a"] },
      ],
    };
    const result = await client.callTool({ name: "propose_plan", arguments: plan });
    expect(caller.calls).toEqual([]);
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("cycle");
    await close();
  });

  it("passes a valid plan on to the host", async () => {
    const caller = new RecordingCaller();
    const planId = "9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a";
    caller.outcome = { ok: true, result: { tool: "propose_plan", planId, status: "proposed" } };
    const { client, close } = await connectClient(caller);
    const result = await client.callTool({
      name: "propose_plan",
      arguments: { summary: "Graphics and code", tasks: [{ key: "sprite", target: "graphics", instruction: "Paint sprite", dependsOn: [] }, { key: "code", target: "code", instruction: "Integrate", dependsOn: ["sprite"] }] },
    });
    expect(caller.calls[0]).toMatchObject({ tool: "propose_plan", input: { summary: "Graphics and code" } });
    expect(textOf(result)).toContain("waiting for approval");
    await close();
  });

  it("describes the results of the two tools", () => {
    expect(describeResult({ tool: "propose_plan", planId: MESSAGE_ID, status: "executing" })).toContain("started");
    expect(describeResult({ tool: "request_job", jobId: MESSAGE_ID, jobNumber: 3 })).toBe(`Task #3 created (ID ${MESSAGE_ID}).`);
  });

  describe("Files", () => {
    const STAGED = "5f0c3a1e-2b4d-4e6f-8a9b-0c1d2e3f4a5b";
    const file = (path: string): ProjectFile => ({
      id: MESSAGE_ID,
      projectId: PROJECT,
      path,
      mimeType: "text/markdown; charset=utf-8",
      sizeBytes: 7,
      sha256: "0".repeat(64),
      updatedBy: { kind: "agent", jobId: null, jobNumber: 4, name: "Agent art-director" },
      createdAt: "2026-12-07T10:00:00.000Z",
      updatedAt: "2026-12-07T10:00:00.000Z",
    });

    function dirs(): { filesDir: string; work: string; cleanup: () => void } {
      const root = mkdtempSync(join(tmpdir(), "orca-mcp-"));
      return {
        filesDir: mkdtempSync(join(root, "files-")),
        work: mkdtempSync(join(root, "work-")),
        cleanup: () => {
          rmSync(root, { recursive: true, force: true });
        },
      };
    }

    it("write_file stages the file, calls the host with the name and cleans up afterwards", async () => {
      const { filesDir, work, cleanup } = dirs();
      writeFileSync(join(work, "note.md"), "# Hello");
      const caller = new RecordingCaller();
      let stagedContent = "";
      caller.onCall = (call) => {
        if (call.tool === "write_file") {
          stagedContent = readFileSync(join(filesDir, call.input.staged), "utf8");
        }
      };
      caller.outcome = { ok: true, result: { tool: "write_file", file: file("notes/note.md") } };
      const { client, close } = await connectClient(caller, { filesDir, cwd: work });
      const result = await client.callTool({ name: "write_file", arguments: { path: "notes/note.md", source: "note.md" } });
      expect(textOf(result)).toBe("File \"notes/note.md\" saved in Files (7 bytes, text/markdown; charset=utf-8, last by Agent art-director (Job #4)).");
      expect(caller.calls).toHaveLength(1);
      const [call] = caller.calls;
      expect(call?.tool === "write_file" ? call.input.path : undefined).toBe("notes/note.md");
      expect(call?.tool === "write_file" ? call.input.staged : undefined).toMatch(/^[0-9a-f-]{36}$/);
      expect(stagedContent).toBe("# Hello");
      expect(readdirSync(filesDir)).toEqual([]);
      await close();
      cleanup();
    });

    it("write_file reports a missing source and an invalid path without asking the host", async () => {
      const { filesDir, work, cleanup } = dirs();
      const caller = new RecordingCaller();
      const { client, close } = await connectClient(caller, { filesDir, cwd: work });
      const missing = await client.callTool({ name: "write_file", arguments: { path: "a.txt", source: "missing.txt" } });
      expect(missing.isError).toBe(true);
      expect(textOf(missing)).toBe(`The file "${join(work, "missing.txt")}" does not exist.`);
      const invalid = await client.callTool({ name: "write_file", arguments: { path: "../a.txt", source: "missing.txt" } });
      expect(invalid.isError).toBe(true);
      expect(caller.calls).toEqual([]);
      await close();
      cleanup();
    });

    it("read_file copies the staged file to the target", async () => {
      const { filesDir, work, cleanup } = dirs();
      const caller = new RecordingCaller();
      caller.onCall = () => {
        writeFileSync(join(filesDir, STAGED), "# Hello");
      };
      caller.outcome = { ok: true, result: { tool: "read_file", file: file("notes/note.md"), staged: STAGED } };
      const { client, close } = await connectClient(caller, { filesDir, cwd: work });
      const result = await client.callTool({ name: "read_file", arguments: { path: "notes/note.md", target: "copy/note.md" } });
      expect(textOf(result)).toContain(`is now in ${join(work, "copy/note.md")}.`);
      expect(readFileSync(join(work, "copy/note.md"), "utf8")).toBe("# Hello");
      expect(readdirSync(filesDir)).toEqual([]);
      await close();
      cleanup();
    });

    it("reports missing Files when the runner has no staging folder", async () => {
      const caller = new RecordingCaller();
      const { client, close } = await connectClient(caller);
      const result = await client.callTool({ name: "read_file", arguments: { path: "a.txt" } });
      expect(result.isError).toBe(true);
      expect(textOf(result)).toMatch(/^Files is not available in this runner/);
      await close();
    });

    it("describes a list as JSON", () => {
      const text = describeResult({ tool: "list_files", files: [file("a.md")] });
      expect(JSON.parse(text)).toEqual([{ path: "a.md", size: 7, type: "text/markdown; charset=utf-8", by: "Agent art-director (Job #4)", updatedAt: "2026-12-07T10:00:00.000Z" }]);
      expect(describeResult({ tool: "list_files", files: [] })).toMatch(/^Files is empty/);
    });
  });
});
