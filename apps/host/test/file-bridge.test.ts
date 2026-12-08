import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, existsSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HOST_ID_HEADER, type ProjectFile, UPLOAD_HEADER } from "@orca/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FileBridge } from "../src/file-bridge.js";
import { JOB_ID } from "./fakes-job.js";

const HOST_ID = "3c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f";
const TOKEN = "geheim";
const STAGED = "5f0c3a1e-2b4d-4e6f-8a9b-0c1d2e3f4a5b";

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

/** Ein Server, der die Host-Endpunkte der Ablage nachbildet (Dateien im Speicher). */
function fakeServer(store: Map<string, Buffer>, seen: IncomingMessage[]): Server {
  return createServer((request: IncomingMessage, response: ServerResponse) => {
    seen.push(request);
    const url = new URL(request.url ?? "/", "http://localhost");
    const json = (status: number, body: unknown): void => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    };
    if (request.headers[HOST_ID_HEADER] !== HOST_ID || request.headers.authorization !== `Bearer ${TOKEN}`) {
      json(401, { message: "Host nicht angemeldet." });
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
        json(404, { message: `In der Ablage gibt es keine Datei «${path}».` });
        return;
      }
      response.writeHead(200, { "content-type": "application/octet-stream" });
      response.end(bytes);
      return;
    }
    if (request.method === "PUT" && url.pathname === `${base}/content`) {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        if (path.includes("..")) {
          json(400, { message: "Ungültige Anfrage.", issues: [{ path: "path", message: "«.» und «..» sind im Pfad nicht erlaubt." }] });
          return;
        }
        const bytes = Buffer.concat(chunks);
        store.set(path, bytes);
        json(200, fileOf(path, bytes.length));
      });
      return;
    }
    json(404, { message: "Nicht gefunden." });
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

  it("lädt eine bereitgelegte Datei hoch und entfernt sie danach", async () => {
    writeFileSync(join(staging, STAGED), "Entwurf");
    const outcome = await bridge.handle(JOB_ID, staging, { tool: "write_file", input: { path: "art/entwurf.txt", staged: STAGED } });
    expect(outcome).toMatchObject({ ok: true, result: { tool: "write_file", file: { path: "art/entwurf.txt", sizeBytes: 7 } } });
    expect(store.get("art/entwurf.txt")?.toString()).toBe("Entwurf");
    expect(existsSync(join(staging, STAGED))).toBe(false);
    expect(seen.at(-1)?.headers[UPLOAD_HEADER]).toBe("1");
  });

  it("folgt beim Hochladen keinem Symlink", async () => {
    const secret = join(staging, "..", `geheim-${STAGED}`);
    writeFileSync(secret, "geheim");
    symlinkSync(secret, join(staging, STAGED));
    const outcome = await bridge.handle(JOB_ID, staging, { tool: "write_file", input: { path: "x.txt", staged: STAGED } });
    expect(outcome).toEqual({ ok: false, error: "Die bereitgelegte Datei fehlt oder ist keine normale Datei." });
    expect(store.size).toBe(0);
    rmSync(secret);
  });

  it("legt eine gelesene Datei unter einem neuen Namen bereit", async () => {
    store.set("notizen.md", Buffer.from("# Hallo"));
    const outcome = await bridge.handle(JOB_ID, staging, { tool: "read_file", input: { path: "notizen.md" } });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok || outcome.result.tool !== "read_file") {
      throw new Error("unerwartet");
    }
    expect(outcome.result.file.path).toBe("notizen.md");
    expect(readFileSync(join(staging, outcome.result.staged), "utf8")).toBe("# Hallo");
  });

  it("listet mit Präfix und meldet Fehler des Servers auf Deutsch", async () => {
    store.set("a/eins.txt", Buffer.from("1"));
    store.set("b/zwei.txt", Buffer.from("2"));
    const listed = await bridge.handle(JOB_ID, staging, { tool: "list_files", input: { prefix: "a/" } });
    expect(listed).toMatchObject({ ok: true, result: { tool: "list_files", files: [{ path: "a/eins.txt" }] } });

    const missing = await bridge.handle(JOB_ID, staging, { tool: "read_file", input: { path: "fehlt.txt" } });
    expect(missing).toEqual({ ok: false, error: "In der Ablage gibt es keine Datei «fehlt.txt»." });
  });

  it("meldet einen nicht erreichbaren Server", async () => {
    const offline = new FileBridge({ serverUrl: "http://127.0.0.1:1", hostId: HOST_ID, hostToken: TOKEN });
    const outcome = await offline.handle(JOB_ID, staging, { tool: "list_files", input: {} });
    expect(outcome.ok).toBe(false);
    expect(!outcome.ok && outcome.error).toMatch(/^Der hello-orca-Server ist nicht erreichbar/);
  });
});
