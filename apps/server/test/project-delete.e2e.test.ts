import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AuditListResponse, ChatMessage, JobListResponse, ProjectListResponse, UPLOAD_HEADER } from "@orca/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { connectHost, enrollHost, type TestHostSocket } from "./host-client.js";
import { databaseUrl, registerMember, setupAdmin, startServer, type TestServer } from "./helpers.js";
import { agentBody, createProject, createTemplate, instantiate, postMessage, startRunningRunner, teamBody } from "./work-helpers.js";

process.env["ORCA_LOGIN_RATE_LIMIT"] = "1000";
const dataDir = mkdtempSync(join(tmpdir(), "orca-project-delete-"));
process.env["ORCA_DATA_DIR"] = dataDir;

/** Tabellen, die über `project_id` direkt an einem Projekt hängen. */
const PROJECT_TABLES = [
  "project_repositories",
  "runners",
  "project_teams",
  "project_agents",
  "chat_messages",
  "jobs",
  "plans",
  "project_files",
  "board_elements",
  "board_events",
] as const;

describe.skipIf(databaseUrl === undefined)("Projekt löschen (mit Postgres)", () => {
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
    for (const socket of sockets.splice(0)) {
      socket.close();
    }
    await server.truncate();
    ({ cookie: owner, workspaceId } = await setupAdmin(server));
    projectId = await createProject(server, owner, workspaceId, "Mind World");
  });

  const projectPath = () => `/api/workspaces/${workspaceId}/projects/${projectId}`;

  async function rowsFor(table: (typeof PROJECT_TABLES)[number]): Promise<number> {
    const [row] = await server.sql`SELECT count(*)::int AS n FROM ${server.sql(table)} WHERE project_id = ${projectId}`;
    return Number(row?.["n"]);
  }

  it("löscht das Projekt samt Chat, Jobs, Teams, Ablage, Board und Runnern und stoppt laufende Runner", async () => {
    const template = await createTemplate(server, owner, workspaceId, teamBody({ agents: [agentBody("code-reviewer")] }));
    await instantiate(server, owner, workspaceId, projectId, template.id);
    await server.request("POST", `${projectPath()}/repositories`, { body: { url: "https://github.com/firma/spiel.git", alias: "spiel" }, cookie: owner });
    const host = await enrollHost(server, owner, workspaceId);
    const socket = await connectHost(server, host);
    sockets.push(socket);
    const runnerId = await startRunningRunner(server, owner, workspaceId, projectId, host.hostId, socket);
    const message: ChatMessage = await postMessage(server, owner, workspaceId, projectId, "@code-reviewer prüfe das Modul");
    await socket.waitFor("assignJob");
    expect(JobListResponse.parse((await server.request("GET", `${projectPath()}/jobs`, { cookie: owner })).body).jobs[0]?.id).toBe(message.jobId);
    const upload = await fetch(`${server.baseUrl}${projectPath()}/files/content?path=${encodeURIComponent("chat/notiz.txt")}`, {
      method: "PUT",
      headers: { cookie: owner, "content-type": "application/octet-stream", [UPLOAD_HEADER]: "1" },
      body: "Hallo",
    });
    expect(upload.status).toBe(200);
    await server.request("POST", `${projectPath()}/board/ops`, {
      body: { ops: [{ op: "create", element: { kind: "note", x: 0, y: 0, w: 100, h: 80, text: "Idee", color: "#FFF3BF" } }] },
      cookie: owner,
    });
    for (const table of PROJECT_TABLES.filter((name) => name !== "plans")) {
      expect(await rowsFor(table), table).toBeGreaterThan(0);
    }
    expect(existsSync(join(dataDir, "files", projectId))).toBe(true);

    const res = await server.request("DELETE", projectPath(), { body: { confirmName: "  Mind World " }, cookie: owner });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });

    expect(await socket.waitFor("stopRunner")).toEqual({ type: "stopRunner", runnerId });
    for (const table of PROJECT_TABLES) {
      expect(await rowsFor(table), table).toBe(0);
    }
    expect(existsSync(join(dataDir, "files", projectId))).toBe(false);
    expect((await server.request("GET", projectPath(), { cookie: owner })).status).toBe(404);
    expect(ProjectListResponse.parse((await server.request("GET", `/api/workspaces/${workspaceId}/projects`, { cookie: owner })).body).projects).toEqual([]);
    // Der Host liegt im Workspace und bleibt bestehen; nur die Runner des Projekts sind weg.
    const [hostRow] = await server.sql`SELECT count(*)::int AS n FROM hosts WHERE id = ${host.hostId}`;
    expect(hostRow?.["n"]).toBe(1);

    const audit = AuditListResponse.parse((await server.request("GET", `/api/workspaces/${workspaceId}/audit`, { cookie: owner })).body);
    expect(audit.entries[0]).toMatchObject({ action: "project.deleted", target: { projectId, name: "Mind World" } });
  });

  it("verlangt den genauen Projektnamen", async () => {
    expect((await server.request("DELETE", projectPath(), { body: { confirmName: "mind world" }, cookie: owner })).status).toBe(400);
    expect((await server.request("DELETE", projectPath(), { body: { confirmName: "" }, cookie: owner })).status).toBe(400);
    expect((await server.request("DELETE", projectPath(), { body: {}, cookie: owner })).status).toBe(400);
    expect((await server.request("GET", projectPath(), { cookie: owner })).status).toBe(200);
  });

  it("erlaubt das Löschen nur Owner und Admins; fremde Workspaces sehen 404", async () => {
    const member = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
    expect((await server.request("DELETE", projectPath(), { body: { confirmName: "Mind World" }, cookie: member.cookie })).status).toBe(403);

    const other = await server.request("POST", "/api/workspaces", { body: { name: "Anderer" }, cookie: owner });
    const otherId = (other.body as { id: string }).id;
    expect((await server.request("DELETE", `/api/workspaces/${otherId}/projects/${projectId}`, { body: { confirmName: "Mind World" }, cookie: owner })).status).toBe(404);

    const admin = await registerMember(server, owner, workspaceId, "admin", "ada2@example.com");
    expect((await server.request("DELETE", projectPath(), { body: { confirmName: "Mind World" }, cookie: admin.cookie })).status).toBe(200);
    expect((await server.request("DELETE", projectPath(), { body: { confirmName: "Mind World" }, cookie: owner })).status).toBe(404);
  });
});
