import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, existsSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HOST_ID_HEADER, type ProjectFile, UPLOAD_HEADER } from "@orca/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FileBridge } from "../src/file-bridge.js";
import { JOB_ID } from "./fakes-job.js";

const HOST_ID = "3c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f";
const TOKEN = "secret";
const STAGED = "5f0c3a1e-2b4d-4e6f-8a9b-0c1d2e3f4a5b";
const BOARD_A = "6a0c3a1e-2b4d-4e6f-8a9b-0c1d2e3f4a5b";
const BOARD_B = "7b0c3a1e-2b4d-4e6f-8a9b-0c1d2e3f4a5b";

function fileOf(path: string, size: number): ProjectFile {
  return {
    id: "8a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
    projectId: "9b2c3d4e-5f6a-4b7c-8d9e-0f1a2b3c4d5e",
    path,
    mimeType: "text/plain; charset=utf-8",
    sizeBytes: size,
    sha256: "0".repeat(64),
    updatedBy: { kind: "agent", jobId: JOB_ID, jobNumber: 1, name: "Agent art-director" },
    createdAt: "2026-12-07T10:00:00.000Z",
    updatedAt: "2026-12-07T10:00:00.000Z",
  };
}

/** A server that mimics the host endpoints of Files (files in memory). */
function fakeServer(store: Map<string, Buffer>, seen: IncomingMessage[]): Server {
  return createServer((request: IncomingMessage, response: ServerResponse) => {
    seen.push(request);
    const url = new URL(request.url ?? "/", "http://localhost");
    const json = (status: number, body: unknown): void => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    };
    if (request.headers[HOST_ID_HEADER] !== HOST_ID || request.headers.authorization !== `Bearer ${TOKEN}`) {
      json(401, { message: "Host not signed in." });
      return;
    }
    const boardBase = `/api/host/jobs/${JOB_ID}/board`;
    const summary = (name: string) => ({ id: name === "Board" ? BOARD_A : BOARD_B, name, elementCount: 0, version: 0, createdAt: "2026-12-07T10:00:00.000Z", updatedAt: "2026-12-07T10:00:00.000Z" });
    if (request.method === "GET" && url.pathname === boardBase) {
      json(200, { board: summary(url.searchParams.get("board") ?? "Board"), version: 0, elements: [], events: [] });
      return;
    }
    if (request.method === "POST" && url.pathname === `${boardBase}/boards`) {
      json(201, summary("Characters"));
      return;
    }
    if (request.method === "GET" && url.pathname === `${boardBase}/list`) {
      json(200, { boards: [summary("Board"), summary("Characters")] });
      return;
    }
    const base = `/api/host/jobs/${JOB_ID}/files`;
    const path = url.searchParams.get("path") ?? "";
    if (request.method === "GET" && url.pathname === base) {
      const prefix = url.searchParams.get("prefix") ?? "";
      const files = [...store.entries()].filter(([key]) => key.startsWith(prefix)).map(([key, bytes]) => fileOf(key, bytes.length));
      json(200, { files, usedBytes: 0, quotaBytes: 100, fileMaxBytes: 100 });
      return;
    }
    if (request.method === "GET" && url.pathname === `${base}/content`) {
      const bytes = store.get(path);
      if (bytes === undefined) {
        json(404, { message: `There is no file "${path}" in Files.` });
        return;
      }
      response.writeHead(200, { "content-type": "application/octet-stream" });
      response.end(bytes);
      return;
    }
    if (request.method === "DELETE" && url.pathname === `${base}/content`) {
      // Like the server's JsonOnlyGuard: modifying requests need this content type even without a body.
      if (request.headers["content-type"] !== "application/json") {
        json(415, { message: "Modifying requests must use Content-Type application/json." });
        return;
      }
      store.delete(path);
      response.writeHead(204);
      response.end();
      return;
    }
    if (request.method === "PUT" && url.pathname === `${base}/content`) {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        if (path.includes("..")) {
          json(400, { message: "Invalid request.", issues: [{ path: "path", message: "\".\" and \"..\" are not allowed in the path." }] });
          return;
        }
        const bytes = Buffer.concat(chunks);
        store.set(path, bytes);
        json(200, fileOf(path, bytes.length));
      });
      return;
    }
    json(404, { message: "Not found." });
  });
}

