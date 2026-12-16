import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProjectFileListResponse, ProjectReference, ProjectReferenceListResponse, UPLOAD_HEADER } from "@orca/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { connectHost, enrollHost, type TestHostSocket } from "./host-client.js";
import { databaseUrl, setupAdmin, startServer, type TestServer } from "./helpers.js";
import { agentBody, createProject, createTemplate, instantiate, postMessage, startRunningRunner, teamBody } from "./work-helpers.js";

process.env["ORCA_LOGIN_RATE_LIMIT"] = "1000";
const dataDir = mkdtempSync(join(tmpdir(), "orca-references-"));
process.env["ORCA_DATA_DIR"] = dataDir;

const mira = {
  name: "Mira",
  kind: "character",
  description: "Curious apprentice mage.",
  traits: ["red hair with fringe", "blue cloak"],
  palette: ["#D9452B", "#2f5fb3"],
  promptTemplate: "Pixel-art sprite of Mira, {pose}.",
};

describe.skipIf(databaseUrl === undefined)("References of a project (with Postgres)", () => {
  let server: TestServer;
  let owner: string;
  let workspaceId: string;
  let projectId: string;
  const sockets: TestHostSocket[] = [];

  beforeAll(async () => {
    server = await startServer();
  });

  afterAll(async () => {
    await server.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    for (const open of sockets.splice(0)) {
      open.close();
    }
    await server.truncate();
    ({ cookie: owner, workspaceId } = await setupAdmin(server));
    projectId = await createProject(server, owner, workspaceId);
  });

  const base = () => `/api/workspaces/${workspaceId}/projects/${projectId}`;

  async function upload(path: string, body: string): Promise<void> {
    const res = await fetch(`${server.baseUrl}${base()}/files/content?path=${encodeURIComponent(path)}`, {
      method: "PUT",
      headers: { cookie: owner, "content-type": "application/octet-stream", [UPLOAD_HEADER]: "1" },
      body,
    });
    expect(res.status).toBe(200);
  }

  async function list(): Promise<ProjectReference[]> {
    const res = await server.request("GET", `${base()}/references`, { cookie: owner });
    expect(res.status).toBe(200);
    return ProjectReferenceListResponse.parse(res.body).references;
  }

  it("saves a sheet into Files, lists it with its images and deletes the whole folder", async () => {
    const saved = await server.request("PUT", `${base()}/references/mira`, { cookie: owner, body: mira });
    expect(saved.status).toBe(200);
    expect(ProjectReference.parse(saved.body)).toMatchObject({ slug: "mira", problem: null, images: [], sheet: { name: "Mira", palette: ["#d9452b", "#2f5fb3"] } });

    await upload("references/mira/front.png", "PNG");
    await upload("references/mira/notes.txt", "not an image");
    await upload("drafts/other.png", "PNG");

    const [reference, ...rest] = await list();
    expect(rest).toEqual([]);
    expect(reference?.images.map((image) => image.path)).toEqual(["references/mira/front.png"]);
    expect(reference?.sheet?.traits).toEqual(["red hair with fringe", "blue cloak"]);

    const files = ProjectFileListResponse.parse((await server.request("GET", `${base()}/files?prefix=references/`, { cookie: owner })).body);
    expect(files.files.map((file) => file.path)).toEqual(["references/mira/front.png", "references/mira/notes.txt", "references/mira/reference.json"]);

    const removed = await server.request("DELETE", `${base()}/references/mira`, { cookie: owner, body: {} });
    expect(removed.status).toBe(200);
    expect(await list()).toEqual([]);
    const after = ProjectFileListResponse.parse((await server.request("GET", `${base()}/files`, { cookie: owner })).body);
    expect(after.files.map((file) => file.path)).toEqual(["drafts/other.png"]);
    expect((await server.request("DELETE", `${base()}/references/mira`, { cookie: owner, body: {} })).status).toBe(404);
  });

  it("shows a folder without a valid sheet with a problem", async () => {
    await upload("references/bob/front.png", "PNG");
    await upload("references/broken/reference.json", "{ not json");
    const references = await list();
    expect(references.map((reference) => [reference.slug, reference.sheet, reference.problem])).toEqual([
      ["bob", null, "reference.json is missing."],
      ["broken", null, "reference.json is not valid."],
    ]);
  });

  it("rejects invalid slugs and sheets and gives non-members 404", async () => {
    expect((await server.request("PUT", `${base()}/references/Mira!`, { cookie: owner, body: mira })).status).toBe(400);
    expect((await server.request("PUT", `${base()}/references/mira`, { cookie: owner, body: { ...mira, palette: ["red"] } })).status).toBe(400);
    expect((await server.request("PUT", `${base()}/references/mira`, { cookie: owner, body: { ...mira, name: " " } })).status).toBe(400);
    expect((await server.request("GET", `${base()}/references`, {})).status).toBe(401);
  });

  it("tells the agent of a new job which references exist", async () => {
    await server.request("PUT", `${base()}/references/mira`, { cookie: owner, body: mira });
    await upload("references/mira/front.png", "PNG");
    const template = await createTemplate(server, owner, workspaceId, teamBody({ agents: [agentBody("artist")] }));
    await instantiate(server, owner, workspaceId, projectId, template.id);
    const host = await enrollHost(server, owner, workspaceId, "Laptop");
    const socket = await connectHost(server, host);
    sockets.push(socket);
    await startRunningRunner(server, owner, workspaceId, projectId, host.hostId, socket);
    await postMessage(server, owner, workspaceId, projectId, "@artist draw Mira running");
    const assign = await socket.waitFor("assignJob");
    expect(assign.references).toEqual([{ slug: "mira", name: "Mira", kind: "character", imageCount: 1 }]);
  });
});
