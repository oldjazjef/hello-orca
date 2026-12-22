import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import type { AgentSocketCall, AgentSocketOutcome, ProjectFile } from "@orca/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findReference, ReferenceSheet } from "@orca/protocol";
import { readReference, recordReference } from "../src/references.js";
import { createRunnerMcpServer } from "../src/server.js";
import type { AgentCaller } from "../src/socket-client.js";

const PROJECT = "3f1c2d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f";

function file(path: string, mimeType: string, content: string): ProjectFile {
  return {
    id: randomUUID(),
    projectId: PROJECT,
    path,
    mimeType,
    sizeBytes: Buffer.byteLength(content),
    sha256: "0".repeat(64),
    updatedBy: { kind: "user", userId: null, name: "Eme" },
    createdAt: "2026-12-16T10:00:00.000Z",
    updatedAt: "2026-12-16T10:00:00.000Z",
  };
}

/** Fake host with a small Files: lists by prefix and stages files into `filesDir` like the host does. */
class FilesCaller implements AgentCaller {
  readonly calls: AgentSocketCall[] = [];
  constructor(
    private readonly filesDir: string,
    private readonly store: Map<string, { file: ProjectFile; content: string }>,
  ) {}

  call(call: AgentSocketCall): Promise<AgentSocketOutcome> {
    this.calls.push(call);
    if (call.tool === "list_files") {
      const prefix = call.input.prefix ?? "";
      const files = [...this.store.values()].map((entry) => entry.file).filter((entry) => entry.path.startsWith(prefix));
      return Promise.resolve({ ok: true, result: { tool: "list_files", files } });
    }
    if (call.tool === "read_file") {
      const entry = this.store.get(call.input.path);
      if (entry === undefined) {
        return Promise.resolve({ ok: false, error: "missing" });
      }
      const staged = randomUUID();
      writeFileSync(join(this.filesDir, staged), entry.content);
      return Promise.resolve({ ok: true, result: { tool: "read_file", file: entry.file, staged } });
    }
    if (call.tool === "write_file") {
      const content = readFileSync(join(this.filesDir, call.input.staged), "utf8");
      const written = file(call.input.path, "application/json", content);
      this.store.set(call.input.path, { file: written, content });
      return Promise.resolve({ ok: true, result: { tool: "write_file", file: written } });
    }
    return Promise.resolve({ ok: false, error: "unexpected" });
  }
}

const sheet = JSON.stringify({ name: "Mira", kind: "character", description: "Apprentice mage.", traits: ["red hair"], palette: ["#d9452b"], promptTemplate: "Sprite of Mira, {pose}, {mood}." });

function storeOf(entries: readonly [string, string, string][]): Map<string, { file: ProjectFile; content: string }> {
  return new Map(entries.map(([path, mimeType, content]) => [path, { file: file(path, mimeType, content), content }]));
}

