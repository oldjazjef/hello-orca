import { type ProjectClientMessage, PROJECT_STREAM_PATH, Project, ProjectServerMessage, parseWireMessage } from "@orca/protocol";
import { WebSocket } from "ws";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { databaseUrl, registerMember, setupAdmin, startServer, type TestServer } from "./helpers.js";
import { agentBody, createProject, createTemplate, idOf, instantiate, postMessage, teamBody } from "./work-helpers.js";

process.env["ORCA_LOGIN_RATE_LIMIT"] = "1000";
// Kurze Gültigkeit der Stream-Prüfung, damit der Test die erneute Prüfung auslösen kann.
process.env["ORCA_STREAM_REVALIDATE_MS"] = "100";

/** Ein Browser-Stream im Test: sammelt die geparsten Server-Nachrichten. */
class StreamClient {
  readonly messages: ProjectServerMessage[] = [];
  closeCode: number | undefined;

  constructor(private readonly ws: WebSocket) {
    ws.on("close", (code) => {
      this.closeCode = code;
    });
    ws.on("message", (data) => {
      const text = Buffer.isBuffer(data) ? data.toString("utf8") : "";
      const parsed = parseWireMessage(ProjectServerMessage, text);
      if (parsed === undefined) {
        throw new Error(`Ungültige Server-Nachricht: ${text}`);
      }
      this.messages.push(parsed);
    });
  }

  send(message: ProjectClientMessage | Record<string, unknown>): void {
    this.ws.send(JSON.stringify(message));
  }

  /** Wartet auf die erste Nachricht des Typs (ab Beginn: auch bereits eingetroffene). */
  async waitFor<T extends ProjectServerMessage["type"]>(type: T, match: (message: Extract<ProjectServerMessage, { type: T }>) => boolean = () => true): Promise<Extract<ProjectServerMessage, { type: T }>> {
    const ofType = (): Extract<ProjectServerMessage, { type: T }>[] => this.messages.filter((message): message is Extract<ProjectServerMessage, { type: T }> => message.type === type);
    await expect.poll(() => ofType().some(match), { timeout: 3000, interval: 25 }).toBe(true);
    const found = ofType().find(match);
    if (found === undefined) {
      throw new Error("unerreichbar");
    }
    return found;
  }

  async waitForClose(): Promise<number> {
    await expect.poll(() => this.closeCode, { timeout: 3000, interval: 25 }).toBeDefined();
    return this.closeCode ?? 0;
  }

  close(): void {
    this.ws.close();
  }
}

class StreamRejected extends Error {
  constructor(readonly status: number) {
    super(`Upgrade abgelehnt mit ${String(status)}`);
  }
}

/** Öffnet den Stream; bei abgelehnter Anfrage kommt der HTTP-Status als `StreamRejected`. */
function openStream(baseUrl: string, headers: Record<string, string> = {}): Promise<StreamClient> {
  const ws = new WebSocket(`${baseUrl.replace(/^http/, "ws")}${PROJECT_STREAM_PATH}`, { headers });
  return new Promise((resolve, reject) => {
    ws.once("open", () => {
      resolve(new StreamClient(ws));
    });
    ws.once("unexpected-response", (_request, response) => {
      ws.terminate();
      reject(new StreamRejected(response.statusCode ?? 0));
    });
    ws.once("error", reject);
  });
}

