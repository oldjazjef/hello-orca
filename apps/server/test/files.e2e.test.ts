import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HOST_ID_HEADER, ProjectFile, ProjectFileListResponse, UPLOAD_HEADER } from "@orca/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { connectHost, enrollHost, type EnrolledHost, type TestHostSocket } from "./host-client.js";
import { databaseUrl, setupAdmin, startServer, type TestServer } from "./helpers.js";
import { agentBody, createProject, createTemplate, instantiate, postMessage, startRunningRunner, teamBody } from "./work-helpers.js";

process.env["ORCA_LOGIN_RATE_LIMIT"] = "1000";
const dataDir = mkdtempSync(join(tmpdir(), "orca-files-"));
process.env["ORCA_DATA_DIR"] = dataDir;
process.env["ORCA_FILE_MAX_BYTES"] = "1000";
process.env["ORCA_PROJECT_FILES_MAX_BYTES"] = "2500";

describe.skipIf(databaseUrl === undefined)("Ablage eines Projekts (mit Postgres)", () => {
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

  describe("Menschen", () => {
    it("lädt hoch, listet, lädt herunter, ersetzt und löscht", async () => {
      const res = await upload("entwuerfe/logo.png", "PNG-Daten");
      expect(res.status).toBe(200);
      const file = ProjectFile.parse(await res.json());
      expect(file).toMatchObject({ path: "entwuerfe/logo.png", mimeType: "image/png", sizeBytes: 9, updatedBy: { kind: "user", name: "Ada Admin" } });

      const listed = await list();
      expect(listed.files.map((entry) => entry.path)).toEqual(["entwuerfe/logo.png"]);
      expect(listed).toMatchObject({ usedBytes: 9, quotaBytes: 2500, fileMaxBytes: 1000 });

      const download = await fetch(`${server.baseUrl}${filesPath()}/${file.id}/content`, { headers: { cookie: owner } });
      expect(download.status).toBe(200);
      expect(await download.text()).toBe("PNG-Daten");
      expect(download.headers.get("content-disposition")).toMatch(/^inline;/);
      expect(download.headers.get("x-content-type-options")).toBe("nosniff");

      const replaced = ProjectFile.parse(await (await upload("entwuerfe/logo.png", "neu")).json());
      expect(replaced.id).toBe(file.id);
      expect(replaced.sizeBytes).toBe(3);
      expect(readdirSync(join(dataDir, "files", projectId))).toHaveLength(1);

      const removed = await server.request("DELETE", `${filesPath()}/${file.id}`, { cookie: owner });
      expect(removed.status).toBe(200);
      expect((await list()).files).toHaveLength(0);
      expect(readdirSync(join(dataDir, "files", projectId))).toHaveLength(0);
    });

    it("liefert HTML und SVG nur als Download", async () => {
      const file = ProjectFile.parse(await (await upload("seite.html", "<script>alert(1)</script>")).json());
      const download = await fetch(`${server.baseUrl}${filesPath()}/${file.id}/content`, { headers: { cookie: owner } });
      expect(download.headers.get("content-disposition")).toMatch(/^attachment;/);
      expect(download.headers.get("content-security-policy")).toContain("sandbox");
    });

    it("filtert nach Präfix", async () => {
      await upload("a/eins.txt", "1");
      await upload("a_b/zwei.txt", "2");
      await upload("b/drei.txt", "3");
      expect((await list("?prefix=a/")).files.map((entry) => entry.path)).toEqual(["a/eins.txt"]);
      expect((await list("?prefix=a_")).files.map((entry) => entry.path)).toEqual(["a_b/zwei.txt"]);
    });

    it("lehnt einen Upload ohne Upload-Header ab (CSRF-Schutz)", async () => {
      const res = await fetch(`${server.baseUrl}${filesPath()}/content?path=x.txt`, {
        method: "PUT",
        headers: { cookie: owner, "content-type": "application/octet-stream" },
        body: "x",
      });
      expect(res.status).toBe(415);
    });

    it.each(["../x", "/abs", "a//b", "a/", "a/./b", " a"])("lehnt den Pfad «%s» ab", async (path) => {
      expect((await upload(path, "x")).status).toBe(400);
    });

    it("lehnt zu grosse Dateien und eine volle Ablage ab", async () => {
      expect((await upload("gross.bin", new Uint8Array(1001))).status).toBe(413);
      expect((await upload("eins.bin", new Uint8Array(1000))).status).toBe(200);
      expect((await upload("zwei.bin", new Uint8Array(1000))).status).toBe(200);
      expect((await upload("drei.bin", new Uint8Array(1000))).status).toBe(413);
      // Ersetzen zählt die alte Grösse nicht doppelt.
      expect((await upload("zwei.bin", new Uint8Array(1000))).status).toBe(200);
      expect((await list()).usedBytes).toBe(2000);
      expect(readdirSync(join(dataDir, "files", projectId))).toHaveLength(2);
    });

    it("gibt Nicht-Mitgliedern 404", async () => {
      const res = await fetch(`${server.baseUrl}/api/workspaces/00000000-0000-4000-8000-000000000000/projects/${projectId}/files`, { headers: { cookie: owner } });
      expect(res.status).toBe(404);
    });
  });

  describe("Hosts (für die Agents ihrer Jobs)", () => {
    let host: EnrolledHost;
    let jobId: string;

    beforeEach(async () => {
      const template = await createTemplate(server, owner, workspaceId, teamBody({ agents: [agentBody("art-director")] }));
      await instantiate(server, owner, workspaceId, projectId, template.id);
      host = await enrollHost(server, owner, workspaceId, "Laptop");
      const socket = await connectHost(server, host);
      sockets.push(socket);
      await startRunningRunner(server, owner, workspaceId, projectId, host.hostId, socket);
      const message = await postMessage(server, owner, workspaceId, projectId, "@art-director entwirf ein Logo");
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

    it("schreibt, listet und liest als Agent; Menschen sehen die Datei", async () => {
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
      expect((await hostFetch("/content?path=fehlt.txt")).status).toBe(404);

      expect((await list()).files.map((entry) => entry.path)).toEqual(["art/logo.svg"]);
    });

    it("lehnt ein falsches Token und einen beendeten Job ab", async () => {
      expect((await hostFetch("", {}, { hostId: host.hostId, hostToken: "falsch" })).status).toBe(401);
      expect((await fetch(`${server.baseUrl}/api/host/jobs/${jobId}/files`)).status).toBe(401);
      await server.sql`UPDATE jobs SET status = 'succeeded' WHERE id = ${jobId}`;
      expect((await hostFetch("")).status).toBe(404);
    });

    it("lehnt den Job eines anderen Hosts ab", async () => {
      const other = await enrollHost(server, owner, workspaceId, "Fremd");
      expect((await hostFetch("", {}, other)).status).toBe(404);
    });
  });
});
