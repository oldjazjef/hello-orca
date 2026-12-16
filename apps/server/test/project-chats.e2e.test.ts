import { ChatActivityResponse, ChatMessage, ProjectChat, ProjectChatListResponse } from "@orca/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { databaseUrl, registerMember, setupAdmin, startServer, type TestServer } from "./helpers.js";
import { createProject, listMessages, postMessage } from "./work-helpers.js";

process.env["ORCA_LOGIN_RATE_LIMIT"] = "1000";

describe.skipIf(databaseUrl === undefined)("Eigene Chats im Projekt (mit Postgres)", () => {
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

  it("trennt den Verlauf: Nachrichten eines eigenen Chats erscheinen nicht im Hauptchat und umgekehrt", async () => {
    await postMessage(server, owner, workspaceId, projectId, "Im Hauptchat");
    const chat = await createChat({});
    expect(chat).toMatchObject({ title: "Neuer Chat", forkedFrom: null, archived: false });

    const message = await postIn(chat.id, "@koordinator Baue das Login neu\nmit Details");
    expect(message.chatId).toBe(chat.id);
    // Der Koordinator-Lauf kommt aus diesem Chat.
    expect(await server.sql`SELECT chat_id FROM jobs WHERE thread_root_message_id = ${message.id}`).toEqual([{ chat_id: chat.id }]);

    expect(await bodiesOf(null)).toEqual(["Im Hauptchat"]);
    expect(await bodiesOf(chat.id)).toEqual(["@koordinator Baue das Login neu\nmit Details"]);
    // Die erste Nachricht gibt dem Chat seinen Titel (ohne Erwähnung am Anfang).
    expect((await listChats()).map((entry) => entry.title)).toEqual(["Baue das Login neu"]);

    // Antworten im Thread tragen den Chat der Wurzel.
    const reply = await postMessage(server, owner, workspaceId, projectId, "Danke", message.id);
    expect(reply.chatId).toBe(chat.id);
  });

  it("forkt ab einer Nachricht: übernimmt den Verlauf bis dort, auch über mehrere Forks", async () => {
    const first = await postMessage(server, owner, workspaceId, projectId, "Eins");
    await postMessage(server, owner, workspaceId, projectId, "Zwei");
    const fork = await createChat({ forkFrom: { chatId: null, messageId: first.id } });
    expect(fork.forkedFrom).toEqual({ chatId: null, messageId: first.id });
    expect(fork.title).toBe("Fork: Eins");
    expect(await bodiesOf(fork.id)).toEqual(["Eins"]);

    const own = await postIn(fork.id, "Drei im Fork");
    await postMessage(server, owner, workspaceId, projectId, "Vier im Hauptchat");
    expect(await bodiesOf(fork.id)).toEqual(["Eins", "Drei im Fork"]);

    // Fork eines Forks ab einer übernommenen Nachricht: nur «Eins».
    const inherited = await createChat({ forkFrom: { chatId: fork.id, messageId: first.id } });
    expect(await bodiesOf(inherited.id)).toEqual(["Eins"]);
    // Ab der eigenen Nachricht des Forks: «Eins» und «Drei im Fork».
    const second = await createChat({ forkFrom: { chatId: fork.id, messageId: own.id } });
    expect(await bodiesOf(second.id)).toEqual(["Eins", "Drei im Fork"]);
    expect(await bodiesOf(null)).toEqual(["Eins", "Zwei", "Vier im Hauptchat"]);

    // Paginierung über die Grenze des übernommenen Verlaufs hinweg.
    const newest = await listMessages(server, owner, workspaceId, projectId, `?limit=1&chatId=${second.id}`);
    expect(newest.messages.map((message) => message.body)).toEqual(["Drei im Fork"]);
    const older = await listMessages(server, owner, workspaceId, projectId, `?limit=10&chatId=${second.id}&before=${String(newest.nextCursor)}`);
    expect(older.messages.filter((message) => message.kind === "human").map((message) => message.body)).toEqual(["Eins"]);
  });

  it("lehnt Forks ab Nachrichten ab, die nicht im Chat stehen", async () => {
    const chat = await createChat({});
    const elsewhere = await postIn(chat.id, "Nur hier");
    const res = await server.request("POST", chatsPath(), { body: { forkFrom: { chatId: null, messageId: elsewhere.id } }, cookie: owner });
    expect(res.status).toBe(409);
    const root = await postMessage(server, owner, workspaceId, projectId, "Wurzel");
    const reply = await postMessage(server, owner, workspaceId, projectId, "Antwort", root.id);
    const inThread = await server.request("POST", chatsPath(), { body: { forkFrom: { chatId: null, messageId: reply.id } }, cookie: owner });
    expect(inThread.status).toBe(409);
  });

  it("benennt um und archiviert; archivierte Chats nehmen keine Nachrichten an", async () => {
    const chat = await createChat({ title: "Design" });
    const renamed = await server.request("PATCH", `${chatsPath()}/${chat.id}`, { body: { title: "Design-Varianten" }, cookie: owner });
    expect(ProjectChat.parse(renamed.body).title).toBe("Design-Varianten");
    // Ein eigener Titel bleibt, auch nach der ersten Nachricht.
    await postIn(chat.id, "Hallo");
    expect((await listChats()).map((entry) => entry.title)).toEqual(["Design-Varianten"]);

    const archived = await server.request("PATCH", `${chatsPath()}/${chat.id}`, { body: { archived: true }, cookie: owner });
    expect(ProjectChat.parse(archived.body).archived).toBe(true);
    expect(await listChats()).toEqual([]);
    expect((await listChats("?archived=true")).map((entry) => entry.id)).toEqual([chat.id]);
    const blocked = await server.request("POST", `/api/workspaces/${workspaceId}/projects/${projectId}/messages`, { body: { body: "Noch da?", chatId: chat.id }, cookie: owner });
    expect(blocked.status).toBe(409);
  });

  it("löscht einen Chat samt Nachrichten; Forks behalten den übrigen Verlauf; mit wartendem Job nicht", async () => {
    const first = await postMessage(server, owner, workspaceId, projectId, "Eins");
    const middle = await createChat({ forkFrom: { chatId: null, messageId: first.id } });
    const own = await server.request("POST", `/api/workspaces/${workspaceId}/projects/${projectId}/messages`, { body: { body: "@ada-admin Zwei im Mittleren", chatId: middle.id }, cookie: owner });
    const ownMessage = ChatMessage.parse(own.body);
    const leaf = await createChat({ forkFrom: { chatId: middle.id, messageId: ownMessage.id } });
    expect(await bodiesOf(leaf.id)).toEqual(["Eins", "@ada-admin Zwei im Mittleren"]);

    const deleted = await server.request("DELETE", `${chatsPath()}/${middle.id}`, { cookie: owner });
    expect(deleted.status).toBe(204);
    expect((await listChats()).map((entry) => entry.id)).toEqual([leaf.id]);
    expect(await server.sql`SELECT count(*)::int AS n FROM chat_messages WHERE body = '@ada-admin Zwei im Mittleren'`).toEqual([{ n: 0 }]);
    // Der Fork zeigt jetzt auf den Hauptchat bis «Eins».
    expect(await bodiesOf(leaf.id)).toEqual(["Eins"]);
    expect((await listChats())[0]?.forkedFrom).toEqual({ chatId: null, messageId: first.id });

    // Ohne Runner wartet der Koordinator-Lauf: Löschen geht dann nicht.
    await postIn(leaf.id, "Mach etwas");
    const blocked = await server.request("DELETE", `${chatsPath()}/${leaf.id}`, { cookie: owner });
    expect(blocked.status).toBe(409);
  });

  it("lässt Mitglieder nur eigene Chats löschen, Owner auch fremde", async () => {
    const foreign = await createChat({ title: "Vom Owner" });
    const member = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
    const own = await server.request("POST", chatsPath(), { body: { title: "Von Mia" }, cookie: member.cookie });
    expect(own.status).toBe(201);
    const ownChat = ProjectChat.parse(own.body);

    expect((await server.request("DELETE", `${chatsPath()}/${foreign.id}`, { cookie: member.cookie })).status).toBe(403);
    expect((await server.request("DELETE", `${chatsPath()}/${ownChat.id}`, { cookie: member.cookie })).status).toBe(204);
    const again = await server.request("POST", chatsPath(), { body: { title: "Noch einer von Mia" }, cookie: member.cookie });
    expect((await server.request("DELETE", `${chatsPath()}/${ProjectChat.parse(again.body).id}`, { cookie: owner })).status).toBe(204);
    expect((await listChats()).map((chat) => chat.id)).toEqual([foreign.id]);
  });

  it("meldet je Chat, ob dort gearbeitet wird oder ein Mensch gefragt ist", async () => {
    const chat = await createChat({});
    await postIn(chat.id, "Mach etwas");
    const activityPath = `/api/workspaces/${workspaceId}/chat-activity`;
    const first = ChatActivityResponse.parse((await server.request("GET", activityPath, { cookie: owner })).body);
    expect(first.activity).toEqual([{ projectId, chatId: chat.id, state: "working" }]);

    await server.sql`UPDATE jobs SET status = 'waiting_for_input' WHERE chat_id = ${chat.id}`;
    const second = ChatActivityResponse.parse((await server.request("GET", activityPath, { cookie: owner })).body);
    expect(second.activity).toEqual([{ projectId, chatId: chat.id, state: "attention" }]);
  });

  it("findet Chats anderer Projekte nicht", async () => {
    const other = await createProject(server, owner, workspaceId, "Anderes");
    const res = await server.request("POST", `/api/workspaces/${workspaceId}/projects/${other}/chats`, { body: {}, cookie: owner });
    const foreign = ProjectChat.parse(res.body);
    const listed = await server.request("GET", `/api/workspaces/${workspaceId}/projects/${projectId}/messages?chatId=${foreign.id}`, { cookie: owner });
    expect(listed.status).toBe(404);
  });
});
