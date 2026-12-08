import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Resvg } from "@resvg/resvg-js";
import { BOARD_REGION_HEADER, BoardChangesResponse, BoardOpsResponse, BoardRegion, BoardResponse, HOST_ID_HEADER, ProjectFile, UPLOAD_HEADER } from "@orca/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { databaseUrl, registerMember, setupAdmin, startServer, type TestServer } from "./helpers.js";
import { connectHost, enrollHost, type EnrolledHost, type TestHostSocket } from "./host-client.js";
import { agentBody, createProject, createTemplate, instantiate, postMessage, startRunningRunner, teamBody } from "./work-helpers.js";

process.env["ORCA_LOGIN_RATE_LIMIT"] = "1000";
const dataDir = mkdtempSync(join(tmpdir(), "orca-board-"));
process.env["ORCA_DATA_DIR"] = dataDir;

const NOTE_ID = "6f0c2a3e-8d1b-4c5a-9e7f-112233445566";

describe.skipIf(databaseUrl === undefined)("Board eines Projekts (mit Postgres)", () => {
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

  const sockets: TestHostSocket[] = [];

  beforeEach(async () => {
    for (const open of sockets.splice(0)) {
      open.close();
    }
    await server.truncate();
    ({ cookie: owner, workspaceId } = await setupAdmin(server));
    projectId = await createProject(server, owner, workspaceId);
  });

  const boardPath = () => `/api/workspaces/${workspaceId}/projects/${projectId}/board`;

  async function ops(body: unknown, cookie = owner) {
    return server.request("POST", `${boardPath()}/ops`, { body, cookie });
  }

  it("legt Elemente an, ändert, antwortet, löscht und liefert Änderungen seit einer Version", async () => {
    const empty = BoardResponse.parse((await server.request("GET", boardPath(), { cookie: owner })).body);
    expect(empty).toEqual({ version: 0, elements: [], events: [] });

    const created = await ops({
      ops: [
        { op: "create", id: NOTE_ID, element: { kind: "note", x: 10, y: 20, w: 200, h: 160, text: "Idee", color: "#FFF3BF" } },
        { op: "create", element: { kind: "stroke", x: 0, y: 0, points: [[0, 0], [10, 5, 0.5]], color: "#1e1e1e", size: 4 } },
        { op: "create", element: { kind: "comment", x: 5, y: 5, text: "Passt das?" } },
      ],
    });
    expect(created.status).toBe(200);
    const first = BoardOpsResponse.parse(created.body);
    expect(first.version).toBe(3);
    expect(first.elements.map((element) => element.data.kind)).toEqual(["note", "stroke", "comment"]);
    expect(first.elements[0]).toMatchObject({ id: NOTE_ID, z: 1, data: { color: "#fff3bf" }, createdBy: { kind: "user", name: "Ada Admin" } });
    const comment = first.elements[2];
    expect(comment?.data).toMatchObject({ resolved: false, replies: [] });

    const changed = BoardOpsResponse.parse(
      (
        await ops({
          ops: [
            { op: "update", id: NOTE_ID, patch: { x: 50, text: "Bessere Idee", z: "front" } },
            { op: "reply", id: comment?.id, text: "Ja!" },
          ],
        })
      ).body,
    );
    expect(changed.version).toBe(5);
    expect(changed.elements.find((element) => element.id === NOTE_ID)).toMatchObject({ z: 4, data: { x: 50, y: 20, text: "Bessere Idee" } });
    expect(changed.elements.find((element) => element.id === comment?.id)?.data).toMatchObject({ replies: [{ text: "Ja!", author: { name: "Ada Admin" } }] });

    await ops({ ops: [{ op: "delete", id: NOTE_ID }] });
    const since = BoardChangesResponse.parse((await server.request("GET", `${boardPath()}/changes?since=3`, { cookie: owner })).body);
    expect(since).toMatchObject({ version: 6, deleted: [NOTE_ID], reset: false });
    expect(since.elements.map((element) => element.id)).toEqual([comment?.id]);
    expect(since.events.map((event) => event.action)).toEqual(["delete", "reply", "update"]);

    const ahead = BoardChangesResponse.parse((await server.request("GET", `${boardPath()}/changes?since=99`, { cookie: owner })).body);
    expect(ahead.reset).toBe(true);

    const full = BoardResponse.parse((await server.request("GET", boardPath(), { cookie: owner })).body);
    expect(full.elements).toHaveLength(2);
    expect(full.events[0]).toMatchObject({ seq: 6, action: "delete", kind: "note" });
  });

  it("lehnt ungültige Änderungen ab und führt dann keine Operation aus", async () => {
    await ops({ ops: [{ op: "create", id: NOTE_ID, element: { kind: "note", x: 0, y: 0, w: 100, h: 100, text: "", color: "#fff3bf" } }] });
    const wrongField = await ops({ ops: [{ op: "update", id: NOTE_ID, patch: { x: 5 } }, { op: "update", id: NOTE_ID, patch: { points: [[0, 0]] } }] });
    expect(wrongField.status).toBe(400);
    expect(JSON.stringify(wrongField.body)).toContain("points");
    const board = BoardResponse.parse((await server.request("GET", boardPath(), { cookie: owner })).body);
    expect(board.version).toBe(1);
    expect(board.elements[0]?.data).toMatchObject({ x: 0 });

    expect((await ops({ ops: [{ op: "create", id: NOTE_ID, element: { kind: "text", x: 0, y: 0, text: "x", fontSize: 20, color: "#1e1e1e" } }] })).status).toBe(409);
    expect((await ops({ ops: [{ op: "reply", id: NOTE_ID, text: "x" }] })).status).toBe(400);
    expect((await ops({ ops: [{ op: "create", element: { kind: "image", x: 0, y: 0, w: 10, h: 10, fileId: NOTE_ID } }] })).status).toBe(400);
  });

  it("verknüpft Bilder aus der Ablage mit ihrem Pfad", async () => {
    const upload = await fetch(`${server.baseUrl}/api/workspaces/${workspaceId}/projects/${projectId}/files/content?path=board%2Fskizze.png`, {
      method: "PUT",
      headers: { cookie: owner, "content-type": "application/octet-stream", [UPLOAD_HEADER]: "1" },
      body: "PNG",
    });
    const file = ProjectFile.parse(await upload.json());
    const res = BoardOpsResponse.parse((await ops({ ops: [{ op: "create", element: { kind: "image", x: 0, y: 0, w: 320, h: 200, fileId: file.id } }] })).body);
    expect(res.elements[0]?.data).toMatchObject({ kind: "image", path: "board/skizze.png" });
  });

  it("zeigt das Board nur Mitgliedern des Workspaces", async () => {
    const otherSetup = await registerMember(server, owner, workspaceId, "member", "bob@example.com");
    expect((await server.request("GET", boardPath(), { cookie: otherSetup.cookie })).status).toBe(200);
    expect((await server.request("GET", boardPath())).status).toBe(401);
  });

  describe("Agents (über den Host)", () => {
    let host: EnrolledHost;
    let jobId: string;

    beforeEach(async () => {
      const template = await createTemplate(server, owner, workspaceId, teamBody({ agents: [agentBody("art-director")] }));
      await instantiate(server, owner, workspaceId, projectId, template.id);
      host = await enrollHost(server, owner, workspaceId, "Laptop");
      const socket = await connectHost(server, host);
      sockets.push(socket);
      await startRunningRunner(server, owner, workspaceId, projectId, host.hostId, socket);
      const message = await postMessage(server, owner, workspaceId, projectId, "@art-director skizziere das Level");
      jobId = String(message.jobId);
      await socket.waitFor("assignJob");
      socket.send({ type: "jobStatus", jobId, status: "running" });
      await expect
        .poll(async () => (await server.sql<{ status: string }[]>`SELECT status FROM jobs WHERE id = ${jobId}`)[0]?.status, { timeout: 2000 })
        .toBe("running");
    });

    function hostFetch(path: string, init: { method?: string; headers?: Record<string, string>; body?: string | Uint8Array<ArrayBuffer> } = {}): Promise<Response> {
      return fetch(`${server.baseUrl}/api/host/jobs/${jobId}${path}`, {
        ...init,
        headers: { [HOST_ID_HEADER]: host.hostId, authorization: `Bearer ${host.hostToken}`, ...init.headers },
      });
    }

    it("liest, ändert mit Urheber «Agent», legt Bilder aus der Ablage ab und rendert das Board als PNG", async () => {
      await ops({ ops: [{ op: "create", id: NOTE_ID, element: { kind: "note", x: 0, y: 0, w: 200, h: 120, text: "Von Eme", color: "#fff3bf" } }] });
      const read = BoardResponse.parse(await (await hostFetch("/board")).json());
      expect(read.elements[0]?.data).toMatchObject({ text: "Von Eme" });

      const png = new Resvg('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20" fill="#1572a1"/></svg>').render().asPng();
      const put = await hostFetch("/files/content?path=board/skizze.png", { method: "PUT", headers: { "content-type": "application/octet-stream", [UPLOAD_HEADER]: "1" }, body: new Uint8Array(png) });
      expect(put.status).toBe(200);

      const edit = await hostFetch("/board/ops", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ops: [
            { op: "update", id: NOTE_ID, patch: { x: 300 } },
            { op: "add_image", path: "board/skizze.png", x: 0, y: 200, w: 200 },
            { op: "create", element: { kind: "text", x: 0, y: -60, text: "Level 1", fontSize: 32, color: "#1e1e1e" } },
          ],
        }),
      });
      expect(edit.status).toBe(200);
      const result = BoardOpsResponse.parse(await edit.json());
      const image = result.elements.find((element) => element.data.kind === "image");
      expect(image?.data).toMatchObject({ w: 200, h: 100, path: "board/skizze.png" });
      expect(image?.createdBy).toMatchObject({ kind: "agent", name: "Agent art-director", jobId });
      expect(result.elements.find((element) => element.id === NOTE_ID)?.updatedBy).toMatchObject({ kind: "agent" });

      const missing = await hostFetch("/board/ops", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ops: [{ op: "add_image", path: "gibt/es-nicht.png", x: 0, y: 0 }] }) });
      expect(missing.status).toBe(404);

      const view = await hostFetch("/board/view");
      expect(view.status).toBe(200);
      expect(view.headers.get("content-type")).toBe("image/png");
      const region = BoardRegion.parse(JSON.parse(view.headers.get(BOARD_REGION_HEADER) ?? "null"));
      expect(region.x).toBeLessThan(0);
      const bytes = Buffer.from(await view.arrayBuffer());
      expect(bytes.subarray(1, 4).toString("ascii")).toBe("PNG");

      const human = BoardResponse.parse((await server.request("GET", boardPath(), { cookie: owner })).body);
      expect(human.events[0]?.actor).toMatchObject({ kind: "agent", jobNumber: 1 });
    });

    it("lehnt fremde Hosts und beendete Jobs ab", async () => {
      expect((await fetch(`${server.baseUrl}/api/host/jobs/${jobId}/board`)).status).toBe(401);
      await server.sql`UPDATE jobs SET status = 'succeeded' WHERE id = ${jobId}`;
      expect((await hostFetch("/board")).status).toBe(404);
    });
  });
});