describe("Runner MCP: references", () => {
  let root: string;
  let filesDir: string;
  let readDir: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "orca-refs-"));
    filesDir = join(root, "staged");
    readDir = join(root, "read");
    mkdirSync(filesDir, { recursive: true });
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("returns sheet, filled template and images, and copies all reference files into the container", async () => {
    const caller = new FilesCaller(
      filesDir,
      storeOf([
        ["references/mira/reference.json", "application/json", sheet],
        ["references/mira/front.png", "image/png", "PNG-FRONT"],
        ["references/mira/notes.txt", "text/plain", "style notes"],
      ]),
    );
    const result = CallToolResultSchema.parse(await readReference(caller, filesDir, readDir, "unavailable", { reference: "MIRA", values: { pose: "running" } }));
    const images = result.content.filter((part) => part.type === "image");
    expect(images).toEqual([{ type: "image", data: Buffer.from("PNG-FRONT").toString("base64"), mimeType: "image/png" }]);
    const text = result.content.map((part) => (part.type === "text" ? part.text : "")).join("");
    expect(text).toContain("Reference \"Mira\" (character, slug mira).");
    expect(text).toContain("- red hair");
    expect(text).toContain("Palette (use only these colours): #d9452b");
    expect(text).toContain("(open placeholders: {mood}):\nSprite of Mira, running, {mood}.");
    expect(readFileSync(join(readDir, "references", "mira", "front.png"), "utf8")).toBe("PNG-FRONT");
    expect(readFileSync(join(readDir, "references", "mira", "notes.txt"), "utf8")).toBe("style notes");
    expect(text).toContain(`Other reference files (read them, e.g. guides or templates):\n- ${join(readDir, "references", "mira", "notes.txt")}`);
    // Staged copies are cleaned up.
    expect(readdirSync(filesDir)).toEqual([]);
  });

  it("says how to open what the sheet points to with @ref:, @board: and @file:", async () => {
    const pointing = JSON.stringify({ name: "Mira", kind: "character", description: "Sister of @ref:bob, see @ref:mira.", context: "Drawn on @board:level-ideas.", traits: ['Cloak as in @file:"drafts/my cloak.png"'], palette: [], promptTemplate: "" });
    const caller = new FilesCaller(filesDir, storeOf([["references/mira/reference.json", "application/json", pointing]]));
    const result = CallToolResultSchema.parse(await readReference(caller, filesDir, readDir, "unavailable", { reference: "mira" }));
    const text = result.content.map((part) => (part.type === "text" ? part.text : "")).join("");
    expect(text).toContain('- @ref:bob: another reference; read it with mcp__orca__read_reference (reference: "bob").');
    expect(text).toContain('- @board:level-ideas: a board; look at it with mcp__orca__board_view and read it with mcp__orca__board_read (board: "level-ideas").');
    expect(text).toContain('- @file:"drafts/my cloak.png": a file in Files; fetch it with mcp__orca__read_file (path: "drafts/my cloak.png").');
    expect(text).not.toContain("- @ref:mira:");
  });

  it("names the known references when one is missing", async () => {
    const caller = new FilesCaller(filesDir, storeOf([["references/mira/reference.json", "application/json", sheet]]));
    const result = await readReference(caller, filesDir, readDir, "unavailable", { reference: "bob" });
    expect(result.isError).toBe(true);
    expect(result.content).toEqual([{ type: "text", text: "There is no reference \"bob\". Known: mira." }]);
  });

  it("reads files the sheet links outside its folder; same names do not overwrite each other", async () => {
    const linking = JSON.stringify({ name: "Mira", kind: "character", linkedFiles: ["art/front.png", "art/deleted.png"] });
    const caller = new FilesCaller(
      filesDir,
      storeOf([
        ["references/mira/reference.json", "application/json", linking],
        ["references/mira/front.png", "image/png", "INSIDE"],
        ["art/front.png", "image/png", "LINKED"],
        ["art/front.png.txt", "text/plain", "unrelated"],
      ]),
    );
    const result = CallToolResultSchema.parse(await readReference(caller, filesDir, readDir, "unavailable", { reference: "mira" }));
    expect(result.content.filter((part) => part.type === "image")).toHaveLength(2);
    expect(readdirSync(join(readDir, "references", "mira")).sort()).toEqual(["front-2.png", "front.png"]);
    expect(readFileSync(join(readDir, "references", "mira", "front.png"), "utf8")).toBe("INSIDE");
    expect(readFileSync(join(readDir, "references", "mira", "front-2.png"), "utf8")).toBe("LINKED");
  });

  it("finds a reference by slug or display name", () => {
    const reference = { slug: "old-bob", sheet: { version: 1 as const, name: "Old Bob", kind: "character" as const, description: "", context: "", traits: [], decisions: [], palette: [], promptTemplate: "", linkedFiles: [], history: [] }, problem: null, images: [], files: [], updatedAt: "2026-12-16T10:00:00.000Z" };
    expect(findReference([reference], "old-bob")).toBe(reference);
    expect(findReference([reference], " old bob ")).toBe(reference);
    expect(findReference([reference], "bob")).toBeUndefined();
  });

  it("offers list_references and read_reference in the Files group", async () => {
    const caller = new FilesCaller(filesDir, storeOf([["references/mira/reference.json", "application/json", sheet]]));
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createRunnerMcpServer(caller, { filesDir, groups: ["scratchpad"] });
    await server.connect(serverTransport);
    const client = new Client({ name: "test", version: "0.0.0" });
    await client.connect(clientTransport);
    const names = (await client.listTools()).tools.map((tool) => tool.name);
    expect(names).toContain("list_references");
    expect(names).toContain("read_reference");
    const listed = CallToolResultSchema.parse(await client.callTool({ name: "list_references", arguments: {} }));
    expect(JSON.parse(listed.content[0]?.type === "text" ? listed.content[0].text : "")).toEqual([{ slug: "mira", name: "Mira", kind: "character", images: 0 }]);
    await client.close();
    await server.close();

    const [otherClientTransport, otherServerTransport] = InMemoryTransport.createLinkedPair();
    const withoutFiles = createRunnerMcpServer(caller, { filesDir, groups: ["board"] });
    await withoutFiles.connect(otherServerTransport);
    const otherClient = new Client({ name: "test", version: "0.0.0" });
    await otherClient.connect(otherClientTransport);
    expect((await otherClient.listTools()).tools.map((tool) => tool.name)).not.toContain("read_reference");
    await otherClient.close();
    await withoutFiles.close();
  });
});