describe("FileBridge", () => {
  let staging: string;
  let server: Server;
  let bridge: FileBridge;
  const store = new Map<string, Buffer>();
  const seen: IncomingMessage[] = [];

  beforeEach(async () => {
    staging = mkdtempSync(join(tmpdir(), "orca-staging-"));
    store.clear();
    seen.length = 0;
    server = fakeServer(store, seen);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = typeof address === "object" && address !== null ? address.port : 0;
    bridge = new FileBridge({ serverUrl: `http://127.0.0.1:${String(port)}`, hostId: HOST_ID, hostToken: TOKEN });
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => { resolve(); }));
    rmSync(staging, { recursive: true, force: true });
  });

  it("uploads a staged file and removes it afterwards", async () => {
    writeFileSync(join(staging, STAGED), "Draft");
    const outcome = await bridge.handle(JOB_ID, staging, { tool: "write_file", input: { path: "art/draft.txt", staged: STAGED } });
    expect(outcome).toMatchObject({ ok: true, result: { tool: "write_file", file: { path: "art/draft.txt", sizeBytes: 5 } } });
    expect(store.get("art/draft.txt")?.toString()).toBe("Draft");
    expect(existsSync(join(staging, STAGED))).toBe(false);
    expect(seen.at(-1)?.headers[UPLOAD_HEADER]).toBe("1");
  });

  it("does not follow a symlink when uploading", async () => {
    const secret = join(staging, "..", `secret-${STAGED}`);
    writeFileSync(secret, "secret");
    symlinkSync(secret, join(staging, STAGED));
    const outcome = await bridge.handle(JOB_ID, staging, { tool: "write_file", input: { path: "x.txt", staged: STAGED } });
    expect(outcome).toEqual({ ok: false, error: "The staged file is missing or is not a regular file." });
    expect(store.size).toBe(0);
    rmSync(secret);
  });

  it("stages a read file under a new name", async () => {
    store.set("notes.md", Buffer.from("# Hello"));
    const outcome = await bridge.handle(JOB_ID, staging, { tool: "read_file", input: { path: "notes.md" } });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok || outcome.result.tool !== "read_file") {
      throw new Error("unexpected");
    }
    expect(outcome.result.file.path).toBe("notes.md");
    expect(readFileSync(join(staging, outcome.result.staged), "utf8")).toBe("# Hello");
  });

  it("deletes a file from Files", async () => {
    store.set("drafts/old.png", Buffer.from("old"));
    const outcome = await bridge.handle(JOB_ID, staging, { tool: "delete_file", input: { path: "drafts/old.png" } });
    expect(outcome).toEqual({ ok: true, result: { tool: "delete_file", path: "drafts/old.png" } });
    expect(store.has("drafts/old.png")).toBe(false);
  });

  it("lists with a prefix and reports server errors in English", async () => {
    store.set("a/one.txt", Buffer.from("1"));
    store.set("b/two.txt", Buffer.from("2"));
    const listed = await bridge.handle(JOB_ID, staging, { tool: "list_files", input: { prefix: "a/" } });
    expect(listed).toMatchObject({ ok: true, result: { tool: "list_files", files: [{ path: "a/one.txt" }] } });

    const missing = await bridge.handle(JOB_ID, staging, { tool: "read_file", input: { path: "missing.txt" } });
    expect(missing).toEqual({ ok: false, error: "There is no file \"missing.txt\" in Files." });
  });

  it("reads the chosen board and lists all boards", async () => {
    const outcome = await bridge.handle(JOB_ID, staging, { tool: "board_read", input: { board: "Characters" } });
    expect(outcome).toMatchObject({ ok: true, result: { tool: "board_read", board: { board: { name: "Characters" } }, boards: [{ name: "Board" }, { name: "Characters" }] } });
    expect(seen[0]?.url).toBe(`/api/host/jobs/${JOB_ID}/board?board=Characters`);
  });

  it("creates a board and lists all boards", async () => {
    const outcome = await bridge.handle(JOB_ID, staging, { tool: "board_create", input: { name: "Characters" } });
    expect(outcome).toMatchObject({ ok: true, result: { tool: "board_create", board: { name: "Characters" }, boards: [{ name: "Board" }, { name: "Characters" }] } });
    expect(seen[0]?.method).toBe("POST");
    expect(seen[0]?.url).toBe(`/api/host/jobs/${JOB_ID}/board/boards`);
  });

  it("reports an unreachable server", async () => {
    const offline = new FileBridge({ serverUrl: "http://127.0.0.1:1", hostId: HOST_ID, hostToken: TOKEN });
    const outcome = await offline.handle(JOB_ID, staging, { tool: "list_files", input: {} });
    expect(outcome.ok).toBe(false);
    expect(!outcome.ok && outcome.error).toMatch(/^The hello-orca server is not reachable/);
  });
});
