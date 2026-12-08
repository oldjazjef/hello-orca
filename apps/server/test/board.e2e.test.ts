import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BoardChangesResponse, BoardOpsResponse, BoardResponse, ProjectFile, UPLOAD_HEADER } from "@orca/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { databaseUrl, registerMember, setupAdmin, startServer, type TestServer } from "./helpers.js";
import { createProject } from "./work-helpers.js";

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

  beforeEach(async () => {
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
});
