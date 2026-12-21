import { ChatMessage, ContextMentionCandidateListResponse, MentionCandidateListResponse } from "@orca/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { databaseUrl, registerMember, setupAdmin, startServer, type TestServer } from "./helpers.js";
import { agentBody, createProject, createTemplate, idOf, instantiate, listJobs, listMessages, postMessage, teamBody } from "./work-helpers.js";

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

  it("suggests references, boards and jobs for @ref:, @board:, @job: and gives the agent what they point to", async () => {
    const base = `/api/workspaces/${workspaceId}/projects/${projectId}`;
    const mira = { name: "Mira", kind: "character", description: "Curious apprentice mage.", traits: ["red hair"], palette: [], promptTemplate: "" };
    expect((await server.request("PUT", `${base}/references/mira`, { cookie: owner, body: mira })).status).toBe(200);
    expect((await server.request("POST", `${base}/boards`, { cookie: owner, body: { name: "Level Ideen Ä" } })).status).toBe(201);
    const template = await createTemplate(server, owner, workspaceId, teamBody({ agents: [agentBody("code-reviewer")] }));
    await instantiate(server, owner, workspaceId, projectId, template.id);
    const first = await postMessage(server, owner, workspaceId, projectId, "@code-reviewer draw the title screen");
    expect(first.jobId).not.toBeNull();

    const res = await server.request("GET", `${base}/context-mention-candidates`, { cookie: owner });
    const { candidates } = ContextMentionCandidateListResponse.parse(res.body);
    expect(candidates.map((candidate) => [candidate.kind, candidate.key, candidate.label])).toEqual([
      ["ref", "mira", "Mira"],
      ["board", "board", "Board"],
      ["board", "level-ideen-a", "Level Ideen Ä"],
      ["job", "1", "draw the title screen"],
    ]);

    // @ref: is not a mention of a person, team or agent; the coordinator gets the context below the text.
    const message = await postMessage(server, owner, workspaceId, projectId, "Use @ref:mira on @board:level-ideen-a like in @job:1 and @job:99");
    expect(message.mentions).toEqual([]);
    expect(message.body).toBe("Use @ref:mira on @board:level-ideen-a like in @job:1 and @job:99");
    const [coordinator] = await server.sql<{ instruction: string }[]>`SELECT instruction FROM jobs WHERE coordinator ORDER BY number DESC LIMIT 1`;
    const instruction = coordinator?.instruction ?? "";
    expect(instruction).toContain('@ref:mira = reference "Mira", character');
    expect(instruction).toContain('mcp__orca__read_reference (reference: "mira")');
    expect(instruction).toContain('@board:level-ideen-a = board "Level Ideen Ä"');
    expect(instruction).toContain("@job:1 = job #1 by @code-reviewer (queued)");
    expect(instruction).toContain("Task: @code-reviewer draw the title screen");
    expect(instruction).toContain("@job:99: no job #99 in the project.");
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

    // A mention in the thread is a follow-up task: its own job on the first one's branch, a sub-task in the same thread.
    const reply = await postMessage(server, owner, workspaceId, projectId, "Please also @code-reviewer in the thread", root.id);
    expect(reply).toMatchObject({ threadId: root.id, jobId: null });
    const rows = await server.sql<{ number: number; branch: string; thread_root_message_id: string; instruction: string }[]>`
      SELECT number, branch, thread_root_message_id, instruction FROM jobs WHERE NOT coordinator ORDER BY number`;
    expect(rows).toHaveLength(2);
    const [first, followUp] = rows;
    expect(followUp?.branch).toBe(first?.branch);
    expect(followUp?.instruction).toContain("Please also @code-reviewer in the thread");
    expect(followUp?.instruction).toContain(`Follow-up task to job #${String(first?.number)}`);

    // The main channel keeps one entry for the work; the follow-up task's root is in the thread.
    const main = await listMessages(server, owner, workspaceId, projectId);
    expect(main.messages.map((message) => message.id)).toEqual([root.id]);

    const thread = await listMessages(server, owner, workspaceId, projectId, `?threadId=${root.id}`);
    expect(thread.messages.map((message) => message.id)).toEqual(expect.arrayContaining([root.id, plain.id, reply.id, followUp?.thread_root_message_id]));
    expect(thread.messages[0]?.id).toBe(root.id);
    expect(thread.messages.find((message) => message.id === followUp?.thread_root_message_id)?.body).toMatch(new RegExp(`^Follow-up task to #${String(first?.number)} for @code-reviewer`));

    // The follow-up task knows its work: the first job and its thread.
    const followUpJob = (await listJobs(server, owner, workspaceId, projectId)).jobs.find((job) => job.number === followUp?.number);
    const firstJob = (await listJobs(server, owner, workspaceId, projectId)).jobs.find((job) => job.number === first?.number);
    expect(followUpJob).toMatchObject({ workJobId: firstJob?.id, workThreadId: root.id });
    expect(firstJob).toMatchObject({ workJobId: null, workThreadId: root.id });

    // Replies into a thread that is not a main channel message do not exist.
    expect((await server.request("POST", messagesPath(), { body: { body: "x", threadId: reply.id }, cookie: owner })).status).toBe(404);
    expect((await server.request("GET", `${messagesPath()}?threadId=${reply.id}`, { cookie: owner })).status).toBe(404);
  });

  it("answers a message in the thread of a running job right away as plain text, without starting a job", async () => {
    const template = await createTemplate(server, owner, workspaceId, teamBody({ agents: [agentBody("code-reviewer")] }));
    await instantiate(server, owner, workspaceId, projectId, template.id);
    const root = await postMessage(server, owner, workspaceId, projectId, "@code-reviewer draw the panels");
    await server.sql`UPDATE jobs SET status = 'running', started_at = now() - interval '12 minutes', activity = 'Draws panel-3.png' WHERE thread_root_message_id = ${root.id}`;

    const question = await postMessage(server, owner, workspaceId, projectId, "wie weit bist du?", root.id);
    expect(question.jobId).toBeNull();
    expect(await server.sql`SELECT count(*)::int AS n FROM jobs`).toEqual([{ n: 1 }]);
    const thread = await listMessages(server, owner, workspaceId, projectId, `?threadId=${root.id}`);
    const answer = thread.messages.at(-1);
    expect(answer).toMatchObject({ kind: "job_status", threadId: root.id });
    expect(answer?.body).toMatch(/^#1 \(@code-reviewer\) is still running \(for 12 min\)\. Now: Draws panel-3\.png\./);
  });

  it("continues a finished job when a human replies in its thread: same agent, branch and thread", async () => {
    const template = await createTemplate(server, owner, workspaceId, teamBody({ agents: [agentBody("code-reviewer")] }));
    await instantiate(server, owner, workspaceId, projectId, template.id);
    const root = await postMessage(server, owner, workspaceId, projectId, "@code-reviewer check the code");
    await server.sql`UPDATE jobs SET status = 'succeeded', finished_at = now() WHERE thread_root_message_id = ${root.id}`;

    await postMessage(server, owner, workspaceId, projectId, "Yes, go ahead", root.id);
    const rows = await server.sql<{ id: string; number: number; branch: string; coordinator: boolean; agent_handle: string; instruction: string; continues_job_id: string | null; thread_root_message_id: string }[]>`
      SELECT id, number, branch, coordinator, agent_handle, instruction, continues_job_id, thread_root_message_id FROM jobs ORDER BY number`;
    expect(rows).toHaveLength(2);
    const [first, next] = rows;
    expect(next).toMatchObject({ coordinator: false, agent_handle: "code-reviewer", branch: first?.branch, continues_job_id: first?.id });
    expect(next?.instruction.startsWith("Yes, go ahead")).toBe(true);
    expect(next?.instruction).toContain(`This continues job #${String(first?.number)}`);

    // The continuation lives in the same thread; the main channel stays as it was.
    const thread = await listMessages(server, owner, workspaceId, projectId, `?threadId=${root.id}`);
    const note = thread.messages.find((message) => message.id === next?.thread_root_message_id);
    expect(note).toMatchObject({ kind: "system", threadId: root.id, body: `Continuing #${String(first?.number)} as #${String(next?.number)} (@code-reviewer).` });
    const main = await listMessages(server, owner, workspaceId, projectId);
    expect(main.messages.map((message) => message.id)).toEqual([root.id]);

    // While the continuation is running, a reply starts nothing (hello-orca answers with the state as text); once it is
    // done, the next reply continues it.
    await server.sql`UPDATE jobs SET status = 'running' WHERE id = ${next?.id ?? ""}`;
    await postMessage(server, owner, workspaceId, projectId, "Also the tests", root.id);
    expect(await server.sql`SELECT count(*)::int AS n FROM jobs`).toEqual([{ n: 2 }]);
    await server.sql`UPDATE jobs SET status = 'succeeded' WHERE id = ${next?.id ?? ""}`;
    await postMessage(server, owner, workspaceId, projectId, "And the docs", root.id);
    const [third] = await server.sql<{ continues_job_id: string; branch: string }[]>`SELECT continues_job_id, branch FROM jobs ORDER BY number DESC LIMIT 1`;
    expect(third).toEqual({ continues_job_id: next?.id, branch: first?.branch });
  });

  it("a mention in a coordinator's thread starts a sub-task there on its own branch; replies to it address that job", async () => {
    const template = await createTemplate(server, owner, workspaceId, teamBody({ agents: [agentBody("code-reviewer")] }));
    await instantiate(server, owner, workspaceId, projectId, template.id);
    const root = await postMessage(server, owner, workspaceId, projectId, "Build the weather warning");
    await server.sql`UPDATE jobs SET status = 'succeeded', finished_at = now() WHERE thread_root_message_id = ${root.id}`;

    await postMessage(server, owner, workspaceId, projectId, "@code-reviewer take screenshots, light and dark", root.id);
    const jobsNow = (await listJobs(server, owner, workspaceId, projectId)).jobs;
    const coordinator = jobsNow.find((job) => job.coordinator);
    const task = jobsNow.find((job) => job.agentHandle === "code-reviewer");
    expect(task).toMatchObject({ workJobId: coordinator?.id, workThreadId: root.id, instruction: "@code-reviewer take screenshots, light and dark" });
    expect(task?.branch).not.toBe(coordinator?.branch);
    // One entry in the main channel; the task's root is in the thread.
    expect((await listMessages(server, owner, workspaceId, projectId)).messages.map((message) => message.id)).toEqual([root.id]);
    const thread = await listMessages(server, owner, workspaceId, projectId, `?threadId=${root.id}`);
    expect(thread.messages.find((message) => message.id === task?.threadRootMessageId)).toMatchObject({ kind: "system", body: "Task for @code-reviewer: take screenshots, light and dark" });

    // The sub-task's root opens the work's thread; a reply there addresses the sub-task (here: it continues it).
    const viaTask = await listMessages(server, owner, workspaceId, projectId, `?threadId=${task?.threadRootMessageId ?? ""}`);
    expect(viaTask.messages[0]?.id).toBe(root.id);
    await server.sql`UPDATE jobs SET status = 'succeeded', finished_at = now() WHERE id = ${task?.id ?? ""}`;
    const reply = await postMessage(server, owner, workspaceId, projectId, "Also a mobile one", task?.threadRootMessageId);
    expect(reply.threadId).toBe(root.id);
    const [latest] = await server.sql<{ continues_job_id: string; coordinator: boolean }[]>`SELECT continues_job_id, coordinator FROM jobs ORDER BY number DESC LIMIT 1`;
    expect(latest).toEqual({ continues_job_id: task?.id, coordinator: false });
  });

  it("continues a finished coordinator run in its thread instead of ignoring the reply", async () => {
    const root = await postMessage(server, owner, workspaceId, projectId, "Look at the game");
    await server.sql`UPDATE jobs SET status = 'succeeded', finished_at = now() WHERE thread_root_message_id = ${root.id}`;
    await postMessage(server, owner, workspaceId, projectId, "Yes, make the plan", root.id);
    const rows = await server.sql<{ id: string; coordinator: boolean; continues_job_id: string | null; instruction: string; team_prompt: string }[]>`
      SELECT id, coordinator, continues_job_id, instruction, team_prompt FROM jobs ORDER BY number`;
    expect(rows).toHaveLength(2);
    const [first, next] = rows;
    expect(next).toMatchObject({ coordinator: true, continues_job_id: first?.id, team_prompt: first?.team_prompt });
    expect(next?.instruction).toContain("propose the plan");

    // Mentioning the coordinator in its own thread continues it as well.
    await server.sql`UPDATE jobs SET status = 'succeeded' WHERE id = ${next?.id ?? ""}`;
    await postMessage(server, owner, workspaceId, projectId, "@koordinator go on", root.id);
    const [third] = await server.sql<{ coordinator: boolean; continues_job_id: string }[]>`SELECT coordinator, continues_job_id FROM jobs ORDER BY number DESC LIMIT 1`;
    expect(third).toEqual({ coordinator: true, continues_job_id: next?.id });
  });

  it("asks the coordinator about the state when a reply comes into the thread of a failed job", async () => {
    const template = await createTemplate(server, owner, workspaceId, teamBody({ agents: [agentBody("code-reviewer")] }));
    await instantiate(server, owner, workspaceId, projectId, template.id);
    const root = await postMessage(server, owner, workspaceId, projectId, "@code-reviewer check the code");
    await server.sql`UPDATE jobs SET status = 'failed', finished_at = now() WHERE thread_root_message_id = ${root.id}`;
    await postMessage(server, owner, workspaceId, projectId, "What happened?", root.id);
    const [next] = await server.sql<{ coordinator: boolean; continues_job_id: string | null }[]>`SELECT coordinator, continues_job_id FROM jobs ORDER BY number DESC LIMIT 1`;
    expect(next).toEqual({ coordinator: true, continues_job_id: null });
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
