import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BoardChangesResponse,
  BoardOpsResponse,
  ChatMessageListResponse,
  MoveFilesResponse,
  type MoveItem,
  ProjectFile,
  ProjectFileListResponse,
  type ProjectReference,
  ProjectReferenceListResponse,
  UPLOAD_HEADER,
} from "@orca/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { databaseUrl, setupAdmin, startServer, type TestResponse, type TestServer } from "./helpers.js";
import { createProject } from "./work-helpers.js";

process.env["ORCA_LOGIN_RATE_LIMIT"] = "1000";
const dataDir = mkdtempSync(join(tmpdir(), "orca-file-moves-"));
process.env["ORCA_DATA_DIR"] = dataDir;

describe.skipIf(databaseUrl === undefined)("Renaming and moving in Files (with Postgres)", () => {
  let server: TestServer;
  let owner: string;
  let workspaceId: string;
  let projectId: string;

  beforeAll(async () => {
    server = await startServer();
  });

  afterAll(async () => {
    await server.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await server.truncate();
    ({ cookie: owner, workspaceId } = await setupAdmin(server));
    projectId = await createProject(server, owner, workspaceId);
  });

  const base = () => `/api/workspaces/${workspaceId}/projects/${projectId}`;

  async function upload(path: string, body = path): Promise<ProjectFile> {
    const res = await fetch(`${server.baseUrl}${base()}/files/content?path=${encodeURIComponent(path)}`, {
      method: "PUT",
      headers: { cookie: owner, "content-type": "application/octet-stream", [UPLOAD_HEADER]: "1" },
      body,
    });
    return ProjectFile.parse(await res.json());
  }

  async function list(): Promise<ProjectFileListResponse> {
    return ProjectFileListResponse.parse((await server.request("GET", `${base()}/files`, { cookie: owner })).body);
  }

  async function paths(): Promise<string[]> {
    return (await list()).files.map((file) => file.path);
  }

  function move(...items: MoveItem[]): Promise<TestResponse> {
    return server.request("POST", `${base()}/files/move`, { cookie: owner, body: { items } });
  }

  async function references(): Promise<ProjectReference[]> {
    return ProjectReferenceListResponse.parse((await server.request("GET", `${base()}/references`, { cookie: owner })).body).references;
  }

  it("renames a file with its ID, author and content, and moves folders", async () => {
    const file = await upload("drafts/logo.png", "PNG");
    await upload("drafts/deep/a.txt");
    await upload("drafts_2/b.txt");
    expect(MoveFilesResponse.parse((await move({ kind: "file", fileId: file.id, to: "drafts/logo.txt" })).body)).toEqual({ movedFiles: 1, updatedReferences: [] });
    expect((await list()).files.find((entry) => entry.id === file.id)).toMatchObject({ path: "drafts/logo.txt", mimeType: "text/plain; charset=utf-8", updatedAt: file.updatedAt, updatedBy: { name: "Ada Admin" } });
    const download = await fetch(`${server.baseUrl}${base()}/files/${file.id}/content`, { headers: { cookie: owner } });
    expect(await download.text()).toBe("PNG");

    expect((await move({ kind: "folder", from: "drafts", to: "archive/drafts" })).status).toBe(200);
    expect(await paths()).toEqual(["archive/drafts/deep/a.txt", "archive/drafts/logo.txt", "drafts_2/b.txt"]);
  });

  it("moves everything or nothing and only within the project", async () => {
    const one = await upload("one.txt");
    await upload("two.txt");
    const taken = await move({ kind: "file", fileId: one.id, to: "sub/one.txt" }, { kind: "file", fileId: one.id, to: "two.txt" });
    expect(taken.status).toBe(409);
    expect((await move({ kind: "folder", from: "nothing", to: "x" })).status).toBe(404);
    expect((await move({ kind: "file", fileId: one.id, to: "../x" })).status).toBe(400);
    expect((await server.request("POST", `${base()}/files/move`, { body: { items: [{ kind: "file", fileId: one.id, to: "x" }] } })).status).toBe(401);
    const other = await createProject(server, owner, workspaceId, "Other");
    const foreign = await server.request("POST", `/api/workspaces/${workspaceId}/projects/${other}/files/move`, { cookie: owner, body: { items: [{ kind: "file", fileId: one.id, to: "x" }] } });
    expect(foreign.status).toBe(404);
    expect(await paths()).toEqual(["one.txt", "two.txt"]);
  });

  it("marks referenced files and updates the reference when they move", async () => {
    await server.request("PUT", `${base()}/references/mira`, { cookie: owner, body: { name: "Mira", kind: "character", context: "Pose as in art/run.png." } });
    const front = await upload("references/mira/front.png");
    const run = await upload("art/run.png");
    await upload("art/other.png");
    const usesOf = async (id: string) => (await list()).references.filter((use) => use.fileId === id).map((use) => `${use.slug}:${use.name}`);
    expect(await usesOf(run.id)).toEqual(["mira:Mira"]);
    expect((await list()).references).toHaveLength(3);

    const res = await move({ kind: "folder", from: "art", to: "final" }, { kind: "file", fileId: front.id, to: "sheets/mira-front.png" });
    expect(MoveFilesResponse.parse(res.body)).toEqual({ movedFiles: 3, updatedReferences: [{ slug: "mira", name: "Mira" }] });
    const [mira] = await references();
    expect(mira?.sheet).toMatchObject({ context: "Pose as in final/run.png.", linkedFiles: ["sheets/mira-front.png"] });
    expect(mira?.sheet?.history.at(-1)).toMatchObject({ by: "Ada Admin", kind: "note", text: "Moved art → final; references/mira/front.png → sheets/mira-front.png" });
    expect(mira?.images.map((image) => image.path)).toEqual(["sheets/mira-front.png"]);
    expect(await usesOf(front.id)).toEqual(["mira:Mira"]);
    // The replaced sheet leaves no bytes behind: three images and one sheet.
    expect(readdirSync(join(dataDir, "files", projectId))).toHaveLength(4);
  });

  it("renames a reference and keeps its knowledge entries", async () => {
    const decision = { decision: "references/mira/front.png is the model", reason: "" };
    await server.request("PUT", `${base()}/references/mira`, { cookie: owner, body: { name: "Mira", kind: "character", decisions: [decision] } });
    await upload("references/mira/front.png");
    const entries = async () =>
      (await server.sql<{ id: string; ref: string; status: string; title: string }[]>`SELECT e.id, s.ref, e.status, e.title FROM knowledge_entries e JOIN knowledge_sources s ON s.entry_id = e.id ORDER BY s.ref`).map((row) => ({ ...row }));
    await expect.poll(async () => (await entries()).length, { timeout: 3000 }).toBe(2);
    const before = await entries();

    expect((await move({ kind: "folder", from: "references/mira", to: "elsewhere" })).status).toBe(400);
    expect((await move({ kind: "folder", from: "references/mira", to: "references/mira-mage" })).status).toBe(200);
    expect((await references()).map((reference) => reference.slug)).toEqual(["mira-mage"]);
    await expect.poll(async () => (await entries())[1]?.title, { timeout: 3000 }).toBe("references/mira-mage/front.png is the model");
    const after = await entries();
    expect(after.map((entry) => entry.id)).toEqual(before.map((entry) => entry.id));
    expect(after.map((entry) => entry.status)).toEqual(["approved", "approved"]);
    expect(after[0]?.ref).toBe("mira-mage");
  });

  it("updates images on boards and attachments in the chat", async () => {
    const image = await upload("art/run.png");
    const ops = await server.request("POST", `${base()}/board/ops`, { cookie: owner, body: { ops: [{ op: "create", element: { kind: "image", x: 0, y: 0, w: 10, h: 10, fileId: image.id } }] } });
    const { version } = BoardOpsResponse.parse(ops.body);
    await server.request("POST", `${base()}/messages`, { cookie: owner, body: { body: "Look", fileIds: [image.id] } });

    expect((await move({ kind: "file", fileId: image.id, to: "final/mira.png" })).status).toBe(200);
    const changes = BoardChangesResponse.parse((await server.request("GET", `${base()}/board/changes?since=${String(version)}`, { cookie: owner })).body);
    expect(changes).toMatchObject({ version: version + 1, elements: [{ data: { path: "final/mira.png", fileId: image.id }, updatedBy: { name: "Ada Admin" } }] });
    const { messages } = ChatMessageListResponse.parse((await server.request("GET", `${base()}/messages`, { cookie: owner })).body);
    expect(messages.find((message) => message.body === "Look")?.files).toMatchObject([{ fileId: image.id, path: "final/mira.png", fileName: "run.png" }]);
  });
});
