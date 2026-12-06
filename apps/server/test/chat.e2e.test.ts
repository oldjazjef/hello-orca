import { ChatMessage, MentionCandidateListResponse } from "@orca/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { databaseUrl, registerMember, setupAdmin, startServer, type TestServer } from "./helpers.js";
import { agentBody, createProject, createTemplate, idOf, instantiate, listMessages, postMessage, teamBody } from "./work-helpers.js";

process.env["ORCA_LOGIN_RATE_LIMIT"] = "1000";

describe.skipIf(databaseUrl === undefined)("Projekt-Chat (mit Postgres)", () => {
  let server: TestServer;
  let owner: string;
  let workspaceId: string;
  let projectId: string;

  beforeAll(async () => {
    server = await startServer();
  });

  afterAll(async () => {
    await server.close();
  });

  beforeEach(async () => {
    await server.truncate();
    ({ cookie: owner, workspaceId } = await setupAdmin(server));
    projectId = await createProject(server, owner, workspaceId);
  });

  const messagesPath = () => `/api/workspaces/${workspaceId}/projects/${projectId}/messages`;

  it("speichert Nachrichten als Mensch und liest sie aufsteigend mit Cursor-Paginierung", async () => {
    for (let i = 1; i <= 5; i += 1) {
      const message = await postMessage(server, owner, workspaceId, projectId, `Nachricht ${String(i)}`);
      expect(message).toMatchObject({ kind: "human", authorName: "Ada Admin", threadId: null, jobId: null, mentions: [] });
    }

    const newest = await listMessages(server, owner, workspaceId, projectId, "?limit=2");
    expect(newest.messages.map((message) => message.body)).toEqual(["Nachricht 4", "Nachricht 5"]);
    expect(newest.nextCursor).not.toBeNull();

    const older = await listMessages(server, owner, workspaceId, projectId, `?limit=2&before=${String(newest.nextCursor)}`);
    expect(older.messages.map((message) => message.body)).toEqual(["Nachricht 2", "Nachricht 3"]);

    const oldest = await listMessages(server, owner, workspaceId, projectId, `?limit=2&before=${String(older.nextCursor)}`);
    expect(oldest.messages.map((message) => message.body)).toEqual(["Nachricht 1"]);
    expect(oldest.nextCursor).toBeNull();
  });

  it("löst @mentions gegen Mitglieder, Teams und Agents auf; E-Mail-Adressen zählen nicht", async () => {
    const template = await createTemplate(server, owner, workspaceId, teamBody({ agents: [agentBody("code-reviewer")] }));
    const team = await instantiate(server, owner, workspaceId, projectId, template.id);
    const mia = await registerMember(server, owner, workspaceId, "member", "mia@example.com");

    const message = await postMessage(server, owner, workspaceId, projectId, "@mia, @code und @Code-Reviewer, mail an ada@example.com, @niemand");
    expect(message.mentions).toEqual([
      { kind: "user", id: mia.userId, handle: "mia" },
      { kind: "team", id: team.id, handle: "code" },
      { kind: "agent", id: team.agents[0]?.id, handle: "code-reviewer" },
    ]);
  });

  it("liefert Vorschläge für die @mention-Vervollständigung", async () => {
    const template = await createTemplate(server, owner, workspaceId, teamBody({ agents: [agentBody("code-reviewer", "claude")] }));
    await instantiate(server, owner, workspaceId, projectId, template.id);
    await registerMember(server, owner, workspaceId, "member", "mia@example.com");
    const res = await server.request("GET", `/api/workspaces/${workspaceId}/projects/${projectId}/mention-candidates`, { cookie: owner });
    const { candidates } = MentionCandidateListResponse.parse(res.body);
    // Der Koordinator jedes Projekts (FR-KOOR-01) ist mit Agent und Team dabei.
    expect(candidates.map((candidate) => [candidate.kind, candidate.handle])).toEqual([
      ["agent", "code-reviewer"],
      ["agent", "koordinator"],
      ["team", "code"],
      ["team", "koordination"],
      ["user", "ada-admin"],
      ["user", "mia"],
    ]);
  });

  it("legt Threads an: Die Thread-Liste enthält die Wurzel, Antworten bleiben im Thread und Erwähnungen dort legen keinen Job an", async () => {
    const template = await createTemplate(server, owner, workspaceId, teamBody({ agents: [agentBody("code-reviewer")] }));
    await instantiate(server, owner, workspaceId, projectId, template.id);
    const root = await postMessage(server, owner, workspaceId, projectId, "@code-reviewer prüfe den Code");
    expect(root.jobId).not.toBeNull();

    const reply = await postMessage(server, owner, workspaceId, projectId, "Bitte auch @code-reviewer im Thread", root.id);
    expect(reply).toMatchObject({ threadId: root.id, jobId: null });

    const main = await listMessages(server, owner, workspaceId, projectId);
    expect(main.messages.map((message) => message.id)).toEqual([root.id]);

    const thread = await listMessages(server, owner, workspaceId, projectId, `?threadId=${root.id}`);
    expect(thread.messages.map((message) => message.id)).toEqual(expect.arrayContaining([root.id, reply.id]));
    expect(thread.messages[0]?.id).toBe(root.id);
    expect(await server.sql`SELECT count(*)::int AS n FROM jobs`).toEqual([{ n: 1 }]);

    // Antworten in einen Thread, der keine Hauptkanal-Nachricht ist, gibt es nicht.
    expect((await server.request("POST", messagesPath(), { body: { body: "x", threadId: reply.id }, cookie: owner })).status).toBe(404);
    expect((await server.request("GET", `${messagesPath()}?threadId=${reply.id}`, { cookie: owner })).status).toBe(404);
  });

  it("lehnt leere Nachrichten ab und verlangt Mitgliedschaft im Workspace", async () => {
    expect((await server.request("POST", messagesPath(), { body: { body: "   " }, cookie: owner })).status).toBe(400);
    expect((await server.request("POST", messagesPath(), { body: { body: "ok", threadId: "nicht-uuid" }, cookie: owner })).status).toBe(400);

    const other = await server.request("POST", "/api/workspaces", { body: { name: "Anderer" }, cookie: owner });
    const stranger = await registerMember(server, owner, idOf(other.body), "member", "fremd@example.com");
    expect((await server.request("GET", messagesPath(), { cookie: stranger.cookie })).status).toBe(404);
    expect((await server.request("POST", messagesPath(), { body: { body: "hallo" }, cookie: stranger.cookie })).status).toBe(404);

    const mia = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
    const posted = await server.request("POST", messagesPath(), { body: { body: "Hallo von Mia" }, cookie: mia.cookie });
    expect(ChatMessage.parse(posted.body).authorName).toBe("mia");
    expect((await server.request("GET", messagesPath(), { cookie: owner })).status).toBe(200);
  });

  it("ist nicht ohne Anmeldung erreichbar", async () => {
    expect((await server.request("GET", messagesPath())).status).toBe(401);
  });
});