describe.skipIf(databaseUrl === undefined)("Browser-Stream /api/projects/stream (mit Postgres)", () => {
  let server: TestServer;
  /** Zweite Server-Instanz auf derselben Datenbank: prüft die Zustellung über LISTEN/NOTIFY (FR-SRV-04b). */
  let replica: TestServer;
  let owner: string;
  let workspaceId: string;
  let projectId: string;
  const streams: StreamClient[] = [];

  beforeAll(async () => {
    server = await startServer();
    replica = await startServer();
  });

  afterAll(async () => {
    await server.close();
    await replica.close();
  });

  beforeEach(async () => {
    await server.truncate();
    ({ cookie: owner, workspaceId } = await setupAdmin(server));
    projectId = await createProject(server, owner, workspaceId);
  });

  afterEach(() => {
    for (const stream of streams.splice(0)) {
      stream.close();
    }
  });

  async function stream(headers: Record<string, string> = { cookie: owner }, target: TestServer = server): Promise<StreamClient> {
    const client = await openStream(target.baseUrl, headers);
    streams.push(client);
    return client;
  }

  describe("Zugriff nach Abmeldung und Entfernen", () => {
    async function subscribed(cookie: string, target: TestServer = server): Promise<StreamClient> {
      const client = await stream({ cookie }, target);
      client.send({ type: "subscribe", projectIds: [projectId] });
      await client.waitFor("subscribed", (message) => message.projectIds.includes(projectId));
      return client;
    }

    it("schliesst den Stream nach POST /auth/logout (auch auf einer anderen Replika), andere Sessions bleiben offen", async () => {
      const second = await server.request("POST", "/api/auth/login", { body: { email: "admin@example.com", password: "ein-langes-passwort" } });
      const secondCookie = second.cookie ?? "";
      const first = await subscribed(owner);
      const onReplica = await subscribed(owner, replica);
      const other = await subscribed(secondCookie);
      expect((await server.request("POST", "/api/auth/logout", { cookie: owner })).status).toBe(200);
      expect(await first.waitForClose()).toBe(4401);
      expect(await onReplica.waitForClose()).toBe(4401);
      await postMessage(server, secondCookie, workspaceId, projectId, "noch da");
      await other.waitFor("messageCreated", (message) => message.message.body === "noch da");
      expect(other.closeCode).toBeUndefined();
    });

    it("schliesst alle Streams des Benutzers nach POST /auth/logout-all", async () => {
      const second = await server.request("POST", "/api/auth/login", { body: { email: "admin@example.com", password: "ein-langes-passwort" } });
      const a = await subscribed(owner);
      const b = await subscribed(second.cookie ?? "");
      expect((await server.request("POST", "/api/auth/logout-all", { cookie: owner })).status).toBe(200);
      expect(await a.waitForClose()).toBe(4401);
      expect(await b.waitForClose()).toBe(4401);
    });

    it("beendet die Abos eines aus dem Workspace entfernten Mitglieds, liefert ihm nichts mehr und lässt andere Abos bestehen", async () => {
      const member = await registerMember(server, owner, workspaceId, "member", "raus@example.com");
      const client = await subscribed(member.cookie);
      const onReplica = await subscribed(member.cookie, replica);
      const ownerStream = await subscribed(owner);
      expect((await server.request("DELETE", `/api/workspaces/${workspaceId}/members/${member.userId}`, { cookie: owner })).status).toBe(200);
      await client.waitFor("subscribed", (message) => message.projectIds.length === 0);
      await onReplica.waitFor("subscribed", (message) => message.projectIds.length === 0);
      const posted = await postMessage(server, owner, workspaceId, projectId, "geheim nach dem Entfernen");
      await ownerStream.waitFor("messageCreated", (message) => message.message.id === posted.id);
      await new Promise((resolve) => setTimeout(resolve, 150));
      for (const received of [client, onReplica]) {
        expect(received.messages.some((message) => message.type === "messageCreated")).toBe(false);
      }
    });

    it("prüft Session und Mitgliedschaft vor der Zustellung erneut, auch ohne Ereignis (Ablauf der Session, direkte Entfernung)", async () => {
      const expiring = await registerMember(server, owner, workspaceId, "member", "ablauf@example.com");
      const dropped = await registerMember(server, owner, workspaceId, "member", "entfernt@example.com");
      const expiringStream = await subscribed(expiring.cookie);
      const droppedStream = await subscribed(dropped.cookie);
      await server.sql`UPDATE sessions SET expires_at = now() - interval '1 minute' WHERE user_id = ${expiring.userId}`;
      // Direkt in der Datenbank: es gibt kein Ereignis, nur die Neuprüfung vor der Zustellung kann es bemerken.
      await server.sql`DELETE FROM workspace_members WHERE user_id = ${dropped.userId}`;
      await new Promise((resolve) => setTimeout(resolve, 200));
      const posted = await postMessage(server, owner, workspaceId, projectId, "nach dem Ablauf");
      expect(await expiringStream.waitForClose()).toBe(4401);
      await droppedStream.waitFor("subscribed", (message) => message.projectIds.length === 0);
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(droppedStream.messages.some((message) => message.type === "messageCreated" && message.message.id === posted.id)).toBe(false);
    });
  });

  it("lehnt den Upgrade ohne Session-Cookie mit 401 ab", async () => {
    await expect(openStream(server.baseUrl)).rejects.toMatchObject({ status: 401 });
    await expect(openStream(server.baseUrl, { cookie: "orca_session=unbekannt" })).rejects.toMatchObject({ status: 401 });
  });

  it("lehnt einen fremden Origin mit 403 ab und lässt den eigenen Origin zu", async () => {
    await expect(openStream(server.baseUrl, { cookie: owner, origin: "https://evil.example" })).rejects.toMatchObject({ status: 403 });
    const own = new URL(server.baseUrl).origin;
    await expect(stream({ cookie: owner, origin: own })).resolves.toBeDefined();
  });

  it("abonniert nur Projekte, in deren Workspace der Benutzer Mitglied ist; sonst eine Fehlermeldung", async () => {
    const other = await server.request("POST", "/api/workspaces", { body: { name: "Anderer" }, cookie: owner });
    const otherWorkspace = idOf(other.body);
    const stranger = await registerMember(server, owner, otherWorkspace, "member", "fremd@example.com");

    const client = await stream({ cookie: stranger.cookie });
    client.send({ type: "subscribe", projectIds: [projectId] });
    const error = await client.waitFor("error");
    expect(error).toMatchObject({ code: "forbidden", projectIds: [projectId] });
    const subscribed = await client.waitFor("subscribed");
    expect(subscribed.projectIds).toEqual([]);

    client.send({ type: "gibts-nicht" });
    expect((await client.waitFor("error", (message) => message.code === "invalid_message")).code).toBe("invalid_message");
  });

  it("sendet Nachrichten, Jobs und Runner an abonnierte Sockets; nach dem Abmelden nichts mehr", async () => {
    const template = await createTemplate(server, owner, workspaceId, teamBody({ agents: [agentBody("code-reviewer")] }));
    await instantiate(server, owner, workspaceId, projectId, template.id);
    const client = await stream();
    client.send({ type: "subscribe", projectIds: [projectId] });
    await client.waitFor("subscribed", (message) => message.projectIds.includes(projectId));

    const posted = await postMessage(server, owner, workspaceId, projectId, "@code-reviewer hallo Stream");
    const received = await client.waitFor("messageCreated", (message) => message.message.id === posted.id);
    expect(received).toMatchObject({ projectId, message: { body: "@code-reviewer hallo Stream", authorName: "Ada Admin" } });
    const job = await client.waitFor("jobUpdated", (message) => message.job.id === posted.jobId);
    expect(job.job).toMatchObject({ number: 1, status: "queued" });

    client.send({ type: "unsubscribe", projectIds: [projectId] });
    await client.waitFor("subscribed", (message) => !message.projectIds.includes(projectId));
    const count = client.messages.length;
    await postMessage(server, owner, workspaceId, projectId, "keiner hört zu");
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(client.messages.slice(count).filter((message) => message.type === "messageCreated")).toHaveLength(0);
  });

  it("liefert Ereignisse einer anderen Server-Instanz über LISTEN/NOTIFY aus", async () => {
    // Der Browser hängt an Instanz B, geschrieben wird über Instanz A.
    const client = await stream({ cookie: owner }, replica);
    client.send({ type: "subscribe", projectIds: [projectId] });
    await client.waitFor("subscribed", (message) => message.projectIds.includes(projectId));

    const posted = await postMessage(server, owner, workspaceId, projectId, "über zwei Instanzen");
    const received = await client.waitFor("messageCreated", (message) => message.message.id === posted.id);
    expect(received.message.body).toBe("über zwei Instanzen");
  });

  it("meldet ein gelöschtes Projekt (auch über eine andere Instanz) und beendet das Abo", async () => {
    const client = await stream({ cookie: owner }, replica);
    client.send({ type: "subscribe", projectIds: [projectId] });
    await client.waitFor("subscribed", (message) => message.projectIds.includes(projectId));
    const [row] = await server.sql`SELECT name FROM projects WHERE id = ${projectId}`;
    const res = await server.request("DELETE", `/api/workspaces/${workspaceId}/projects/${projectId}`, { body: { confirmName: String(row?.["name"]) }, cookie: owner });
    expect(res.status).toBe(200);
    expect(await client.waitFor("projectDeleted")).toEqual({ type: "projectDeleted", projectId });
  });

  it("meldet unbekannte Projekte als verboten und nimmt neu angelegte Projekte an", async () => {
    const client = await stream();
    const unknown = "00000000-0000-4000-8000-000000000000";
    client.send({ type: "subscribe", projectIds: [unknown] });
    expect(await client.waitFor("error")).toMatchObject({ code: "forbidden" });
    const created = await server.request("POST", `/api/workspaces/${workspaceId}/projects`, { body: { name: "Neu" }, cookie: owner });
    client.send({ type: "subscribe", projectIds: [Project.parse(created.body).id] });
    expect((await client.waitFor("subscribed", (message) => message.projectIds.length === 1)).projectIds).toHaveLength(1);
  });
});
