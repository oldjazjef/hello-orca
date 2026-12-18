import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChatMessage, ChatMessageListResponse, HOST_ID_HEADER, ProjectFile, ProjectFileListResponse, UPLOAD_HEADER } from "@orca/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { connectHost, enrollHost, type EnrolledHost, type TestHostSocket } from "./host-client.js";
import { readZip } from "./zip-helper.js";
import { databaseUrl, registerMember, setupAdmin, startServer, type TestServer } from "./helpers.js";
import { agentBody, createProject, createTemplate, instantiate, postMessage, startRunningRunner, teamBody } from "./work-helpers.js";

process.env["ORCA_LOGIN_RATE_LIMIT"] = "1000";
const dataDir = mkdtempSync(join(tmpdir(), "orca-files-"));
process.env["ORCA_DATA_DIR"] = dataDir;
process.env["ORCA_FILE_MAX_BYTES"] = "1000";
process.env["ORCA_PROJECT_FILES_MAX_BYTES"] = "2500";

describe.skipIf(databaseUrl === undefined)("Files of a project (with Postgres)", () => {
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

  const filesPath = () => `/api/workspaces/${workspaceId}/projects/${projectId}/files`;

  async function upload(path: string, body: string | Uint8Array<ArrayBuffer>, headers: Record<string, string> = {}): Promise<Response> {
    return fetch(`${server.baseUrl}${filesPath()}/content?path=${encodeURIComponent(path)}`, {
      method: "PUT",
      headers: { cookie: owner, "content-type": "application/octet-stream", [UPLOAD_HEADER]: "1", ...headers },
      body,
    });
  }

  async function list(query = ""): Promise<ProjectFileListResponse> {
    const res = await server.request("GET", `${filesPath()}${query}`, { cookie: owner });
    expect(res.status).toBe(200);
    return ProjectFileListResponse.parse(res.body);
  }

  describe("Humans", () => {
    it("uploads, lists, downloads, replaces and deletes", async () => {
      const res = await upload("drafts/logo.png", "PNG data");
      expect(res.status).toBe(200);
      const file = ProjectFile.parse(await res.json());
      expect(file).toMatchObject({ path: "drafts/logo.png", mimeType: "image/png", sizeBytes: 8, updatedBy: { kind: "user", name: "Ada Admin" } });

      const listed = await list();
      expect(listed.files.map((entry) => entry.path)).toEqual(["drafts/logo.png"]);
      expect(listed).toMatchObject({ usedBytes: 8, quotaBytes: 2500, fileMaxBytes: 1000 });

      const download = await fetch(`${server.baseUrl}${filesPath()}/${file.id}/content`, { headers: { cookie: owner } });
      expect(download.status).toBe(200);
      expect(await download.text()).toBe("PNG data");
      expect(download.headers.get("content-disposition")).toMatch(/^inline;/);
      expect(download.headers.get("x-content-type-options")).toBe("nosniff");
      // The stricter policy of Files is kept despite the general security headers.
      expect(download.headers.get("content-security-policy")).toBe("default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox");
      expect(download.headers.get("x-frame-options")).toBe("DENY");
      // Known versions are revalidated without sending the bytes again (boards with many images).
      const etag = download.headers.get("etag") ?? "";
      const again = await fetch(`${server.baseUrl}${filesPath()}/${file.id}/content`, { headers: { cookie: owner, "if-none-match": etag } });
      expect(again.status).toBe(304);
      expect(await again.text()).toBe("");
      const preview = await fetch(`${server.baseUrl}${filesPath()}/${file.id}/content?w=256`, { headers: { cookie: owner } });
      expect(preview.status).toBe(200);
      const previewAgain = await fetch(`${server.baseUrl}${filesPath()}/${file.id}/content?w=256`, { headers: { cookie: owner, "if-none-match": preview.headers.get("etag") ?? "" } });
      expect(previewAgain.status).toBe(304);

      const replaced = ProjectFile.parse(await (await upload("drafts/logo.png", "new")).json());
      expect(replaced.id).toBe(file.id);
      expect(replaced.sizeBytes).toBe(3);
      expect(readdirSync(join(dataDir, "files", projectId))).toHaveLength(1);

      const removed = await server.request("DELETE", `${filesPath()}/${file.id}`, { cookie: owner });
      expect(removed.status).toBe(200);
      expect((await list()).files).toHaveLength(0);
      expect(readdirSync(join(dataDir, "files", projectId))).toHaveLength(0);
    });

    it("delivers HTML and SVG only as a download", async () => {
      const file = ProjectFile.parse(await (await upload("page.html", "<script>alert(1)</script>")).json());
      const download = await fetch(`${server.baseUrl}${filesPath()}/${file.id}/content`, { headers: { cookie: owner } });
      expect(download.headers.get("content-disposition")).toMatch(/^attachment;/);
      expect(download.headers.get("content-security-policy")).toContain("sandbox");
    });

    it("filters by prefix", async () => {
      await upload("a/one.txt", "1");
      await upload("a_b/two.txt", "2");
      await upload("b/three.txt", "3");
      expect((await list("?prefix=a/")).files.map((entry) => entry.path)).toEqual(["a/one.txt"]);
      expect((await list("?prefix=a_")).files.map((entry) => entry.path)).toEqual(["a_b/two.txt"]);
    });

    it("downloads a selection of files and folders as a ZIP", async () => {
      const one = ProjectFile.parse(await (await upload("top.txt", "top")).json());
      await upload("docs/a.txt", "A");
      await upload("docs/deep/b.txt", "B");
      await upload("docs2/c.txt", "C");
      const archive = async (body: unknown): Promise<Response> =>
        fetch(`${server.baseUrl}${filesPath()}/archive`, {
          method: "POST",
          headers: { cookie: owner, "content-type": "application/json" },
          body: JSON.stringify(body),
        });

      const res = await archive({ fileIds: [one.id], folders: ["docs"] });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("application/zip");
      expect(res.headers.get("content-disposition")).toMatch(/^attachment;/);
      const files = readZip(Buffer.from(await res.arrayBuffer()));
      expect([...files.keys()]).toEqual(["docs/a.txt", "docs/deep/b.txt", "top.txt"]);
      expect(files.get("docs/deep/b.txt")?.toString()).toBe("B");

      expect((await archive({ fileIds: [], folders: [] })).status).toBe(400);
      expect((await archive({ folders: ["nothing"] })).status).toBe(404);
      const noAuth = await fetch(`${server.baseUrl}${filesPath()}/archive`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ folders: ["docs"] }) });
      expect(noAuth.status).toBe(401);
    });

    it("lets owners change the space limit of a project; members may only read it", async () => {
      const put = async (cookie: string, quotaBytes: number | null): Promise<Response> =>
        fetch(`${server.baseUrl}${filesPath()}/quota`, { method: "PUT", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ quotaBytes }) });
      const get = async (cookie: string): Promise<unknown> => (await fetch(`${server.baseUrl}${filesPath()}/quota`, { headers: { cookie } })).json();

      expect(await get(owner)).toEqual({ quotaBytes: 2500, isCustom: false, defaultQuotaBytes: 2500, usedBytes: 0 });
      expect((await put(owner, 1500)).status).toBe(200);
      expect(await get(owner)).toEqual({ quotaBytes: 1500, isCustom: true, defaultQuotaBytes: 2500, usedBytes: 0 });
      expect((await list()).quotaBytes).toBe(1500);
      expect((await upload("one.bin", new Uint8Array(1000))).status).toBe(200);
      expect((await upload("two.bin", new Uint8Array(1000))).status).toBe(413);
      expect((await put(owner, 5000)).status).toBe(200);
      expect((await upload("two.bin", new Uint8Array(1000))).status).toBe(200);
      expect((await put(owner, 0)).status).toBe(400);
      expect((await put(owner, null)).status).toBe(200);
      expect(await get(owner)).toMatchObject({ quotaBytes: 2500, isCustom: false });

      const member = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
      expect((await put(member.cookie, 9999)).status).toBe(403);
      expect(await get(member.cookie)).toMatchObject({ quotaBytes: 2500 });
    });

    it("rejects an upload without the upload header (CSRF protection)", async () => {
      const res = await fetch(`${server.baseUrl}${filesPath()}/content?path=x.txt`, {
        method: "PUT",
        headers: { cookie: owner, "content-type": "application/octet-stream" },
        body: "x",
      });
      expect(res.status).toBe(415);
    });

    it.each(["../x", "/abs", "a//b", "a/", "a/./b", " a"])("rejects the path \"%s\"", async (path) => {
      expect((await upload(path, "x")).status).toBe(400);
    });

    it("rejects too large files and a full Files", async () => {
      expect((await upload("large.bin", new Uint8Array(1001))).status).toBe(413);
      expect((await upload("one.bin", new Uint8Array(1000))).status).toBe(200);
      expect((await upload("two.bin", new Uint8Array(1000))).status).toBe(200);
      expect((await upload("three.bin", new Uint8Array(1000))).status).toBe(413);
      // Replacing does not count the old size twice.
      expect((await upload("two.bin", new Uint8Array(1000))).status).toBe(200);
      expect((await list()).usedBytes).toBe(2000);
      expect(readdirSync(join(dataDir, "files", projectId))).toHaveLength(2);
    });

    it("gives non-members 404", async () => {
      const res = await fetch(`${server.baseUrl}/api/workspaces/00000000-0000-4000-8000-000000000000/projects/${projectId}/files`, { headers: { cookie: owner } });
      expect(res.status).toBe(404);
    });
  });

  describe("Files in the chat", () => {
    async function chatUpload(name: string, body: string): Promise<ProjectFile> {
      const res = await fetch(`${server.baseUrl}/api/workspaces/${workspaceId}/projects/${projectId}/chat-uploads?name=${encodeURIComponent(name)}`, {
        method: "PUT",
        headers: { cookie: owner, "content-type": "application/octet-stream", [UPLOAD_HEADER]: "1" },
        body,
      });
      expect(res.status).toBe(200);
      return ProjectFile.parse(await res.json());
    }

    it("stores uploads under chat/, attaches them to messages and gives agents the paths in the task", async () => {
      const image = await chatUpload("image.png", "PNG");
      const again = await chatUpload("image.png", "PNG2");
      expect(image.path).toMatch(/^chat\/\d{4}-\d{2}-\d{2}\/[0-9a-f]{8}-image\.png$/);
      expect(again.path).not.toBe(image.path);
      const doc = await chatUpload("../Report Q4.pdf", "PDF");
      expect(doc.path).toMatch(/-_Report Q4\.pdf$/);

      const template = await createTemplate(server, owner, workspaceId, teamBody({ agents: [agentBody("code-reviewer")] }));
      await instantiate(server, owner, workspaceId, projectId, template.id);
      const res = await server.request("POST", `/api/workspaces/${workspaceId}/projects/${projectId}/messages`, {
        body: { body: "@code-reviewer look at this", fileIds: [doc.id, image.id] },
        cookie: owner,
      });
      expect(res.status).toBe(201);
      const message = ChatMessage.parse(res.body);
      expect(message.files).toEqual([
        { fileId: doc.id, path: doc.path, fileName: "_Report Q4.pdf", mimeType: "application/pdf", sizeBytes: 3 },
        { fileId: image.id, path: image.path, fileName: "image.png", mimeType: "image/png", sizeBytes: 3 },
      ]);
      const [job] = await server.sql<{ instruction: string }[]>`SELECT instruction FROM jobs`;
      expect(job?.instruction).toContain("@code-reviewer look at this");
      expect(job?.instruction).toContain(`- ${doc.path} (application/pdf, 3 Byte)`);
      expect(job?.instruction).toContain(`- ${image.path} (image/png, 3 Byte)`);
      expect(job?.instruction).toContain("read_file");

      // Only files: goes to the coordinator; the task consists of the note about the file.
      const onlyFile = await server.request("POST", `/api/workspaces/${workspaceId}/projects/${projectId}/messages`, { body: { fileIds: [again.id] }, cookie: owner });
      expect(onlyFile.status).toBe(201);
      expect(ChatMessage.parse(onlyFile.body)).toMatchObject({ body: "", files: [{ fileId: again.id }] });

      // After deletion in Files the file stays visible in the message, but without a fileId.
      expect((await server.request("DELETE", `${filesPath()}/${image.id}`, { cookie: owner })).status).toBe(200);
      const listed = await server.request("GET", `/api/workspaces/${workspaceId}/projects/${projectId}/messages`, { cookie: owner });
      const stored = ChatMessageListResponse.parse(listed.body).messages.find((entry) => entry.id === message.id);
      expect(stored?.files[1]).toMatchObject({ fileId: null, path: image.path });
    });

    it("rejects foreign or deleted files and uploads without a name", async () => {
      const missing = await server.request("POST", `/api/workspaces/${workspaceId}/projects/${projectId}/messages`, {
        body: { body: "x", fileIds: ["6f9619ff-8b86-4d01-b42d-00cf4fc964ff"] },
        cookie: owner,
      });
      expect(missing.status).toBe(400);
      const noName = await fetch(`${server.baseUrl}/api/workspaces/${workspaceId}/projects/${projectId}/chat-uploads`, {
        method: "PUT",
        headers: { cookie: owner, "content-type": "application/octet-stream", [UPLOAD_HEADER]: "1" },
        body: "x",
      });
      expect(noName.status).toBe(400);
    });
  });

  describe("Hosts (for the agents of their jobs)", () => {
    let host: EnrolledHost;
    let jobId: string;

    beforeEach(async () => {
      const template = await createTemplate(server, owner, workspaceId, teamBody({ agents: [agentBody("art-director")] }));
      await instantiate(server, owner, workspaceId, projectId, template.id);
      host = await enrollHost(server, owner, workspaceId, "Laptop");
      const socket = await connectHost(server, host);
      sockets.push(socket);
      await startRunningRunner(server, owner, workspaceId, projectId, host.hostId, socket);
      const message = await postMessage(server, owner, workspaceId, projectId, "@art-director design a logo");
      jobId = String(message.jobId);
      await socket.waitFor("assignJob");
      socket.send({ type: "jobStatus", jobId, status: "running" });
      await expect
        .poll(async () => {
          const rows = await server.sql<{ status: string }[]>`SELECT status FROM jobs WHERE id = ${jobId}`;
          return rows[0]?.status;
        }, { timeout: 2000 })
        .toBe("running");
    });

    function hostFetch(path: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}, auth: EnrolledHost = host): Promise<Response> {
      return fetch(`${server.baseUrl}/api/host/jobs/${jobId}/files${path}`, {
        ...init,
        headers: { [HOST_ID_HEADER]: auth.hostId, authorization: `Bearer ${auth.hostToken}`, ...init.headers },
      });
    }

    it("writes, lists and reads as an agent; humans see the file", async () => {
      const put = await hostFetch("/content?path=art/logo.svg", {
        method: "PUT",
        headers: { "content-type": "application/octet-stream", [UPLOAD_HEADER]: "1" },
        body: "<svg/>",
      });
      expect(put.status).toBe(200);
      const file = ProjectFile.parse(await put.json());
      expect(file.updatedBy).toMatchObject({ kind: "agent", jobId, name: "Agent art-director" });

      const listed = ProjectFileListResponse.parse(await (await hostFetch("?prefix=art/")).json());
      expect(listed.files.map((entry) => entry.path)).toEqual(["art/logo.svg"]);

      const read = await hostFetch("/content?path=art/logo.svg");
      expect(read.status).toBe(200);
      expect(await read.text()).toBe("<svg/>");
      expect((await hostFetch("/content?path=missing.txt")).status).toBe(404);

      expect((await list()).files.map((entry) => entry.path)).toEqual(["art/logo.svg"]);
    });

    it("rejects a wrong token and a finished job", async () => {
      expect((await hostFetch("", {}, { hostId: host.hostId, hostToken: "wrong" })).status).toBe(401);
      expect((await fetch(`${server.baseUrl}/api/host/jobs/${jobId}/files`)).status).toBe(401);
      await server.sql`UPDATE jobs SET status = 'succeeded' WHERE id = ${jobId}`;
      expect((await hostFetch("")).status).toBe(404);
    });

    it("rejects the job of another host", async () => {
      const other = await enrollHost(server, owner, workspaceId, "Foreign");
      expect((await hostFetch("", {}, other)).status).toBe(404);
    });
  });
});
