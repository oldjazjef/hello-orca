import { ChatMessage, MentionCandidateListResponse } from "@orca/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { databaseUrl, registerMember, setupAdmin, startServer, type TestServer } from "./helpers.js";
import { agentBody, createProject, createTemplate, idOf, instantiate, listMessages, postMessage, teamBody } from "./work-helpers.js";

process.env["ORCA_LOGIN_RATE_LIMIT"] = "1000";

describe.skipIf(databaseUrl === undefined)("Project chat (with Postgres)", () => {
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

  it("stores messages as a human and reads them ascending with cursor pagination", async () => {
    for (let i = 1; i <= 5; i += 1) {
      const message = await postMessage(server, owner, workspaceId, projectId, `Message ${String(i)}`);
      expect(message).toMatchObject({ kind: "human", authorName: "Ada Admin", threadId: null, mentions: [] });
      // Without a mention the message goes to the coordinator (a job), but it stays a message in the main channel.
      expect(message.jobId).toEqual(expect.any(String));
    }

    const newest = await listMessages(server, owner, workspaceId, projectId, "?limit=2");
    expect(newest.messages.map((message) => message.body)).toEqual(["Message 4", "Message 5"]);
    expect(newest.nextCursor).not.toBeNull();

    const older = await listMessages(server, owner, workspaceId, projectId, `?limit=2&before=${String(newest.nextCursor)}`);
    expect(older.messages.map((message) => message.body)).toEqual(["Message 2", "Message 3"]);

    const oldest = await listMessages(server, owner, workspaceId, projectId, `?limit=2&before=${String(older.nextCursor)}`);
    expect(oldest.messages.map((message) => message.body)).toEqual(["Message 1"]);
    expect(oldest.nextCursor).toBeNull();
  });

  it("resolves @mentions against members, teams and agents; email addresses do not count", async () => {
    const template = await createTemplate(server, owner, workspaceId, teamBody({ agents: [agentBody("code-reviewer")] }));
    const team = await instantiate(server, owner, workspaceId, projectId, template.id);
    const mia = await registerMember(server, owner, workspaceId, "member", "mia@example.com");

    const message = await postMessage(server, owner, workspaceId, projectId, "@mia, @code and @Code-Reviewer, mail to ada@example.com, @nobody");
    expect(message.mentions).toEqual([
      { kind: "user", id: mia.userId, handle: "mia" },
      { kind: "team", id: team.id, handle: "code" },
      { kind: "agent", id: team.agents[0]?.id, handle: "code-reviewer" },
    ]);
  });

  it("returns suggestions for the @mention completion", async () => {
    const template = await createTemplate(server, owner, workspaceId, teamBody({ agents: [agentBody("code-reviewer", "claude")] }));
    await instantiate(server, owner, workspaceId, projectId, template.id);
    await registerMember(server, owner, workspaceId, "member", "mia@example.com");
    const res = await server.request("GET", `/api/workspaces/${workspaceId}/projects/${projectId}/mention-candidates`, { cookie: owner });
    const { candidates } = MentionCandidateListResponse.parse(res.body);
    // Every project's coordinator (FR-KOOR-01) is included with agent and team.
    expect(candidates.map((candidate) => [candidate.kind, candidate.handle])).toEqual([
      ["agent", "code-reviewer"],
      ["agent", "koordinator"],
      ["team", "code"],
      ["team", "koordination"],
      ["user", "ada-admin"],
      ["user", "mia"],
    ]);
  });

  it("creates threads: the thread list contains the root, replies stay in the thread, a mention there is a follow-up task", async () => {
    const template = await createTemplate(server, owner, workspaceId, teamBody({ agents: [agentBody("code-reviewer")] }));
    await instantiate(server, owner, workspaceId, projectId, template.id);
    const root = await postMessage(server, owner, workspaceId, projectId, "@code-reviewer check the code");
    expect(root.jobId).not.toBeNull();

    const plain = await postMessage(server, owner, workspaceId, projectId, "Thanks, looks good", root.id);
    expect(plain).toMatchObject({ threadId: root.id, jobId: null });
    // The job is still waiting (no runner): so that the message does not go nowhere, the coordinator answers in the thread.
    expect(await server.sql`SELECT count(*)::int AS n FROM jobs WHERE coordinator`).toEqual([{ n: 1 }]);
    const coordinatorThread = await listMessages(server, owner, workspaceId, projectId, `?threadId=${root.id}`);
    const coordinatorRoot = coordinatorThread.messages.find((message) => message.body.startsWith("The coordinator is looking at job #"));
    expect(coordinatorRoot).toMatchObject({ threadId: root.id, kind: "system" });
    expect(coordinatorRoot?.jobId).not.toBeNull();

    // A mention in the thread is a follow-up task: its own job on the first one's branch, root in the main channel.
    const reply = await postMessage(server, owner, workspaceId, projectId, "Please also @code-reviewer in the thread", root.id);
    expect(reply).toMatchObject({ threadId: root.id, jobId: null });
    const rows = await server.sql<{ number: number; branch: string; thread_root_message_id: string; instruction: string }[]>`
      SELECT number, branch, thread_root_message_id, instruction FROM jobs WHERE NOT coordinator ORDER BY number`;
    expect(rows).toHaveLength(2);
    const [first, followUp] = rows;
    expect(followUp?.branch).toBe(first?.branch);
    expect(followUp?.instruction).toContain("Please also @code-reviewer in the thread");
    expect(followUp?.instruction).toContain(`Follow-up task to job #${String(first?.number)}`);

    const main = await listMessages(server, owner, workspaceId, projectId);
    expect(main.messages.map((message) => message.id)).toEqual([root.id, followUp?.thread_root_message_id]);

    const thread = await listMessages(server, owner, workspaceId, projectId, `?threadId=${root.id}`);
    expect(thread.messages.map((message) => message.id)).toEqual(expect.arrayContaining([root.id, plain.id, reply.id]));
    expect(thread.messages[0]?.id).toBe(root.id);
    expect(thread.messages.some((message) => message.kind === "system" && message.body.startsWith(`Follow-up task: #${String(followUp?.number)}`))).toBe(true);

    // Replies into a thread that is not a main channel message do not exist.
    expect((await server.request("POST", messagesPath(), { body: { body: "x", threadId: reply.id }, cookie: owner })).status).toBe(404);
    expect((await server.request("GET", `${messagesPath()}?threadId=${reply.id}`, { cookie: owner })).status).toBe(404);
  });

  it("rejects empty messages and requires membership in the workspace", async () => {
    expect((await server.request("POST", messagesPath(), { body: { body: "   " }, cookie: owner })).status).toBe(400);
    expect((await server.request("POST", messagesPath(), { body: { body: "ok", threadId: "not-a-uuid" }, cookie: owner })).status).toBe(400);

    const other = await server.request("POST", "/api/workspaces", { body: { name: "Other" }, cookie: owner });
    const stranger = await registerMember(server, owner, idOf(other.body), "member", "stranger@example.com");
    expect((await server.request("GET", messagesPath(), { cookie: stranger.cookie })).status).toBe(404);
    expect((await server.request("POST", messagesPath(), { body: { body: "hello" }, cookie: stranger.cookie })).status).toBe(404);

    const mia = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
    const posted = await server.request("POST", messagesPath(), { body: { body: "Hello from Mia" }, cookie: mia.cookie });
    expect(ChatMessage.parse(posted.body).authorName).toBe("mia");
    expect((await server.request("GET", messagesPath(), { cookie: owner })).status).toBe(200);
  });

  it("is not reachable without sign-in", async () => {
    expect((await server.request("GET", messagesPath())).status).toBe(401);
  });
});
