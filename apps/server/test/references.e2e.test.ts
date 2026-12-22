import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { type AgentOutcome, type AgentResponseMessage, type AgentToolCall, ChatMessageListResponse, ProjectFileListResponse, ProjectReference, ProjectReferenceListResponse, UPLOAD_HEADER } from "@orca/protocol";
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
    expect(reference?.files.map((file) => file.path)).toEqual(["references/mira/notes.txt"]);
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

  it("keeps decisions with author and an append-only history of every change", async () => {
    expect((await server.request("PUT", `${base()}/references/mira`, { cookie: owner, body: { ...mira, context: "Main figure.", decisions: [{ decision: "Red hair", reason: "Stands out." }] } })).status).toBe(200);
    const [created] = await list();
    expect(created?.sheet?.decisions).toMatchObject([{ by: "Ada Admin", decision: "Red hair", reason: "Stands out." }]);
    expect(created?.sheet?.history.map((entry) => [entry.kind, entry.by, entry.text])).toEqual([
      ["created", "Ada Admin", "Mira"],
      ["decision", "Ada Admin", "Red hair"],
    ]);

    const sheet = created?.sheet;
    if (sheet === undefined || sheet === null) {
      throw new Error("sheet missing");
    }
    const edited = await server.request("PUT", `${base()}/references/mira`, {
      cookie: owner,
      body: { ...sheet, description: "Changed.", traits: [...sheet.traits, "no hat"], decisions: [...sheet.decisions, { decision: "No hat", reason: "" }], history: [] },
    });
    expect(edited.status).toBe(200);
    const history = ProjectReference.parse(edited.body).sheet?.history ?? [];
    expect(history.map((entry) => [entry.kind, entry.text, entry.fields])).toEqual([
      ["created", "Mira", undefined],
      ["decision", "Red hair", undefined],
      ["rule", "no hat", undefined],
      ["decision", "No hat", undefined],
      ["edited", "", ["description"]],
    ]);
    // Saving unchanged adds nothing.
    const unchanged = ProjectReference.parse((await server.request("PUT", `${base()}/references/mira`, { cookie: owner, body: ProjectReference.parse(edited.body).sheet })).body);
    expect(unchanged.sheet?.history).toHaveLength(5);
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

  describe("Image review (request_review)", () => {
    let socket: TestHostSocket;
    let jobId: string;
    let threadId: string;

    beforeEach(async () => {
      await server.request("PUT", `${base()}/references/mira`, { cookie: owner, body: mira });
      await upload("references/mira/front.png", "PNG");
      await upload("art/mira-run-1.png", "RUN1");
      await upload("art/mira-run-2.png", "RUN2");
      const template = await createTemplate(server, owner, workspaceId, teamBody({ agents: [agentBody("artist")] }));
      await instantiate(server, owner, workspaceId, projectId, template.id);
      const host = await enrollHost(server, owner, workspaceId, "Laptop");
      socket = await connectHost(server, host);
      sockets.push(socket);
      await startRunningRunner(server, owner, workspaceId, projectId, host.hostId, socket);
      const message = await postMessage(server, owner, workspaceId, projectId, "@artist draw Mira running");
      jobId = String(message.jobId);
      threadId = message.id;
      await socket.waitFor("assignJob");
      socket.send({ type: "jobStatus", jobId, status: "running" });
      await expect
        .poll(async () => (await server.sql<{ status: string }[]>`SELECT status FROM jobs WHERE id = ${jobId}`)[0]?.status, { timeout: 2000 })
        .toBe("running");
    });

    function callTool(call: AgentToolCall): string {
      const requestId = randomUUID();
      socket.send({ type: "agentRequest", jobId, requestId, call });
      return requestId;
    }

    async function outcomeOf(requestId: string): Promise<AgentOutcome> {
      const find = () => socket.messages.filter((message): message is AgentResponseMessage => message.type === "agentResponse").find((message) => message.requestId === requestId);
      await expect.poll(() => find() !== undefined, { timeout: 3000 }).toBe(true);
      const found = find();
      if (found === undefined) {
        throw new Error("unreachable");
      }
      return found.outcome;
    }

    async function messages(query = ""): Promise<ChatMessageListResponse["messages"]> {
      const res = await server.request("GET", `${base()}/messages${query}`, { cookie: owner });
      return ChatMessageListResponse.parse(res.body).messages;
    }

    it("follows files and a reference that are moved while the review is open", async () => {
      const requestId = callTool({ tool: "request_review", input: { images: ["art/mira-run-1.png"], reference: "mira", note: "" } });
      const open = async () => (await messages()).find((message) => message.question?.review != null)?.question;
      await expect.poll(async () => (await open()) !== undefined, { timeout: 3000 }).toBe(true);
      const moved = await server.request("POST", `${base()}/files/move`, {
        cookie: owner,
        body: { items: [{ kind: "folder", from: "art", to: "final/art" }, { kind: "folder", from: "references/mira", to: "references/mira-mage" }] },
      });
      expect(moved.status).toBe(200);
      const question = await open();
      expect(question?.review).toMatchObject({ images: [{ path: "final/art/mira-run-1.png" }], reference: { slug: "mira-mage", images: [{ path: "references/mira-mage/front.png" }] } });
      await server.request("POST", `${base()}/questions/${question?.id ?? ""}/review`, { cookie: owner, body: { verdicts: [{ approved: true }] } });
      expect(await outcomeOf(requestId)).toMatchObject({ ok: true, result: { images: [{ path: "final/art/mira-run-1.png", approved: true }] } });
      await expect.poll(async () => (await list())[0]?.sheet?.history.map((entry) => entry.kind), { timeout: 3000 }).toEqual(["created", "note", "review"]);
    });

    it("shows the images next to the reference, takes verdicts per image and lets approved images join the reference", async () => {
      const requestId = callTool({ tool: "request_review", input: { images: ["art/mira-run-1.png", "art/mira-run-2.png"], reference: "Mira", note: "" } });
      await expect.poll(async () => (await messages()).some((message) => message.question?.review !== null && message.question?.review !== undefined), { timeout: 3000 }).toBe(true);
      const inMain = (await messages()).find((message) => message.question?.review != null);
      expect(inMain?.body).toBe("Please review 2 images against the reference \"Mira\".");
      expect(inMain?.question?.review?.reference).toMatchObject({ slug: "mira", name: "Mira", images: [{ path: "references/mira/front.png" }] });
      expect(inMain?.question?.review?.images.map((image) => image.path)).toEqual(["art/mira-run-1.png", "art/mira-run-2.png"]);
      expect((await messages(`?threadId=${threadId}`)).some((message) => message.body === "Job #1 is waiting for a review.")).toBe(true);

      const questionId = inMain?.question?.id ?? "";
      const reviewPath = `${base()}/questions/${questionId}/review`;
      expect((await server.request("POST", reviewPath, { cookie: owner, body: { verdicts: [{ approved: true }] } })).status).toBe(400);
      const answered = await server.request("POST", reviewPath, {
        cookie: owner,
        body: { verdicts: [{ approved: true }, { approved: false, comment: "Hair is brown", marks: [{ x: 0.5, y: 0.1 }] }], comment: "Close." },
      });
      expect(answered.status).toBe(201);
      expect(answered.body).toMatchObject({ threadId, body: "Reviewed (#1): 1 of 2 images approved, 1 rejected.\n- Image 2 (`mira-run-2.png`): Hair is brown\n\nClose." });

      const outcome = await outcomeOf(requestId);
      expect(outcome.ok && outcome.result.tool === "request_review" ? outcome.result.messageId : "").toMatch(/^[0-9a-f-]{36}$/);
      expect(outcome).toMatchObject({
        ok: true,
        result: {
          tool: "request_review",
          author: "Ada Admin",
          comment: "Close.",
          images: [
            { path: "art/mira-run-1.png", approved: true, comment: "", marks: [] },
            { path: "art/mira-run-2.png", approved: false, comment: "Hair is brown", marks: [{ x: 0.5, y: 0.1 }] },
          ],
        },
      });
      const after = (await messages()).find((message) => message.id === inMain?.id);
      expect(after?.question).toMatchObject({ status: "answered", answeredBy: "Ada Admin", review: { verdicts: [{ approved: true }, { approved: false, comment: "Hair is brown" }] } });
      expect((await server.request("POST", reviewPath, { cookie: owner, body: { verdicts: [{ approved: true }, { approved: true }] } })).status).toBe(409);

      const reviewed = (await list()).find((reference) => reference.slug === "mira");
      expect(reviewed?.sheet?.history.at(-1)).toMatchObject({ kind: "review", by: "Ada Admin", text: "Job #1: 1 of 2 images approved. Rejected: art/mira-run-2.png (Hair is brown). Comment: Close." });

      const approvedId = inMain?.question?.review?.images[0]?.id ?? "";
      const added = await server.request("POST", `${base()}/references/mira/images`, { cookie: owner, body: { fileId: approvedId } });
      expect(added.status).toBe(200);
      expect(ProjectReference.parse(added.body).images.map((image) => image.path)).toEqual(["references/mira/front.png", "references/mira/mira-run-1.png"]);
      expect(ProjectReference.parse(added.body).sheet?.history.at(-1)).toMatchObject({ kind: "file", by: "Ada Admin", text: "mira-run-1.png" });
      const again = await server.request("POST", `${base()}/references/mira/images`, { cookie: owner, body: { fileId: approvedId } });
      expect(ProjectReference.parse(again.body).images.map((image) => image.path)).toEqual(["references/mira/front.png", "references/mira/mira-run-1-2.png", "references/mira/mira-run-1.png"]);
    });

    it("rejects missing images and unknown references, and takes a written answer in the thread", async () => {
      expect(await outcomeOf(callTool({ tool: "request_review", input: { images: ["art/missing.png"], note: "" } }))).toEqual({
        ok: false,
        error: "There is no file \"art/missing.png\" in Files. Put the image there with write_file first.",
      });
      expect(await outcomeOf(callTool({ tool: "request_review", input: { images: ["art/mira-run-1.png"], reference: "bob", note: "" } }))).toEqual({
        ok: false,
        error: "There is no usable reference \"bob\". Known: mira.",
      });
      const requestId = callTool({ tool: "request_review", input: { images: ["art/mira-run-1.png"], note: "Running pose, frame 1." } });
      await expect.poll(async () => (await messages(`?threadId=${threadId}`)).some((message) => message.body === "Running pose, frame 1."), { timeout: 3000 }).toBe(true);
      await postMessage(server, owner, workspaceId, projectId, "Looks fine, go on.", threadId);
      expect(await outcomeOf(requestId)).toMatchObject({ ok: true, result: { tool: "request_review", images: null, comment: "Looks fine, go on." } });
    });

    it("passes files attached to a written review answer on to the agent", async () => {
      const requestId = callTool({ tool: "request_review", input: { images: ["art/mira-run-1.png"], note: "Frame 1." } });
      await expect.poll(async () => (await messages(`?threadId=${threadId}`)).some((message) => message.body === "Frame 1."), { timeout: 3000 }).toBe(true);
      await upload("chat/2026-12-21/abcd1234-fist.png", "FIST");
      const file = (await server.sql<{ id: string }[]>`SELECT id FROM project_files WHERE path = 'chat/2026-12-21/abcd1234-fist.png'`)[0]?.id ?? "";
      const res = await server.request("POST", `${base()}/messages`, { cookie: owner, body: { body: "The fist like this.", threadId, fileIds: [file] } });
      expect(res.status).toBe(201);
      const outcome = await outcomeOf(requestId);
      const comment = outcome.ok && outcome.result.tool === "request_review" ? (outcome.result.comment ?? "") : "";
      expect(comment).toContain("The fist like this.");
      expect(comment).toContain("chat/2026-12-21/abcd1234-fist.png");
    });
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
    expect(assign.references).toEqual([{ slug: "mira", name: "Mira", kind: "character", imageCount: 1, fileCount: 0 }]);
  });
});
