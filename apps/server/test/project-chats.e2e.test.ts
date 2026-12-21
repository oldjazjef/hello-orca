import { ChatActivityResponse, ChatMessage, JobListResponse, ProjectChat, ProjectChatListResponse } from "@orca/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { databaseUrl, registerMember, setupAdmin, startServer, type TestServer } from "./helpers.js";
import { createProject, listMessages, postMessage } from "./work-helpers.js";

process.env["ORCA_LOGIN_RATE_LIMIT"] = "1000";

describe.skipIf(databaseUrl === undefined)("Separate chats in the project (with Postgres)", () => {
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

  const chatsPath = () => `/api/workspaces/${workspaceId}/projects/${projectId}/chats`;

  async function createChat(body: object): Promise<ProjectChat> {
    const res = await server.request("POST", chatsPath(), { body, cookie: owner });
    expect(res.status).toBe(201);
    return ProjectChat.parse(res.body);
  }

  async function postIn(chatId: string | null, body: string): Promise<ChatMessage> {
    const res = await server.request("POST", `/api/workspaces/${workspaceId}/projects/${projectId}/messages`, { body: { body, chatId }, cookie: owner });
    expect(res.status).toBe(201);
    return ChatMessage.parse(res.body);
  }

  async function bodiesOf(chatId: string | null): Promise<string[]> {
    const page = await listMessages(server, owner, workspaceId, projectId, chatId === null ? "?limit=100" : `?limit=100&chatId=${chatId}`);
    return page.messages.filter((message) => message.kind === "human").map((message) => message.body);
  }

  async function listChats(query = ""): Promise<ProjectChat[]> {
    const res = await server.request("GET", `${chatsPath()}${query}`, { cookie: owner });
    expect(res.status).toBe(200);
    return ProjectChatListResponse.parse(res.body).chats;
  }

  it("separates the history: messages of a separate chat do not appear in the main chat and vice versa", async () => {
    await postMessage(server, owner, workspaceId, projectId, "In the main chat");
    const chat = await createChat({});
    expect(chat).toMatchObject({ title: "New chat", forkedFrom: null, archived: false });

    const message = await postIn(chat.id, "@koordinator Rebuild the login\nwith details");
    expect(message.chatId).toBe(chat.id);
    // The coordinator run comes from this chat.
    expect(await server.sql`SELECT chat_id FROM jobs WHERE thread_root_message_id = ${message.id}`).toEqual([{ chat_id: chat.id }]);

    expect(await bodiesOf(null)).toEqual(["In the main chat"]);
    expect(await bodiesOf(chat.id)).toEqual(["@koordinator Rebuild the login\nwith details"]);
    // The first message gives the chat its title (without the leading mention).
    expect((await listChats()).map((entry) => entry.title)).toEqual(["Rebuild the login"]);

    // Replies in the thread carry the chat of the root.
    const reply = await postMessage(server, owner, workspaceId, projectId, "Thanks", message.id);
    expect(reply.chatId).toBe(chat.id);
  });

  it("forks from a message: inherits the history up to there, also across several forks", async () => {
    const first = await postMessage(server, owner, workspaceId, projectId, "One");
    await postMessage(server, owner, workspaceId, projectId, "Two");
    const fork = await createChat({ forkFrom: { chatId: null, messageId: first.id } });
    expect(fork.forkedFrom).toEqual({ chatId: null, messageId: first.id });
    expect(fork.title).toBe("Fork: One");
    expect(await bodiesOf(fork.id)).toEqual(["One"]);

    const own = await postIn(fork.id, "Three in the fork");
    await postMessage(server, owner, workspaceId, projectId, "Four in the main chat");
    expect(await bodiesOf(fork.id)).toEqual(["One", "Three in the fork"]);

    // Fork of a fork from an inherited message: only "One".
    const inherited = await createChat({ forkFrom: { chatId: fork.id, messageId: first.id } });
    expect(await bodiesOf(inherited.id)).toEqual(["One"]);
    // From the fork's own message: "One" and "Three in the fork".
    const second = await createChat({ forkFrom: { chatId: fork.id, messageId: own.id } });
    expect(await bodiesOf(second.id)).toEqual(["One", "Three in the fork"]);
    expect(await bodiesOf(null)).toEqual(["One", "Two", "Four in the main chat"]);

    // Pagination across the boundary of the inherited history.
    const newest = await listMessages(server, owner, workspaceId, projectId, `?limit=1&chatId=${second.id}`);
    expect(newest.messages.map((message) => message.body)).toEqual(["Three in the fork"]);
    const older = await listMessages(server, owner, workspaceId, projectId, `?limit=10&chatId=${second.id}&before=${String(newest.nextCursor)}`);
    expect(older.messages.filter((message) => message.kind === "human").map((message) => message.body)).toEqual(["One"]);
  });

  it("rejects forks from messages that are not in the chat", async () => {
    const chat = await createChat({});
    const elsewhere = await postIn(chat.id, "Only here");
    const res = await server.request("POST", chatsPath(), { body: { forkFrom: { chatId: null, messageId: elsewhere.id } }, cookie: owner });
    expect(res.status).toBe(409);
    const root = await postMessage(server, owner, workspaceId, projectId, "Root");
    const reply = await postMessage(server, owner, workspaceId, projectId, "Reply", root.id);
    const inThread = await server.request("POST", chatsPath(), { body: { forkFrom: { chatId: null, messageId: reply.id } }, cookie: owner });
    expect(inThread.status).toBe(409);
  });

  it("renames and archives; archived chats accept no messages", async () => {
    const chat = await createChat({ title: "Design" });
    const renamed = await server.request("PATCH", `${chatsPath()}/${chat.id}`, { body: { title: "Design variants" }, cookie: owner });
    expect(ProjectChat.parse(renamed.body).title).toBe("Design variants");
    // A custom title stays, even after the first message.
    await postIn(chat.id, "Hello");
    expect((await listChats()).map((entry) => entry.title)).toEqual(["Design variants"]);

    const archived = await server.request("PATCH", `${chatsPath()}/${chat.id}`, { body: { archived: true }, cookie: owner });
    expect(ProjectChat.parse(archived.body).archived).toBe(true);
    expect(await listChats()).toEqual([]);
    expect((await listChats("?archived=true")).map((entry) => entry.id)).toEqual([chat.id]);
    const blocked = await server.request("POST", `/api/workspaces/${workspaceId}/projects/${projectId}/messages`, { body: { body: "Still there?", chatId: chat.id }, cookie: owner });
    expect(blocked.status).toBe(409);
  });

  it("deletes a chat including messages; forks keep the remaining history; not with a waiting job", async () => {
    const first = await postMessage(server, owner, workspaceId, projectId, "One");
    const middle = await createChat({ forkFrom: { chatId: null, messageId: first.id } });
    const own = await server.request("POST", `/api/workspaces/${workspaceId}/projects/${projectId}/messages`, { body: { body: "@ada-admin Two in the middle", chatId: middle.id }, cookie: owner });
    const ownMessage = ChatMessage.parse(own.body);
    const leaf = await createChat({ forkFrom: { chatId: middle.id, messageId: ownMessage.id } });
    expect(await bodiesOf(leaf.id)).toEqual(["One", "@ada-admin Two in the middle"]);

    const deleted = await server.request("DELETE", `${chatsPath()}/${middle.id}`, { cookie: owner });
    expect(deleted.status).toBe(204);
    expect((await listChats()).map((entry) => entry.id)).toEqual([leaf.id]);
    expect(await server.sql`SELECT count(*)::int AS n FROM chat_messages WHERE body = '@ada-admin Two in the middle'`).toEqual([{ n: 0 }]);
    // The fork now points to the main chat up to "One".
    expect(await bodiesOf(leaf.id)).toEqual(["One"]);
    expect((await listChats())[0]?.forkedFrom).toEqual({ chatId: null, messageId: first.id });

    // Without a runner the coordinator run waits: deleting is then not possible.
    await postIn(leaf.id, "Do something");
    const blocked = await server.request("DELETE", `${chatsPath()}/${leaf.id}`, { cookie: owner });
    expect(blocked.status).toBe(409);
  });

  it("lets members delete only their own chats, owners also others'", async () => {
    const foreign = await createChat({ title: "From the owner" });
    const member = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
    const own = await server.request("POST", chatsPath(), { body: { title: "From Mia" }, cookie: member.cookie });
    expect(own.status).toBe(201);
    const ownChat = ProjectChat.parse(own.body);

    expect((await server.request("DELETE", `${chatsPath()}/${foreign.id}`, { cookie: member.cookie })).status).toBe(403);
    expect((await server.request("DELETE", `${chatsPath()}/${ownChat.id}`, { cookie: member.cookie })).status).toBe(204);
    const again = await server.request("POST", chatsPath(), { body: { title: "Another one from Mia" }, cookie: member.cookie });
    expect((await server.request("DELETE", `${chatsPath()}/${ProjectChat.parse(again.body).id}`, { cookie: owner })).status).toBe(204);
    expect((await listChats()).map((chat) => chat.id)).toEqual([foreign.id]);
  });

  it("reports per chat whether work is going on or a human is asked", async () => {
    const chat = await createChat({});
    await postIn(chat.id, "Do something");
    const activityPath = `/api/workspaces/${workspaceId}/chat-activity`;
    const first = ChatActivityResponse.parse((await server.request("GET", activityPath, { cookie: owner })).body);
    expect(first.activity).toEqual([{ projectId, chatId: chat.id, state: "working", reasons: [], working: true }]);

    await server.sql`UPDATE jobs SET status = 'waiting_for_input' WHERE chat_id = ${chat.id}`;
    const second = ChatActivityResponse.parse((await server.request("GET", activityPath, { cookie: owner })).body);
    expect(second.activity).toEqual([{ projectId, chatId: chat.id, state: "attention", reasons: ["question"], working: true }]);
  });

  it("counts a finished change set that waits for a human decision as attention", async () => {
    const chat = await createChat({});
    await postIn(chat.id, "Do something");
    const activityPath = `/api/workspaces/${workspaceId}/chat-activity`;
    const activity = async () => ChatActivityResponse.parse((await server.request("GET", activityPath, { cookie: owner })).body).activity;
    await server.sql`UPDATE jobs SET status = 'succeeded', finished_at = now() WHERE chat_id = ${chat.id}`;
    const [job] = await server.sql<{ id: string }[]>`SELECT id FROM jobs WHERE chat_id = ${chat.id}`;
    if (job === undefined) {
      throw new Error("No job.");
    }
    await server.sql`INSERT INTO change_sets (job_id, status) VALUES (${job.id}, 'open')`;

    // Auto-merge off: as long as hello-orca waits for checks or the plan, nobody is asked; then a human has to approve.
    expect(await activity()).toEqual([]);
    await server.sql`UPDATE change_sets SET approval_requested_at = now() WHERE job_id = ${job.id}`;
    expect(await activity()).toEqual([{ projectId, chatId: chat.id, state: "attention", reasons: ["approval"], working: false }]);
    const jobs = await server.request("GET", `/api/workspaces/${workspaceId}/projects/${projectId}/jobs`, { cookie: owner });
    expect(JobListResponse.parse(jobs.body).jobs[0]?.pendingDecision).toBe("approval");

    // Auto-merge on and nothing blocks it: hello-orca merges itself, nobody waits.
    await server.sql`UPDATE projects SET auto_merge = true WHERE id = ${projectId}`;
    expect(await activity()).toEqual([]);

    // Auto-merge blocked (e.g. red checks): a human decides again.
    await server.sql`UPDATE change_sets SET auto_merge_notice = 'a check failed' WHERE job_id = ${job.id}`;
    expect((await activity())[0]?.reasons).toEqual(["approval"]);

    // Conflict without a conflict job: a human decides; a closed job no longer counts.
    await server.sql`UPDATE change_sets SET status = 'conflict' WHERE job_id = ${job.id}`;
    expect((await activity())[0]?.reasons).toEqual(["conflict"]);
    await server.sql`UPDATE jobs SET closed_at = now() WHERE id = ${job.id}`;
    expect(await activity()).toEqual([]);
  });

  it("does not find chats of other projects", async () => {
    const other = await createProject(server, owner, workspaceId, "Other");
    const res = await server.request("POST", `/api/workspaces/${workspaceId}/projects/${other}/chats`, { body: {}, cookie: owner });
    const foreign = ProjectChat.parse(res.body);
    const listed = await server.request("GET", `/api/workspaces/${workspaceId}/projects/${projectId}/messages?chatId=${foreign.id}`, { cookie: owner });
    expect(listed.status).toBe(404);
  });
});
