import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import type { AgentSocketCall, AgentSocketOutcome, ProjectFile } from "@orca/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findReference } from "@orca/protocol";
import { readReference } from "../src/references.js";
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
    private readonly store: ReadonlyMap<string, { file: ProjectFile; content: string }>,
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

  it("names the known references when one is missing", async () => {
    const caller = new FilesCaller(filesDir, storeOf([["references/mira/reference.json", "application/json", sheet]]));
    const result = await readReference(caller, filesDir, readDir, "unavailable", { reference: "bob" });
    expect(result.isError).toBe(true);
    expect(result.content).toEqual([{ type: "text", text: "There is no reference \"bob\". Known: mira." }]);
  });

  it("finds a reference by slug or display name", () => {
    const reference = { slug: "old-bob", sheet: { version: 1 as const, name: "Old Bob", kind: "character" as const, description: "", traits: [], palette: [], promptTemplate: "" }, problem: null, images: [], files: [], updatedAt: "2026-12-16T10:00:00.000Z" };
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