describe("Runner MCP: record_reference", () => {
  let root: string;
  let filesDir: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "orca-refs-"));
    filesDir = join(root, "staged");
    mkdirSync(filesDir, { recursive: true });
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("adds a decision, a rule, background and a note with author and history, and read_reference shows them", async () => {
    const store = storeOf([["references/mira/reference.json", "application/json", sheet]]);
    const caller = new FilesCaller(filesDir, store);
    const result = await recordReference(caller, filesDir, "unavailable", "Agent (job #12)", {
      reference: "Mira",
      decision: { decision: "Mira wears no hat", reason: "The hat hid her face in small sprites." },
      rule: "no hat",
      context: "Drawn first for the forest level.",
      note: "Made the run cycle, approved in review.",
    });
    expect(result.isError).toBeUndefined();
    const saved = ReferenceSheet.parse(JSON.parse(store.get("references/mira/reference.json")?.content ?? ""));
    expect(saved.traits).toEqual(["red hair", "no hat"]);
    expect(saved.context).toBe("Drawn first for the forest level.");
    expect(saved.decisions).toMatchObject([{ by: "Agent (job #12)", decision: "Mira wears no hat", reason: "The hat hid her face in small sprites." }]);
    expect(saved.history.map((entry) => entry.kind)).toEqual(["decision", "rule", "context", "note"]);
    expect(readdirSync(filesDir)).toEqual([]);

    const read = CallToolResultSchema.parse(await readReference(caller, filesDir, join(root, "read"), "unavailable", { reference: "mira" }));
    const text = read.content.map((part) => (part.type === "text" ? part.text : "")).join("");
    expect(text).toContain("Background:\nDrawn first for the forest level.");
    expect(text).toMatch(/Decisions \(respect them.*\n- \d{4}-\d{2}-\d{2} by Agent \(job #12\): Mira wears no hat \(why: The hat hid her face in small sprites\.\)/);
    expect(text).toContain(": note: Made the run cycle, approved in review.");
  });

  it("refuses an empty record and an unknown reference", async () => {
    const caller = new FilesCaller(filesDir, storeOf([["references/mira/reference.json", "application/json", sheet]]));
    expect((await recordReference(caller, filesDir, "unavailable", "Agent", { reference: "mira" })).isError).toBe(true);
    expect((await recordReference(caller, filesDir, "unavailable", "Agent", { reference: "bob", note: "x" })).isError).toBe(true);
  });
});

describe("Runner MCP: review verdicts", () => {
  it("tells the agent which images were rejected, with comments and marks", async () => {
    const { describeResult } = await import("../src/server.js");
    const text = describeResult({
      tool: "request_review",
      messageId: "6c1a8b1f-9a1f-4d64-9a7e-2e3f4a5b6c7d",
      author: "Eme",
      comment: "Close.",
      images: [
        { path: "art/1.png", approved: true, comment: "", marks: [] },
        { path: "art/2.png", approved: false, comment: "Hair is brown", marks: [{ x: 0.4, y: 0.12 }] },
      ],
    });
    expect(text).toBe(
      [
        "Verdicts from Eme:",
        "Review: 1 of 2 images approved.",
        "1. art/1.png: approved",
        "2. art/2.png: REJECTED — Hair is brown",
        "   mark 1 at 40% from the left, 12% from the top",
        "Overall comment: Close.",
        "Rework the rejected images (keep the approved ones), then request a new review with request_review.",
      ].join("\n"),
    );
    expect(describeResult({ tool: "request_review", messageId: "6c1a8b1f-9a1f-4d64-9a7e-2e3f4a5b6c7d", author: null, comment: "Fine", images: null })).toBe("Answer from a human (no verdicts per image):\nFine");
  });
});
