import { randomUUID } from "node:crypto";
import { type AgentOutcome, AskHumanInput, type AgentRequestMessage, type AgentResponseMessage, type AgentToolCall, type ChatMessage, Job, BoardResponse, JobListResponse, ThreadImageListResponse } from "@orca/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { connectHost, enrollHost, helloFor, type EnrolledHost, TestHostSocket } from "./host-client.js";
import { databaseUrl, setupAdmin, startServer, type TestServer } from "./helpers.js";
import { agentBody, createProject, createTemplate, instantiate, listMessages, postMessage, startRunningRunner, teamBody } from "./work-helpers.js";

process.env["ORCA_LOGIN_RATE_LIMIT"] = "1000";

const OWNER_NAME = "Ada Admin";

describe.skipIf(databaseUrl === undefined)("Werkzeuge des Runner-MCP (mit Postgres)", () => {
  let server: TestServer;
  let owner: string;
  let workspaceId: string;
  let projectId: string;
  let host: EnrolledHost;
  let runnerId: string;
  let socket: TestHostSocket;
  const sockets: TestHostSocket[] = [];

  beforeAll(async () => {
    server = await startServer();
  });

  afterAll(async () => {
    await server.close();
  });

  beforeEach(async () => {
    for (const open of sockets.splice(0)) {
      open.close();
    }
    await server.truncate();
    ({ cookie: owner, workspaceId } = await setupAdmin(server));
    projectId = await createProject(server, owner, workspaceId);
    const template = await createTemplate(server, owner, workspaceId, teamBody({ agents: [agentBody("code-reviewer")] }));
    await instantiate(server, owner, workspaceId, projectId, template.id);
    host = await enrollHost(server, owner, workspaceId, "Laptop");
    socket = await connectHost(server, host);
    sockets.push(socket);
    runnerId = await startRunningRunner(server, owner, workspaceId, projectId, host.hostId, socket);
  });

  const jobsPath = () => `/api/workspaces/${workspaceId}/projects/${projectId}/jobs`;

  /** Eine neue Verbindung des Hosts mit den laufenden Runnern (wie nach einem Reconnect). */
  async function openSocket(): Promise<TestHostSocket> {
    const connection = await TestHostSocket.connect(server.baseUrl);
    sockets.push(connection);
    connection.send(helloFor(host, { runners: [{ runnerId, state: "running" }] }));
    await connection.waitFor("welcome");
    return connection;
  }

  /** Legt einen Job an, wartet auf die Zuweisung und meldet ihn wie der Host als laufend. */
  async function startJob(instruction = "@code-reviewer prüfe das Modul"): Promise<{ jobId: string; threadId: string }> {
    const message = await postMessage(server, owner, workspaceId, projectId, instruction);
    const assigned = await socket.waitFor("assignJob");
    const jobId = String(message.jobId);
    expect(assigned.jobId).toBe(jobId);
    socket.send({ type: "jobStatus", jobId, status: "running" });
    await expect.poll(async () => (await jobOf(jobId)).status, { timeout: 2000 }).toBe("running");
    return { jobId, threadId: message.id };
  }

  async function jobOf(jobId: string): Promise<Job> {
    const res = await server.request("GET", `${jobsPath()}/${jobId}`, { cookie: owner });
    expect(res.status).toBe(200);
    return Job.parse(res.body);
  }

  /** Schickt einen Werkzeugaufruf des Jobs über den Host-Socket und liefert die Anfrage-ID. */
  function callTool(jobId: string, call: AgentToolCall, target: TestHostSocket = socket, requestId: string = randomUUID()): string {
    const message: AgentRequestMessage = { type: "agentRequest", jobId, requestId, call };
    target.send(message);
    return requestId;
  }

  function responseOf(requestId: string, target: TestHostSocket = socket): AgentResponseMessage | undefined {
    return target.messages.filter((message): message is AgentResponseMessage => message.type === "agentResponse").find((message) => message.requestId === requestId);
  }

  /** Wartet auf die Antwort zu einer Anfrage und liefert das Ergebnis. */
  async function awaitOutcome(requestId: string, target: TestHostSocket = socket): Promise<AgentOutcome> {
    await expect.poll(() => responseOf(requestId, target) !== undefined, { timeout: 3000 }).toBe(true);
    const found = responseOf(requestId, target);
    if (found === undefined) {
      throw new Error("unerreichbar");
    }
    return found.outcome;
  }

  /** Prüft, dass (noch) keine Antwort kommt; eine offene Frage bleibt so. */
  async function expectNoResponse(requestId: string, target: TestHostSocket = socket): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(responseOf(requestId, target)).toBeUndefined();
  }

  async function threadOf(threadId: string): Promise<ChatMessage[]> {
    return (await listMessages(server, owner, workspaceId, projectId, `?threadId=${threadId}`)).messages;
  }

  describe("post_message (FR-MCP-02)", () => {
    it("schreibt eine Agent-Nachricht in den Thread des Jobs und antwortet mit deren ID", async () => {
      const { jobId, threadId } = await startJob();
      const requestId = callTool(jobId, { tool: "post_message", input: { text: "Ich habe die Datei gelesen." } });
      const outcome = await awaitOutcome(requestId);
      expect(outcome.ok).toBe(true);
      const messageId = outcome.ok && outcome.result.tool === "post_message" ? outcome.result.messageId : "";

      const note = (await threadOf(threadId)).find((message) => message.id === messageId);
      expect(note).toMatchObject({ kind: "agent", body: "Ich habe die Datei gelesen.", jobId, authorName: "Agent code-reviewer", question: null });
      const main = await listMessages(server, owner, workspaceId, projectId);
      expect(main.messages.some((message) => message.body.includes("Ich habe die Datei"))).toBe(false);
    });

    it("erzeugt bei einer wiederholten Anfrage keine zweite Nachricht und liefert dieselbe Antwort", async () => {
      const { jobId, threadId } = await startJob();
      const call: AgentToolCall = { tool: "post_message", input: { text: "einmal" } };
      const requestId = callTool(jobId, call);
      const first = await awaitOutcome(requestId);

      // Der Host hat die Antwort verloren und sendet die Anfrage erneut.
      callTool(jobId, call, socket, requestId);
      await expect.poll(() => socket.messages.filter((message) => message.type === "agentResponse" && message.requestId === requestId).length, { timeout: 2000 }).toBe(2);
      expect(await awaitOutcome(requestId)).toEqual(first);
      expect((await threadOf(threadId)).filter((message) => message.body === "einmal")).toHaveLength(1);
    });

    it("weist Anfragen zu Jobs ab, die nicht auf diesem Host laufen", async () => {
      const requestId = callTool(randomUUID(), { tool: "post_message", input: { text: "x" } });
      expect(await awaitOutcome(requestId)).toEqual({ ok: false, error: "Der Job ist auf diesem Host nicht aktiv." });
    });

    it("weist Anfragen nach dem Ende des Jobs ab", async () => {
      const { jobId, threadId } = await startJob();
      socket.send({ type: "jobResult", jobId, status: "succeeded", repositories: [], summary: "Fertig." });
      await expect.poll(async () => (await jobOf(jobId)).status, { timeout: 2000 }).toBe("succeeded");
      const requestId = callTool(jobId, { tool: "post_message", input: { text: "zu spät" } });
      expect(await awaitOutcome(requestId)).toEqual({ ok: false, error: "Der Job läuft nicht mehr (Status: erfolgreich)." });
      expect((await threadOf(threadId)).some((message) => message.body === "zu spät")).toBe(false);
    });
  });

  describe("post_image", () => {
    const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("Bilddaten")]);
    const imageCall = (data: Buffer = PNG, caption?: string): AgentToolCall => ({
      tool: "post_image",
      input: { data: data.toString("base64"), mimeType: "image/png", fileName: "Übersicht (1).png", ...(caption === undefined ? {} : { caption }) },
    });
    const attachmentUrl = (project: string, attachmentId: string) => `${server.baseUrl}/api/workspaces/${workspaceId}/projects/${project}/attachments/${attachmentId}`;

    it("speichert Nachricht und Anhang; der Endpunkt liefert die Bytes mit den Schutz-Headern", async () => {
      const { jobId, threadId } = await startJob();
      const outcome = await awaitOutcome(callTool(jobId, imageCall(PNG, "Startseite")));
      expect(outcome.ok && outcome.result.tool === "post_image").toBe(true);
      const { messageId, attachmentId } = outcome.ok && outcome.result.tool === "post_image" ? outcome.result : { messageId: "", attachmentId: "" };

      const message = (await threadOf(threadId)).find((entry) => entry.id === messageId);
      expect(message).toMatchObject({ kind: "agent", body: "Startseite", jobId });
      expect(message?.attachments).toEqual([{ id: attachmentId, mimeType: "image/png", fileName: "Übersicht (1).png", sizeBytes: PNG.byteLength }]);

      const res = await fetch(attachmentUrl(projectId, attachmentId), { headers: { cookie: owner } });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("image/png");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
      expect(res.headers.get("content-disposition")).toBe("inline; filename*=UTF-8''%C3%9Cbersicht%20%281%29.png");
      expect(Buffer.from(await res.arrayBuffer()).equals(PNG)).toBe(true);

      // Die Bytes stehen nie im gespeicherten Ergebnis der Anfrage.
      const stored = await server.sql`SELECT outcome::text AS outcome FROM agent_requests WHERE tool = 'post_image'`;
      expect(String(stored[0]?.["outcome"])).not.toContain(PNG.toString("base64"));
    });

    it("erlaubt ein Bild ohne Bildunterschrift (leerer Text) und dedupliziert Wiederholungen", async () => {
      const { jobId, threadId } = await startJob();
      const requestId = callTool(jobId, imageCall());
      const first = await awaitOutcome(requestId);
      callTool(jobId, imageCall(), socket, requestId);
      await expect.poll(() => socket.messages.filter((message) => message.type === "agentResponse" && message.requestId === requestId).length, { timeout: 2000 }).toBe(2);
      expect(await awaitOutcome(requestId)).toEqual(first);
      const withImages = (await threadOf(threadId)).filter((message) => message.attachments.length > 0);
      expect(withImages).toHaveLength(1);
      expect(withImages[0]?.body).toBe("");
    });

    it("legt das Bild auch aufs Board (Ablage unter board/…, mit Bildunterschrift), auch bei Wiederholung nur einmal", async () => {
      const { jobId } = await startJob();
      const requestId = callTool(jobId, imageCall(PNG, "Entwurf Startseite"));
      await awaitOutcome(requestId);
      callTool(jobId, imageCall(PNG, "Entwurf Startseite"), socket, requestId);
      await expect.poll(() => socket.messages.filter((message) => message.type === "agentResponse" && message.requestId === requestId).length, { timeout: 2000 }).toBe(2);
      const res = await fetch(`${server.baseUrl}/api/workspaces/${workspaceId}/projects/${projectId}/board`, { headers: { cookie: owner } });
      const board = BoardResponse.parse(await res.json());
      const images = board.elements.filter((element) => element.data.kind === "image");
      expect(images).toHaveLength(1);
      expect(images[0]?.data).toMatchObject({ kind: "image", w: 480 });
      expect(images[0]?.data.kind === "image" ? images[0].data.path : null).toMatch(/^board\/\d{4}-\d{2}-\d{2}\/[0-9a-f]{8}-Ubersicht-1-\.png$/);
      expect(images[0]?.createdBy).toMatchObject({ kind: "agent", jobId });
      expect(board.elements.find((element) => element.data.kind === "text")?.data).toMatchObject({ kind: "text", text: "Entwurf Startseite" });
    });

    it("lehnt Daten ab, die nicht zum angegebenen Bildtyp passen", async () => {
      const { jobId, threadId } = await startJob();
      const outcome = await awaitOutcome(callTool(jobId, imageCall(Buffer.from("AWS_SECRET=abc"))));
      expect(outcome).toEqual({ ok: false, error: "Die Datei ist kein gültiges Bild (PNG, JPEG, GIF oder WebP)." });
      expect((await threadOf(threadId)).some((message) => message.attachments.length > 0)).toBe(false);
    });

    it("listet Bilder aus Job-Threads für die Vorschau im Hauptkanal (thread-images)", async () => {
      const { jobId, threadId } = await startJob();
      const outcome = await awaitOutcome(callTool(jobId, imageCall(PNG, "Vorschau")));
      const { messageId, attachmentId } = outcome.ok && outcome.result.tool === "post_image" ? outcome.result : { messageId: "", attachmentId: "" };
      const url = (project: string) => `${server.baseUrl}/api/workspaces/${workspaceId}/projects/${project}/thread-images`;
      const res = await fetch(url(projectId), { headers: { cookie: owner } });
      expect(res.status).toBe(200);
      const body = ThreadImageListResponse.parse(await res.json());
      expect(body.images).toContainEqual({ threadId, messageId, attachment: { id: attachmentId, mimeType: "image/png", fileName: "Übersicht (1).png", sizeBytes: PNG.byteLength } });
      const other = await createProject(server, owner, workspaceId, "ohne-bilder");
      expect(ThreadImageListResponse.parse(await (await fetch(url(other), { headers: { cookie: owner } })).json()).images).toEqual([]);
      expect((await fetch(url(projectId))).status).toBe(401);
    });

    it("liefert einen Anhang eines fremden Projekts nicht aus (404)", async () => {
      const { jobId } = await startJob();
      const outcome = await awaitOutcome(callTool(jobId, imageCall()));
      const attachmentId = outcome.ok && outcome.result.tool === "post_image" ? outcome.result.attachmentId : "";
      const other = await createProject(server, owner, workspaceId, "anderes-projekt");
      expect((await fetch(attachmentUrl(other, attachmentId), { headers: { cookie: owner } })).status).toBe(404);
      expect((await fetch(attachmentUrl(projectId, randomUUID()), { headers: { cookie: owner } })).status).toBe(404);
      expect((await fetch(attachmentUrl(projectId, attachmentId))).status).toBe(401);
    });
  });

  describe("ask_human (FR-MCP-03)", () => {
    it("setzt den Job auf „Wartet auf Antwort“, zeigt die Frage im Thread und beantwortet sie mit der ersten Antwort im Thread", async () => {
      const { jobId, threadId } = await startJob();
      const requestId = callTool(jobId, { tool: "ask_human", input: { question: "Welche Datei soll ich ändern?" } });
      await expectNoResponse(requestId);

      expect((await jobOf(jobId)).status).toBe("waiting_for_input");
      const question = (await threadOf(threadId)).find((message) => message.body === "Welche Datei soll ich ändern?");
      expect(question).toMatchObject({ kind: "agent", question: { status: "pending", answerMessageId: null } });

      // Eine zweite Frage, solange die erste offen ist, wird abgelehnt.
      const second = callTool(jobId, { tool: "ask_human", input: { question: "Noch eine?" } });
      expect(await awaitOutcome(second)).toEqual({ ok: false, error: "Es wartet bereits eine Frage auf Antwort. Bitte warte, bis sie beantwortet ist." });

      await postMessage(server, owner, workspaceId, projectId, "Bitte src/a.ts ändern.", threadId);
      const answered = await awaitOutcome(requestId);
      expect(answered).toMatchObject({ ok: true, result: { tool: "ask_human", answer: "Bitte src/a.ts ändern.", author: OWNER_NAME } });
      expect(answered.ok && answered.result.tool === "ask_human" ? answered.result.messageId : "").toMatch(/^[0-9a-f-]{36}$/);
      expect((await jobOf(jobId)).status).toBe("running");
      const after = (await threadOf(threadId)).find((message) => message.id === question?.id);
      expect(after?.question?.status).toBe("answered");
      expect(after?.question?.answerMessageId).not.toBeNull();
    });

    it("zeigt eine Frage mit Optionen im Thread und im Hauptchat; eine Wahl im Hauptchat gilt an beiden Stellen", async () => {
      const { jobId, threadId } = await startJob();
      const requestId = callTool(jobId, {
        tool: "ask_human",
        input: {
          question: "Welche Datenbank?",
          options: [
            { label: "Postgres", description: "Bleibt wie bisher." },
            { label: "SQLite", description: "Einfacher, aber nur lokal." },
          ],
          recommended: 0,
        },
      });
      await expectNoResponse(requestId);

      const inThread = (await threadOf(threadId)).find((message) => message.body === "Welche Datenbank?");
      const inMain = (await listMessages(server, owner, workspaceId, projectId)).messages.find((message) => message.body === "Welche Datenbank?");
      expect(inThread?.question).toMatchObject({ status: "pending", recommended: 0, mirror: false, threadId, options: [{ label: "Postgres" }, { label: "SQLite" }] });
      expect(inMain).toMatchObject({ threadId: null, jobId, question: { status: "pending", mirror: true, threadId } });
      expect(inMain?.question?.id).toBe(inThread?.question?.id);
      // Die Frage ist nicht die «neueste Antwort» des Jobs: Sie steht als eigene Karte im Hauptchat.
      expect((await jobOf(jobId)).latestReply).toBeNull();

      const questionId = inMain?.question?.id ?? "";
      const answerPath = `/api/workspaces/${workspaceId}/projects/${projectId}/questions/${questionId}/answer`;
      expect((await server.request("POST", answerPath, { cookie: owner, body: { choice: 3 } })).status).toBe(400);
      expect((await server.request("POST", answerPath, { cookie: owner, body: {} })).status).toBe(400);
      const answered = await server.request("POST", answerPath, { cookie: owner, body: { choice: 1, text: "Nur für den Prototyp." } });
      expect(answered.status).toBe(201);
      expect(answered.body).toMatchObject({ threadId, kind: "human", body: "Gewählt: **SQLite**\n\nNur für den Prototyp." });

      expect(await awaitOutcome(requestId)).toMatchObject({
        ok: true,
        result: { tool: "ask_human", choice: 1, author: OWNER_NAME, answer: "Gewählt: Option 2 «SQLite» (Einfacher, aber nur lokal.)\nDazu geschrieben: Nur für den Prototyp." },
      });
      expect((await jobOf(jobId)).status).toBe("running");
      const mainAfter = (await listMessages(server, owner, workspaceId, projectId)).messages.find((message) => message.id === inMain?.id);
      const threadAfter = (await threadOf(threadId)).find((message) => message.id === inThread?.id);
      for (const state of [mainAfter?.question, threadAfter?.question]) {
        expect(state).toMatchObject({ status: "answered", choice: 1, answerText: "Nur für den Prototyp.", answeredBy: OWNER_NAME });
      }

      // Ein zweites Mal (z. B. gleichzeitig im Thread) geht nicht.
      const again = await server.request("POST", answerPath, { cookie: owner, body: { choice: 0 } });
      expect(again.status).toBe(409);
    });

    it("lehnt eine Empfehlung ohne passende Option ab", () => {
      expect(AskHumanInput.safeParse({ question: "?", options: [{ label: "A" }, { label: "B" }], recommended: 2 }).success).toBe(false);
      expect(AskHumanInput.safeParse({ question: "?", recommended: 0 }).success).toBe(false);
      expect(AskHumanInput.safeParse({ question: "?", options: [{ label: "A" }] }).success).toBe(false);
      expect(AskHumanInput.parse({ question: "?", options: [{ label: "A" }, { label: "B" }], recommended: 1 }).options).toEqual([
        { label: "A", description: "" },
        { label: "B", description: "" },
      ]);
    });

    it("liefert die Antwort an den neu verbundenen Host, wenn er während der Frage getrennt war", async () => {
      const { jobId, threadId } = await startJob();
      const call: AgentToolCall = { tool: "ask_human", input: { question: "Ja oder nein?" } };
      const requestId = callTool(jobId, call);
      await expectNoResponse(requestId);

      // Der Host verliert die Verbindung; die Antwort kommt in der Zwischenzeit.
      socket.close();
      await postMessage(server, owner, workspaceId, projectId, "Ja", threadId);

      // Nach dem Reconnect sendet der Host die offene Anfrage erneut und bekommt das gespeicherte Ergebnis.
      const reconnected = await openSocket();
      callTool(jobId, call, reconnected, requestId);
      const reconnectedOutcome = await awaitOutcome(requestId, reconnected);
      expect(reconnectedOutcome).toMatchObject({ ok: true, result: { tool: "ask_human", answer: "Ja", author: OWNER_NAME } });
      expect((await jobOf(jobId)).status).toBe("running");
    });

    it("erzeugt bei einer wiederholten Frage mit derselben Anfrage-ID keine zweite Frage", async () => {
      const { jobId, threadId } = await startJob();
      const call: AgentToolCall = { tool: "ask_human", input: { question: "Einmalige Frage?" } };
      const requestId = callTool(jobId, call);
      await expectNoResponse(requestId);
      callTool(jobId, call, socket, requestId);
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect((await threadOf(threadId)).filter((message) => message.body === "Einmalige Frage?")).toHaveLength(1);
    });

    it("schliesst eine offene Frage beim Abbruch des Jobs und meldet dem Host einen Fehler", async () => {
      const { jobId, threadId } = await startJob();
      const requestId = callTool(jobId, { tool: "ask_human", input: { question: "Bist du noch da?" } });
      await expectNoResponse(requestId);

      const cancelled = await server.request("POST", `${jobsPath()}/${jobId}/cancel`, { cookie: owner });
      expect(cancelled.status).toBe(200);
      expect(await awaitOutcome(requestId)).toEqual({ ok: false, error: "Der Job wurde abgebrochen." });
      const question = (await threadOf(threadId)).find((message) => message.body === "Bist du noch da?");
      expect(question?.question).toMatchObject({ status: "closed", answerMessageId: null });
    });

    it("schliesst eine offene Frage, wenn der Job endet, bevor jemand antwortet", async () => {
      const { jobId } = await startJob();
      const requestId = callTool(jobId, { tool: "ask_human", input: { question: "Wartest du?" } });
      await expectNoResponse(requestId);
      socket.send({ type: "jobResult", jobId, status: "failed", error: "Claude beendete sich mit Code 1.", repositories: [] });
      expect(await awaitOutcome(requestId)).toEqual({ ok: false, error: "Der Job ist beendet." });
    });
  });

  describe("read_messages (FR-MCP-05)", () => {
    it("liest nur das eigene Projekt: Hauptkanal und Thread getrennt, nie fremde Projekte", async () => {
      const other = await createProject(server, owner, workspaceId, "Anderes Spiel");
      await postMessage(server, owner, workspaceId, other, "Geheim im anderen Projekt");
      // Erwähnt nur einen Menschen, damit kein Koordinator-Job entsteht, der den Runner zuerst belegt.
      await postMessage(server, owner, workspaceId, projectId, "Hauptkanal-Nachricht an @ada-admin");
      const { jobId, threadId } = await startJob();
      await postMessage(server, owner, workspaceId, projectId, "Antwort im Thread", threadId);

      const mainRequest = callTool(jobId, { tool: "read_messages", input: { scope: "main", limit: 100, mentionsMe: false } });
      const main = await awaitOutcome(mainRequest);
      const mainBodies = main.ok && main.result.tool === "read_messages" ? main.result.messages.map((message) => message.body) : [];
      expect(mainBodies).toContain("Hauptkanal-Nachricht an @ada-admin");
      expect(mainBodies.some((body) => body.includes("Geheim"))).toBe(false);
      expect(mainBodies).not.toContain("Antwort im Thread");

      const threadRequest = callTool(jobId, { tool: "read_messages", input: { scope: "thread", limit: 100, mentionsMe: false } });
      const thread = await awaitOutcome(threadRequest);
      const threadBodies = thread.ok && thread.result.tool === "read_messages" ? thread.result.messages.map((message) => message.body) : [];
      expect(threadBodies).toContain("@code-reviewer prüfe das Modul");
      expect(threadBodies).toContain("Antwort im Thread");
      expect(threadBodies).not.toContain("Hauptkanal-Nachricht an @ada-admin");
    });

    it("filtert auf Erwähnungen des Agents mit mentionsMe", async () => {
      const { jobId, threadId } = await startJob();
      await postMessage(server, owner, workspaceId, projectId, "@code-reviewer bitte den Stand nennen", threadId);
      await postMessage(server, owner, workspaceId, projectId, "Eine Notiz ohne Erwähnung", threadId);

      const requestId = callTool(jobId, { tool: "read_messages", input: { scope: "thread", limit: 20, mentionsMe: true } });
      const outcome = await awaitOutcome(requestId);
      const bodies = outcome.ok && outcome.result.tool === "read_messages" ? outcome.result.messages.map((message) => message.body) : [];
      // Die auslösende Nachricht des Jobs erwähnt den Agent ebenfalls; die Notiz ohne Erwähnung fehlt.
      expect(bodies).toEqual(["@code-reviewer prüfe das Modul", "@code-reviewer bitte den Stand nennen"]);
    });

    it("blättert mit dem Cursor durch den Verlauf: die neueste Seite zuerst, dann die älteren", async () => {
      const { jobId, threadId } = await startJob();
      for (const text of ["eins", "zwei", "drei"]) {
        await postMessage(server, owner, workspaceId, projectId, text, threadId);
      }
      const first = await awaitOutcome(callTool(jobId, { tool: "read_messages", input: { scope: "thread", limit: 2, mentionsMe: false } }));
      if (!first.ok || first.result.tool !== "read_messages") {
        throw new Error("Unerwartete Antwort");
      }
      expect(first.result.messages.map((message) => message.body)).toEqual(["zwei", "drei"]);
      expect(first.result.nextCursor).not.toBeNull();

      const older = await awaitOutcome(callTool(jobId, { tool: "read_messages", input: { scope: "thread", limit: 100, mentionsMe: false, before: first.result.nextCursor ?? "0" } }));
      if (!older.ok || older.result.tool !== "read_messages") {
        throw new Error("Unerwartete Antwort");
      }
      const olderBodies = older.result.messages.map((message) => message.body);
      expect(olderBodies).toContain("@code-reviewer prüfe das Modul");
      expect(olderBodies).not.toContain("zwei");
      expect(olderBodies).not.toContain("drei");
    });
  });

  it("löst aus einer Agent-Nachricht mit @mention keinen neuen Auftrag aus", async () => {
    const { jobId } = await startJob();
    await awaitOutcome(callTool(jobId, { tool: "post_message", input: { text: "@code-reviewer nochmal prüfen" } }));
    const list = JobListResponse.parse((await server.request("GET", jobsPath(), { cookie: owner })).body);
    expect(list.jobs).toHaveLength(1);
  });
});
