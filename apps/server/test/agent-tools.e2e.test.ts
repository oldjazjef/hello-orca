import { randomUUID } from "node:crypto";
import { Resvg } from "@resvg/resvg-js";
import { type AgentOutcome, AskHumanInput, type AgentRequestMessage, type AgentResponseMessage, type AgentToolCall, type ChatMessage, Job, BoardResponse, JobListResponse, ThreadImageListResponse } from "@orca/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { connectHost, enrollHost, helloFor, type EnrolledHost, TestHostSocket } from "./host-client.js";
import { databaseUrl, setupAdmin, startServer, type TestServer } from "./helpers.js";
import { agentBody, createProject, createTemplate, instantiate, listMessages, postMessage, startRunningRunner, teamBody } from "./work-helpers.js";

process.env["ORCA_LOGIN_RATE_LIMIT"] = "1000";

const OWNER_NAME = "Ada Admin";

describe.skipIf(databaseUrl === undefined)("Tools of the runner MCP (with Postgres)", () => {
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

  /** A new connection of the host with the running runners (as after a reconnect). */
  async function openSocket(): Promise<TestHostSocket> {
    const connection = await TestHostSocket.connect(server.baseUrl);
    sockets.push(connection);
    connection.send(helloFor(host, { runners: [{ runnerId, state: "running" }] }));
    await connection.waitFor("welcome");
    return connection;
  }

  /** Creates a job, waits for the assignment and reports it as running like the host. */
  async function startJob(instruction = "@code-reviewer check the module"): Promise<{ jobId: string; threadId: string }> {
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

  /** Sends a job's tool call over the host socket and returns the request ID. */
  function callTool(jobId: string, call: AgentToolCall, target: TestHostSocket = socket, requestId: string = randomUUID()): string {
    const message: AgentRequestMessage = { type: "agentRequest", jobId, requestId, call };
    target.send(message);
    return requestId;
  }

  function responseOf(requestId: string, target: TestHostSocket = socket): AgentResponseMessage | undefined {
    return target.messages.filter((message): message is AgentResponseMessage => message.type === "agentResponse").find((message) => message.requestId === requestId);
  }

  /** Waits for the answer to a request and returns the result. */
  async function awaitOutcome(requestId: string, target: TestHostSocket = socket): Promise<AgentOutcome> {
    await expect.poll(() => responseOf(requestId, target) !== undefined, { timeout: 3000 }).toBe(true);
    const found = responseOf(requestId, target);
    if (found === undefined) {
      throw new Error("unreachable");
    }
    return found.outcome;
  }

  /** Checks that no answer comes (yet); an open question stays that way. */
  async function expectNoResponse(requestId: string, target: TestHostSocket = socket): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(responseOf(requestId, target)).toBeUndefined();
  }

  async function threadOf(threadId: string): Promise<ChatMessage[]> {
    return (await listMessages(server, owner, workspaceId, projectId, `?threadId=${threadId}`)).messages;
  }

  describe("post_message (FR-MCP-02)", () => {
    it("writes an agent message into the job's thread and answers with its ID", async () => {
      const { jobId, threadId } = await startJob();
      const requestId = callTool(jobId, { tool: "post_message", input: { text: "I have read the file." } });
      const outcome = await awaitOutcome(requestId);
      expect(outcome.ok).toBe(true);
      const messageId = outcome.ok && outcome.result.tool === "post_message" ? outcome.result.messageId : "";

      const note = (await threadOf(threadId)).find((message) => message.id === messageId);
      expect(note).toMatchObject({ kind: "agent", body: "I have read the file.", jobId, authorName: "Agent code-reviewer", question: null });
      const main = await listMessages(server, owner, workspaceId, projectId);
      expect(main.messages.some((message) => message.body.includes("I have read the file"))).toBe(false);
    });

    it("creates no second message on a repeated request and returns the same answer", async () => {
      const { jobId, threadId } = await startJob();
      const call: AgentToolCall = { tool: "post_message", input: { text: "once" } };
      const requestId = callTool(jobId, call);
      const first = await awaitOutcome(requestId);

      // The host lost the answer and sends the request again.
      callTool(jobId, call, socket, requestId);
      await expect.poll(() => socket.messages.filter((message) => message.type === "agentResponse" && message.requestId === requestId).length, { timeout: 2000 }).toBe(2);
      expect(await awaitOutcome(requestId)).toEqual(first);
      expect((await threadOf(threadId)).filter((message) => message.body === "once")).toHaveLength(1);
    });

    it("rejects requests for jobs that do not run on this host", async () => {
      const requestId = callTool(randomUUID(), { tool: "post_message", input: { text: "x" } });
      expect(await awaitOutcome(requestId)).toEqual({ ok: false, error: "The job is not active on this host." });
    });

    it("rejects requests after the job has ended", async () => {
      const { jobId, threadId } = await startJob();
      socket.send({ type: "jobResult", jobId, status: "succeeded", repositories: [], summary: "Done." });
      await expect.poll(async () => (await jobOf(jobId)).status, { timeout: 2000 }).toBe("succeeded");
      const requestId = callTool(jobId, { tool: "post_message", input: { text: "too late" } });
      expect(await awaitOutcome(requestId)).toEqual({ ok: false, error: "The job is no longer running (status: succeeded)." });
      expect((await threadOf(threadId)).some((message) => message.body === "too late")).toBe(false);
    });
  });

  describe("post_image", () => {
    const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("Image data")]);
    const imageCall = (data: Buffer = PNG, caption?: string): AgentToolCall => ({
      tool: "post_image",
      input: { data: data.toString("base64"), mimeType: "image/png", fileName: "Café (1).png", ...(caption === undefined ? {} : { caption }) },
    });
    const attachmentUrl = (project: string, attachmentId: string) => `${server.baseUrl}/api/workspaces/${workspaceId}/projects/${project}/attachments/${attachmentId}`;

    it("stores message and attachment; the endpoint returns the bytes with the protective headers", async () => {
      const { jobId, threadId } = await startJob();
      const outcome = await awaitOutcome(callTool(jobId, imageCall(PNG, "Home page")));
      expect(outcome.ok && outcome.result.tool === "post_image").toBe(true);
      const { messageId, attachmentId } = outcome.ok && outcome.result.tool === "post_image" ? outcome.result : { messageId: "", attachmentId: "" };

      const message = (await threadOf(threadId)).find((entry) => entry.id === messageId);
      expect(message).toMatchObject({ kind: "agent", body: "Home page", jobId });
      expect(message?.attachments).toEqual([{ id: attachmentId, mimeType: "image/png", fileName: "Café (1).png", sizeBytes: PNG.byteLength }]);

      const res = await fetch(attachmentUrl(projectId, attachmentId), { headers: { cookie: owner } });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("image/png");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
      expect(res.headers.get("content-disposition")).toBe("inline; filename*=UTF-8''Caf%C3%A9%20%281%29.png");
      expect(Buffer.from(await res.arrayBuffer()).equals(PNG)).toBe(true);

      // The bytes are never in the request's stored result.
      const stored = await server.sql`SELECT outcome::text AS outcome FROM agent_requests WHERE tool = 'post_image'`;
      expect(String(stored[0]?.["outcome"])).not.toContain(PNG.toString("base64"));
    });

    it("returns a smaller PNG preview for ?width= and the original bytes otherwise", async () => {
      const { jobId } = await startJob();
      const big = Buffer.from(new Resvg('<svg xmlns="http://www.w3.org/2000/svg" width="800" height="400"><rect width="800" height="400" fill="#3366ff"/></svg>').render().asPng());
      const outcome = await awaitOutcome(callTool(jobId, imageCall(big)));
      const attachmentId = outcome.ok && outcome.result.tool === "post_image" ? outcome.result.attachmentId : "";

      const preview = await fetch(`${attachmentUrl(projectId, attachmentId)}?width=160`, { headers: { cookie: owner } });
      expect(preview.status).toBe(200);
      expect(preview.headers.get("content-type")).toBe("image/png");
      const bytes = Buffer.from(await preview.arrayBuffer());
      // Width and height from the PNG header (IHDR).
      expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([160, 80]);

      for (const width of ["abc", "10", "99999"]) {
        const res = await fetch(`${attachmentUrl(projectId, attachmentId)}?width=${width}`, { headers: { cookie: owner } });
        expect(Buffer.from(await res.arrayBuffer()).equals(big)).toBe(true);
      }
    });

    it("allows an image without a caption (empty text) and deduplicates retries", async () => {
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

    it("does not put the image on the board by itself (only when a human asks, via board_edit)", async () => {
      const { jobId } = await startJob();
      await awaitOutcome(callTool(jobId, imageCall(PNG, "Draft home page")));
      const res = await fetch(`${server.baseUrl}/api/workspaces/${workspaceId}/projects/${projectId}/board`, { headers: { cookie: owner } });
      const board = BoardResponse.parse(await res.json());
      expect(board.elements).toHaveLength(0);
    });

    it("rejects data that does not match the given image type", async () => {
      const { jobId, threadId } = await startJob();
      const outcome = await awaitOutcome(callTool(jobId, imageCall(Buffer.from("AWS_SECRET=abc"))));
      expect(outcome).toEqual({ ok: false, error: "The file is not a valid image (PNG, JPEG, GIF or WebP)." });
      expect((await threadOf(threadId)).some((message) => message.attachments.length > 0)).toBe(false);
    });

    it("lists images from job threads for the preview in the main channel (thread-images)", async () => {
      const { jobId, threadId } = await startJob();
      const outcome = await awaitOutcome(callTool(jobId, imageCall(PNG, "Preview")));
      const { messageId, attachmentId } = outcome.ok && outcome.result.tool === "post_image" ? outcome.result : { messageId: "", attachmentId: "" };
      const url = (project: string) => `${server.baseUrl}/api/workspaces/${workspaceId}/projects/${project}/thread-images`;
      const res = await fetch(url(projectId), { headers: { cookie: owner } });
      expect(res.status).toBe(200);
      const body = ThreadImageListResponse.parse(await res.json());
      expect(body.images).toContainEqual({ threadId, messageId, attachment: { id: attachmentId, mimeType: "image/png", fileName: "Café (1).png", sizeBytes: PNG.byteLength } });
      const other = await createProject(server, owner, workspaceId, "without-images");
      expect(ThreadImageListResponse.parse(await (await fetch(url(other), { headers: { cookie: owner } })).json()).images).toEqual([]);
      expect((await fetch(url(projectId))).status).toBe(401);
    });

    it("does not serve an attachment of a foreign project (404)", async () => {
      const { jobId } = await startJob();
      const outcome = await awaitOutcome(callTool(jobId, imageCall()));
      const attachmentId = outcome.ok && outcome.result.tool === "post_image" ? outcome.result.attachmentId : "";
      const other = await createProject(server, owner, workspaceId, "other-project");
      expect((await fetch(attachmentUrl(other, attachmentId), { headers: { cookie: owner } })).status).toBe(404);
      expect((await fetch(attachmentUrl(projectId, randomUUID()), { headers: { cookie: owner } })).status).toBe(404);
      expect((await fetch(attachmentUrl(projectId, attachmentId))).status).toBe(401);
    });
  });

  describe("ask_human (FR-MCP-03)", () => {
    it("holds an answer back while the runner has no free slot and hands it out when a job ends", async () => {
      await server.sql`UPDATE projects SET max_parallel_jobs = 1 WHERE id = ${projectId}`;
      const first = await startJob("@code-reviewer one");
      const requestId = callTool(first.jobId, { tool: "ask_human", input: { question: "Which one?" } });
      await expect.poll(async () => (await jobOf(first.jobId)).status, { timeout: 2000 }).toBe("waiting_for_input");
      // The waiting job gives up its slot, so the second one starts.
      const second = String((await postMessage(server, owner, workspaceId, projectId, "@code-reviewer two")).jobId);
      await expect.poll(async () => (await jobOf(second)).status, { timeout: 2000 }).toBe("assigned");
      socket.send({ type: "jobStatus", jobId: second, status: "running" });

      await postMessage(server, owner, workspaceId, projectId, "The first one.", first.threadId);
      await expectNoResponse(requestId);
      const heldJob = await jobOf(first.jobId);
      expect(heldJob.status).toBe("queued");
      expect(heldJob.queueReason).toMatch(/^Waiting for a free slot/);
      expect((await threadOf(first.threadId)).map((message) => message.body)).toContain("Answer received: job #1 continues as soon as a slot is free.");

      // A retry of the request (after a reconnect) does not get the held answer either.
      callTool(first.jobId, { tool: "ask_human", input: { question: "Which one?" } }, socket, requestId);
      await expectNoResponse(requestId);

      // A new question in the meantime is refused with the reason, not with a server error.
      const tooEarly = callTool(first.jobId, { tool: "ask_human", input: { question: "And now?" } });
      const refused = await awaitOutcome(tooEarly);
      expect(refused.ok ? "" : refused.error).toMatch(/still waits for a free slot/);

      socket.send({ type: "jobStatus", jobId: second, status: "succeeded" });
      expect(await awaitOutcome(requestId)).toMatchObject({ ok: true, result: { tool: "ask_human", answer: "The first one." } });
      expect(await jobOf(first.jobId)).toMatchObject({ status: "running", queueReason: null });
    });

    it("sets the job to \"Waiting for answer\", shows the question in the thread and answers it with the first reply in the thread", async () => {
      const { jobId, threadId } = await startJob();
      const requestId = callTool(jobId, { tool: "ask_human", input: { question: "Which file should I change?" } });
      await expectNoResponse(requestId);

      expect((await jobOf(jobId)).status).toBe("waiting_for_input");
      const question = (await threadOf(threadId)).find((message) => message.body === "Which file should I change?");
      expect(question).toMatchObject({ kind: "agent", question: { status: "pending", answerMessageId: null } });

      // A second question while the first is open is rejected.
      const second = callTool(jobId, { tool: "ask_human", input: { question: "Another one?" } });
      expect(await awaitOutcome(second)).toEqual({ ok: false, error: "A question is already waiting for an answer. Please wait until it is answered." });

      await postMessage(server, owner, workspaceId, projectId, "Please change src/a.ts.", threadId);
      const answered = await awaitOutcome(requestId);
      expect(answered).toMatchObject({ ok: true, result: { tool: "ask_human", answer: "Please change src/a.ts.", author: OWNER_NAME } });
      expect(answered.ok && answered.result.tool === "ask_human" ? answered.result.messageId : "").toMatch(/^[0-9a-f-]{36}$/);
      expect((await jobOf(jobId)).status).toBe("running");
      const after = (await threadOf(threadId)).find((message) => message.id === question?.id);
      expect(after?.question?.status).toBe("answered");
      expect(after?.question?.answerMessageId).not.toBeNull();
    });

    it("shows a question with options in the thread and in the main chat; a choice in the main chat applies in both places", async () => {
      const { jobId, threadId } = await startJob();
      const requestId = callTool(jobId, {
        tool: "ask_human",
        input: {
          question: "Which database?",
          options: [
            { label: "Postgres", description: "Stays as before." },
            { label: "SQLite", description: "Simpler, but local only." },
          ],
          recommended: 0,
        },
      });
      await expectNoResponse(requestId);

      const inThread = (await threadOf(threadId)).find((message) => message.body === "Which database?");
      const inMain = (await listMessages(server, owner, workspaceId, projectId)).messages.find((message) => message.body === "Which database?");
      expect(inThread?.question).toMatchObject({ status: "pending", recommended: 0, mirror: false, threadId, options: [{ label: "Postgres" }, { label: "SQLite" }] });
      expect(inMain).toMatchObject({ threadId: null, jobId, question: { status: "pending", mirror: true, threadId } });
      expect(inMain?.question?.id).toBe(inThread?.question?.id);
      // The question is not the job's "latest reply": it appears as its own card in the main chat.
      expect((await jobOf(jobId)).latestReply).toBeNull();

      const questionId = inMain?.question?.id ?? "";
      const answerPath = `/api/workspaces/${workspaceId}/projects/${projectId}/questions/${questionId}/answer`;
      expect((await server.request("POST", answerPath, { cookie: owner, body: { choice: 3 } })).status).toBe(400);
      expect((await server.request("POST", answerPath, { cookie: owner, body: {} })).status).toBe(400);
      const answered = await server.request("POST", answerPath, { cookie: owner, body: { choice: 1, text: "Only for the prototype." } });
      expect(answered.status).toBe(201);
      expect(answered.body).toMatchObject({ threadId, kind: "human", body: "Chosen: **SQLite**\n\nOnly for the prototype." });

      expect(await awaitOutcome(requestId)).toMatchObject({
        ok: true,
        result: { tool: "ask_human", choice: 1, author: OWNER_NAME, answer: "Chosen: option 2 \"SQLite\" (Simpler, but local only.)\nAdded in writing: Only for the prototype." },
      });
      expect((await jobOf(jobId)).status).toBe("running");
      const mainAfter = (await listMessages(server, owner, workspaceId, projectId)).messages.find((message) => message.id === inMain?.id);
      const threadAfter = (await threadOf(threadId)).find((message) => message.id === inThread?.id);
      for (const state of [mainAfter?.question, threadAfter?.question]) {
        expect(state).toMatchObject({ status: "answered", choice: 1, answerText: "Only for the prototype.", answeredBy: OWNER_NAME });
      }

      // A second time (e.g. simultaneously in the thread) does not work.
      const again = await server.request("POST", answerPath, { cookie: owner, body: { choice: 0 } });
      expect(again.status).toBe(409);
    });

    it("rejects a recommendation without a matching option", () => {
      expect(AskHumanInput.safeParse({ question: "?", options: [{ label: "A" }, { label: "B" }], recommended: 2 }).success).toBe(false);
      expect(AskHumanInput.safeParse({ question: "?", recommended: 0 }).success).toBe(false);
      expect(AskHumanInput.safeParse({ question: "?", options: [{ label: "A" }] }).success).toBe(false);
      expect(AskHumanInput.parse({ question: "?", options: [{ label: "A" }, { label: "B" }], recommended: 1 }).options).toEqual([
        { label: "A", description: "" },
        { label: "B", description: "" },
      ]);
    });

    it("delivers the answer to the newly connected host if it was disconnected during the question", async () => {
      const { jobId, threadId } = await startJob();
      const call: AgentToolCall = { tool: "ask_human", input: { question: "Yes or no?" } };
      const requestId = callTool(jobId, call);
      await expectNoResponse(requestId);

      // The host loses the connection; the answer arrives in the meantime.
      socket.close();
      await postMessage(server, owner, workspaceId, projectId, "Ja", threadId);

      // After the reconnect the host sends the open request again and gets the stored result.
      const reconnected = await openSocket();
      callTool(jobId, call, reconnected, requestId);
      const reconnectedOutcome = await awaitOutcome(requestId, reconnected);
      expect(reconnectedOutcome).toMatchObject({ ok: true, result: { tool: "ask_human", answer: "Ja", author: OWNER_NAME } });
      expect((await jobOf(jobId)).status).toBe("running");
    });

    it("creates no second question on a repeated question with the same request ID", async () => {
      const { jobId, threadId } = await startJob();
      const call: AgentToolCall = { tool: "ask_human", input: { question: "One-off question?" } };
      const requestId = callTool(jobId, call);
      await expectNoResponse(requestId);
      callTool(jobId, call, socket, requestId);
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect((await threadOf(threadId)).filter((message) => message.body === "One-off question?")).toHaveLength(1);
    });

    it("closes an open question when the job is cancelled and reports an error to the host", async () => {
      const { jobId, threadId } = await startJob();
      const requestId = callTool(jobId, { tool: "ask_human", input: { question: "Are you still there?" } });
      await expectNoResponse(requestId);

      const cancelled = await server.request("POST", `${jobsPath()}/${jobId}/cancel`, { cookie: owner });
      expect(cancelled.status).toBe(200);
      expect(await awaitOutcome(requestId)).toEqual({ ok: false, error: "The job was cancelled." });
      const question = (await threadOf(threadId)).find((message) => message.body === "Are you still there?");
      expect(question?.question).toMatchObject({ status: "closed", answerMessageId: null });
    });

    it("closes an open question when the job ends before anyone answers", async () => {
      const { jobId } = await startJob();
      const requestId = callTool(jobId, { tool: "ask_human", input: { question: "Are you waiting?" } });
      await expectNoResponse(requestId);
      socket.send({ type: "jobResult", jobId, status: "failed", error: "Claude exited with code 1.", repositories: [] });
      expect(await awaitOutcome(requestId)).toEqual({ ok: false, error: "The job has ended." });
    });
  });

  describe("read_messages (FR-MCP-05)", () => {
    it("reads only its own project: main channel and thread separated, never foreign projects", async () => {
      const other = await createProject(server, owner, workspaceId, "Another game");
      await postMessage(server, owner, workspaceId, other, "Secret in the other project");
      // Mentions only a human so that no coordinator job is created that would occupy the runner first.
      await postMessage(server, owner, workspaceId, projectId, "Main channel message to @ada-admin");
      const { jobId, threadId } = await startJob();
      await postMessage(server, owner, workspaceId, projectId, "Reply in the thread", threadId);

      const mainRequest = callTool(jobId, { tool: "read_messages", input: { scope: "main", limit: 100, mentionsMe: false } });
      const main = await awaitOutcome(mainRequest);
      const mainBodies = main.ok && main.result.tool === "read_messages" ? main.result.messages.map((message) => message.body) : [];
      expect(mainBodies).toContain("Main channel message to @ada-admin");
      expect(mainBodies.some((body) => body.includes("Secret"))).toBe(false);
      expect(mainBodies).not.toContain("Reply in the thread");

      const threadRequest = callTool(jobId, { tool: "read_messages", input: { scope: "thread", limit: 100, mentionsMe: false } });
      const thread = await awaitOutcome(threadRequest);
      const threadBodies = thread.ok && thread.result.tool === "read_messages" ? thread.result.messages.map((message) => message.body) : [];
      expect(threadBodies).toContain("@code-reviewer check the module");
      expect(threadBodies).toContain("Reply in the thread");
      expect(threadBodies).not.toContain("Main channel message to @ada-admin");
    });

    it("filters for mentions of the agent with mentionsMe", async () => {
      const { jobId, threadId } = await startJob();
      await postMessage(server, owner, workspaceId, projectId, "@code-reviewer please give the status", threadId);
      await postMessage(server, owner, workspaceId, projectId, "A note without a mention", threadId);

      const requestId = callTool(jobId, { tool: "read_messages", input: { scope: "thread", limit: 20, mentionsMe: true } });
      const outcome = await awaitOutcome(requestId);
      const bodies = outcome.ok && outcome.result.tool === "read_messages" ? outcome.result.messages.map((message) => message.body) : [];
      // The job's triggering message also mentions the agent; the note without a mention is missing.
      expect(bodies).toEqual(["@code-reviewer check the module", "@code-reviewer please give the status"]);
    });

    it("pages through the history with the cursor: the newest page first, then the older ones", async () => {
      const { jobId, threadId } = await startJob();
      for (const text of ["one", "two", "three"]) {
        await postMessage(server, owner, workspaceId, projectId, text, threadId);
      }
      const first = await awaitOutcome(callTool(jobId, { tool: "read_messages", input: { scope: "thread", limit: 2, mentionsMe: false } }));
      if (!first.ok || first.result.tool !== "read_messages") {
        throw new Error("Unexpected answer");
      }
      expect(first.result.messages.map((message) => message.body)).toEqual(["two", "three"]);
      expect(first.result.nextCursor).not.toBeNull();

      const older = await awaitOutcome(callTool(jobId, { tool: "read_messages", input: { scope: "thread", limit: 100, mentionsMe: false, before: first.result.nextCursor ?? "0" } }));
      if (!older.ok || older.result.tool !== "read_messages") {
        throw new Error("Unexpected answer");
      }
      const olderBodies = older.result.messages.map((message) => message.body);
      expect(olderBodies).toContain("@code-reviewer check the module");
      expect(olderBodies).not.toContain("two");
      expect(olderBodies).not.toContain("three");
    });
  });

  it("does not trigger a new task from an agent message with @mention", async () => {
    const { jobId } = await startJob();
    await awaitOutcome(callTool(jobId, { tool: "post_message", input: { text: "@code-reviewer check again" } }));
    const list = JobListResponse.parse((await server.request("GET", jobsPath(), { cookie: owner })).body);
    expect(list.jobs).toHaveLength(1);
  });
});
