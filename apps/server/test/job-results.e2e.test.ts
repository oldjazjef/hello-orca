import { type ChatMessage, Job, JobDetail, JobOutputPage, JobOutputQuery, PROJECT_STREAM_PATH, ProjectServerMessage, parseWireMessage } from "@orca/protocol";
import { WebSocket } from "ws";
import { z } from "zod";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { connectHost, enrollHost, helloFor, TestHostSocket, type EnrolledHost } from "./host-client.js";
import { databaseUrl, registerMember, setupAdmin, startServer, type TestServer } from "./helpers.js";
import { agentBody, createProject, createTemplate, idOf, instantiate, listMessages, postMessage, startRunningRunner, teamBody } from "./work-helpers.js";

process.env["ORCA_LOGIN_RATE_LIMIT"] = "1000";
process.env["ORCA_JOB_WATCHDOG_INTERVAL_MS"] = "100";

const RepositoryRow = z.object({
  alias: z.string(),
  pushed: z.boolean(),
  commit_count: z.number(),
  pull_request_url: z.string().nullable(),
  compare_url: z.string().nullable(),
  error: z.string().nullable(),
});

describe.skipIf(databaseUrl === undefined)("Output, result and change set (with Postgres)", () => {
  let server: TestServer;
  let owner: string;
  let workspaceId: string;
  let projectId: string;
  let host: EnrolledHost;
  let socket: TestHostSocket;
  const sockets: TestHostSocket[] = [];
  const streams: WebSocket[] = [];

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
    for (const stream of streams.splice(0)) {
      stream.close();
    }
    await server.truncate();
    ({ cookie: owner, workspaceId } = await setupAdmin(server));
    projectId = await createProject(server, owner, workspaceId);
    const template = await createTemplate(server, owner, workspaceId, teamBody({ agents: [agentBody("code-reviewer")] }));
    await instantiate(server, owner, workspaceId, projectId, template.id);
    host = await enrollHost(server, owner, workspaceId, "Laptop");
    socket = await connectHost(server, host);
    sockets.push(socket);
    await startRunningRunner(server, owner, workspaceId, projectId, host.hostId, socket);
  });

  const jobsPath = () => `/api/workspaces/${workspaceId}/projects/${projectId}/jobs`;

  /** Creates a job and waits for its assignment to the host. */
  async function assignedJob(body = "@code-reviewer check the module"): Promise<{ jobId: string; threadId: string; number: number }> {
    const message: ChatMessage = await postMessage(server, owner, workspaceId, projectId, body);
    const assigned = await socket.waitFor("assignJob", 3000);
    const jobId = String(message.jobId);
    expect(assigned.jobId).toBe(jobId);
    return { jobId, threadId: message.id, number: assigned.jobNumber };
  }

  async function jobDetail(jobId: string): Promise<JobDetail> {
    const res = await server.request("GET", `${jobsPath()}/${jobId}`, { cookie: owner });
    expect(res.status).toBe(200);
    return JobDetail.parse(res.body);
  }

  async function outputPage(jobId: string, query = ""): Promise<JobOutputPage> {
    const res = await server.request("GET", `${jobsPath()}/${jobId}/output${query}`, { cookie: owner });
    expect(res.status).toBe(200);
    return JobOutputPage.parse(res.body);
  }

  async function openStream(): Promise<ProjectServerMessage[]> {
    const ws = new WebSocket(`${server.baseUrl.replace(/^http/, "ws")}${PROJECT_STREAM_PATH}`, { headers: { cookie: owner } });
    streams.push(ws);
    const received: ProjectServerMessage[] = [];
    ws.on("message", (data) => {
      const parsed = parseWireMessage(ProjectServerMessage, Buffer.isBuffer(data) ? data.toString("utf8") : "");
      if (parsed !== undefined) {
        received.push(parsed);
      }
    });
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => {
        resolve();
      });
      ws.once("error", reject);
    });
    ws.send(JSON.stringify({ type: "subscribe", projectIds: [projectId] }));
    await expect.poll(() => received.some((message) => message.type === "subscribed"), { timeout: 2000 }).toBe(true);
    return received;
  }

  describe("Output (FR-JOB-06, FR-SRV-09)", () => {
    it("stores blocks per seq, ignores duplicates and returns them page by page", async () => {
      const { jobId, threadId } = await assignedJob();
      socket.send({ type: "jobStatus", jobId, status: "running" });
      socket.send({ type: "jobOutput", jobId, seq: 1, chunks: [{ kind: "status", text: "Run started." }] });
      socket.send({ type: "jobOutput", jobId, seq: 2, chunks: [{ kind: "text", text: "I am checking" }, { kind: "tool", text: "Read src/a.ts" }] });
      // After a reconnect seq 2 arrives again: the server must not overwrite or duplicate the content.
      socket.send({ type: "jobOutput", jobId, seq: 2, chunks: [{ kind: "text", text: "DIFFERENT" }] });
      socket.send({ type: "jobOutput", jobId, seq: 3, chunks: [{ kind: "text", text: "Done." }] });

      await expect.poll(async () => (await outputPage(jobId)).entries.length, { timeout: 2000 }).toBe(3);
      const all = await outputPage(jobId);
      expect(all.entries.map((entry) => entry.seq)).toEqual([1, 2, 3]);
      expect(all.entries[1]?.chunks).toEqual([
        { kind: "text", text: "I am checking" },
        { kind: "tool", text: "Read src/a.ts" },
      ]);
      expect(all.nextAfterSeq).toBeNull();

      const first = await outputPage(jobId, "?afterSeq=0&limit=2");
      expect(first.entries.map((entry) => entry.seq)).toEqual([1, 2]);
      expect(first.nextAfterSeq).toBe(2);
      const rest = await outputPage(jobId, `?afterSeq=${String(first.nextAfterSeq ?? 0)}&limit=2`);
      expect(rest.entries.map((entry) => entry.seq)).toEqual([3]);
      expect(rest.nextAfterSeq).toBeNull();

      // The output does not land as a chat message in the thread (only the task and the status messages).
      const thread = await listMessages(server, owner, workspaceId, projectId, `?threadId=${threadId}`);
      expect(thread.messages.some((message) => message.body.includes("I am checking"))).toBe(false);
      expect(JobOutputQuery.parse({})).toEqual({ afterSeq: 0, limit: 100 });
    });

    it("shows on the job what it is currently working on, and reports only changes", async () => {
      const { jobId } = await assignedJob();
      socket.send({ type: "jobStatus", jobId, status: "running" });
      expect((await jobDetail(jobId)).activity).toBeNull();
      socket.send({ type: "jobOutput", jobId, seq: 1, chunks: [{ kind: "text", text: "I am checking" }, { kind: "tool", text: 'Read {"file_path":"/work/hello/src/a.ts"}' }] });
      await expect.poll(async () => (await jobDetail(jobId)).activity, { timeout: 2000 }).toBe("Reads a.ts");
      socket.send({ type: "jobOutput", jobId, seq: 2, chunks: [{ kind: "tool", text: 'Bash {"command":"pnpm test","description":"Runs the tests"}' }] });
      await expect.poll(async () => (await jobDetail(jobId)).activity, { timeout: 2000 }).toBe("Runs the tests");
      // A block without an activity (only the end of the run) leaves the last one.
      socket.send({ type: "jobOutput", jobId, seq: 3, chunks: [{ kind: "status", text: "Run ended." }] });
      await expect.poll(async () => (await outputPage(jobId)).entries.length, { timeout: 2000 }).toBe(3);
      expect((await jobDetail(jobId)).activity).toBe("Runs the tests");
    });

    it("delivers jobOutput events only once per seq over the browser stream", async () => {
      const received = await openStream();
      const { jobId } = await assignedJob();
      socket.send({ type: "jobOutput", jobId, seq: 1, chunks: [{ kind: "text", text: "one" }] });
      socket.send({ type: "jobOutput", jobId, seq: 1, chunks: [{ kind: "text", text: "one" }] });
      socket.send({ type: "jobOutput", jobId, seq: 2, chunks: [{ kind: "text", text: "two" }] });

      await expect.poll(() => received.filter((message) => message.type === "jobOutput").length, { timeout: 2000 }).toBe(2);
      const events = received.filter((message) => message.type === "jobOutput");
      expect(events).toEqual([
        { type: "jobOutput", projectId, jobId, seq: 1 },
        { type: "jobOutput", projectId, jobId, seq: 2 },
      ]);
    });
  });

  describe("Result and change set (FR-MERGE-01/02, FR-CHAT-04)", () => {
    it("stores the repositories, writes summary and state per repository into the thread", async () => {
      const { jobId, threadId } = await assignedJob();
      socket.send({ type: "jobOutput", jobId, seq: 1, chunks: [{ kind: "text", text: "Interim state" }] });
      socket.send({
        type: "jobResult",
        jobId,
        status: "succeeded",
        summary: "Module checked, one bug fixed.",
        repositories: [
          {
            alias: "hello",
            branch: "orca/job-1",
            pushed: true,
            commitCount: 2,
            pullRequestUrl: "https://github.com/octocat/Hello-World/pull/7",
            compareUrl: "https://github.com/octocat/Hello-World/compare/master...orca/job-1",
          },
          { alias: "docs", branch: "orca/job-1", pushed: false, commitCount: 0 },
        ],
      });

      await expect.poll(async () => (await jobDetail(jobId)).status, { timeout: 2000 }).toBe("succeeded");
      const detail = await jobDetail(jobId);
      expect(detail.finishedAt).not.toBeNull();
      expect(detail.summaryLength).toBe("Module checked, one bug fixed.".length);
      // Without changes no PR and no approval; the PR state only comes after the host's query.
      const noPr = { prNumber: null, prState: null, mergeable: null, mergeCommitSha: null, mergeError: null, mergeOrder: null };
      expect(detail.repositories).toEqual([
        {
          alias: "docs",
          branch: "orca/job-1",
          pushed: false,
          commitCount: 0,
          pullRequestUrl: null,
          compareUrl: null,
          error: null,
          ...noPr,
        },
        {
          alias: "hello",
          branch: "orca/job-1",
          pushed: true,
          commitCount: 2,
          pullRequestUrl: "https://github.com/octocat/Hello-World/pull/7",
          compareUrl: "https://github.com/octocat/Hello-World/compare/master...orca/job-1",
          error: null,
          prNumber: 7,
          prState: "open",
          mergeable: null,
          mergeCommitSha: null,
          mergeError: null,
          mergeOrder: null,
        },
      ]);

      const rows = z.array(RepositoryRow).parse(await server.sql`SELECT alias, pushed, commit_count, pull_request_url, compare_url, error FROM job_repositories WHERE job_id = ${jobId} ORDER BY alias`);
      expect(rows).toHaveLength(2);
      expect(rows[1]?.pull_request_url).toBe("https://github.com/octocat/Hello-World/pull/7");

      // The status message follows shortly after the job's new status.
      const threadNow = () => listMessages(server, owner, workspaceId, projectId, `?threadId=${threadId}`);
      await expect
        .poll(async () => (await threadNow()).messages.filter((message) => message.kind === "job_status").at(-1)?.body, { timeout: 2000 })
        .toContain("Job #1 finished successfully.");
      const thread = await threadNow();
      const agentMessages = thread.messages.filter((message) => message.kind === "agent");
      expect(agentMessages.map((message) => message.body)).toEqual(["Module checked, one bug fixed."]);
      const status = thread.messages.filter((message) => message.kind === "job_status").at(-1);
      expect(status?.body).toContain("- hello: PR: https://github.com/octocat/Hello-World/pull/7");
      expect(status?.body).toContain("- docs: no changes");

    });

    it("takes the last text of the output as the agent message without a summary", async () => {
      const { jobId, threadId } = await assignedJob();
      socket.send({ type: "jobOutput", jobId, seq: 1, chunks: [{ kind: "text", text: "First note" }, { kind: "tool", text: "Bash ls" }] });
      socket.send({ type: "jobOutput", jobId, seq: 2, chunks: [{ kind: "text", text: "Latest state" }, { kind: "status", text: "Run ended." }] });
      socket.send({ type: "jobResult", jobId, status: "succeeded", repositories: [] });

      await expect.poll(async () => (await jobDetail(jobId)).status, { timeout: 2000 }).toBe("succeeded");
      const thread = await listMessages(server, owner, workspaceId, projectId, `?threadId=${threadId}`);
      expect(thread.messages.filter((message) => message.kind === "agent").map((message) => message.body)).toEqual(["Latest state"]);
      const detail = await jobDetail(jobId);
      expect(detail.summaryLength).toBeNull();
      // The answer is also on the job card in the main channel.
      expect(detail.latestReply?.body).toBe("Latest state");
      expect(detail.latestReply?.messageId).toBe(thread.messages.find((message) => message.kind === "agent")?.id);
    });

    it("ignores a result for a cancelled job", async () => {
      const { jobId } = await assignedJob();
      const cancelled = await server.request("POST", `${jobsPath()}/${jobId}/cancel`, { body: {}, cookie: owner });
      expect(Job.parse(cancelled.body).status).toBe("cancelled");

      socket.send({
        type: "jobResult",
        jobId,
        status: "succeeded",
        summary: "Too late",
        repositories: [{ alias: "hello", branch: "orca/job-1", pushed: true, commitCount: 1, pullRequestUrl: "https://github.com/octocat/Hello-World/pull/9" }],
      });
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect((await jobDetail(jobId)).status).toBe("cancelled");
      expect(z.array(RepositoryRow).parse(await server.sql`SELECT alias, pushed, commit_count, pull_request_url, compare_url, error FROM job_repositories WHERE job_id = ${jobId}`)).toEqual([]);
    });

    it("puts the job back in the queue on a usage limit and lets further jobs of the capability wait (FR-RUN-09)", async () => {
      const { jobId, threadId, number } = await assignedJob();
      const resetsAt = new Date(Date.now() + 2 * 3_600_000);
      socket.send({
        type: "jobResult",
        jobId,
        status: "failed",
        error: "Usage limit reached: The CLI has reached its usage limit.",
        usageLimit: { resetsAt: resetsAt.toISOString() },
        repositories: [{ alias: "hello", branch: "orca/job-1", pushed: false, commitCount: 1, error: "Push failed" }],
      });

      await expect.poll(async () => (await jobDetail(jobId)).status, { timeout: 2000 }).toBe("queued");
      const detail = await jobDetail(jobId);
      expect(detail).toMatchObject({ number, error: null, runnerId: null, activity: null, startedAt: null, finishedAt: null });
      expect(detail.queueReason).toMatch(/^Waiting for usage allowance \(Claude\) until approx\. .* UTC$/);
      // Reset time plus one minute of grace.
      expect(new Date(detail.usageLimitUntil ?? "").getTime()).toBe(resetsAt.getTime() + 60_000);

      // The status message follows shortly after the job's new status.
      const threadNow = () => listMessages(server, owner, workspaceId, projectId, `?threadId=${threadId}`);
      const notice = `Usage allowance of Claude used up. Job #${String(number)} is waiting`;
      await expect
        .poll(async () => (await threadNow()).messages.some((message) => message.kind === "job_status" && message.body.startsWith(notice)), { timeout: 2000 })
        .toBe(true);
      const thread = await threadNow();
      expect(thread.messages.some((message) => message.body.includes("- hello:"))).toBe(false);
      expect(await server.sql`SELECT 1 FROM job_repositories WHERE job_id = ${jobId}`).toHaveLength(0);

      // A second job of the same capability does not start and triggers no second system message.
      const second = await postMessage(server, owner, workspaceId, projectId, "@code-reviewer another job");
      const secondId = String(second.jobId);
      await expect.poll(async () => (await jobDetail(secondId)).queueReason, { timeout: 2000 }).toMatch(/^Waiting for usage allowance \(Claude\)/);
      expect((await jobDetail(secondId)).status).toBe("queued");
      expect((await jobDetail(secondId)).usageLimitUntil).toBe(detail.usageLimitUntil);
      expect(socket.messages.filter((message) => message.type === "assignJob")).toHaveLength(1);

      const main = await listMessages(server, owner, workspaceId, projectId);
      const notices = main.messages.filter((message) => message.kind === "system" && message.body.includes("has used up its usage allowance"));
      expect(notices).toHaveLength(1);
      expect(notices[0]?.body).toBe("Claude has used up its usage allowance. Affected jobs wait and continue automatically as soon as it is available again; the time is shown on the jobs.");

      // When the limit expires, the time watchdog releases the jobs again: both start again with the same number.
      await server.sql`UPDATE usage_limits SET resets_at = now() - interval '1 second'`;
      // The host gateway builds the assignments in parallel; the order of the two new ones is not fixed.
      await expect
        .poll(() => socket.messages.filter((message) => message.type === "assignJob").map((message) => message.jobNumber).sort((a, b) => a - b), { timeout: 5000 })
        .toEqual([number, number, number + 1]);
      expect(await jobDetail(jobId)).toMatchObject({ status: "assigned", usageLimitUntil: null, queueReason: null });
      expect(await server.sql`SELECT 1 FROM usage_limits`).toHaveLength(0);
    });

    it("treats the message of older hosts (error text only, without usageLimit) the same way", async () => {
      const { jobId } = await assignedJob();
      socket.send({ type: "jobResult", jobId, status: "failed", error: "Usage limit reached: Please try again later.", repositories: [] });
      await expect.poll(async () => (await jobDetail(jobId)).status, { timeout: 2000 }).toBe("queued");
      // Without a time the wait time from the configuration (30 minutes) plus grace applies.
      const until = new Date((await jobDetail(jobId)).usageLimitUntil ?? "").getTime();
      expect(until - Date.now()).toBeGreaterThan(30 * 60_000);
      expect(until - Date.now()).toBeLessThanOrEqual(31 * 60_000 + 1000);
    });
  });

  describe("Retry (FR-JOB-10)", () => {
    it("restarts a failed job: same number as attempt 2, same branch, reference to the origin, assignment", async () => {
      const { jobId, threadId, number } = await assignedJob();
      socket.send({ type: "jobResult", jobId, status: "failed", error: "CLI ended with code 1", repositories: [] });
      await expect.poll(async () => (await jobDetail(jobId)).status, { timeout: 2000 }).toBe("failed");

      const res = await server.request("POST", `${jobsPath()}/${jobId}/retry`, { body: {}, cookie: owner });
      expect(res.status).toBe(201);
      const retried = Job.parse(res.body);
      expect(retried).toMatchObject({ number, attempt: 2, branch: `orca/job-${String(number)}`, retryOfJobId: jobId, agentHandle: "code-reviewer", instruction: "@code-reviewer check the module" });
      expect(retried.threadRootMessageId).not.toBe(threadId);

      await expect
        .poll(() => socket.messages.filter((message) => message.type === "assignJob").map((message) => message.jobNumber), { timeout: 2000 })
        .toEqual([number, number]);

      // The new attempt is a sub-task in the old one's thread: its root is the "New attempt" notice there.
      const origin = await listMessages(server, owner, workspaceId, projectId, `?threadId=${threadId}`);
      const root = origin.messages.find((message) => message.id === retried.threadRootMessageId);
      expect(root).toMatchObject({ kind: "system", body: `New attempt started: #${String(number)}, attempt 2.` });
      expect(retried).toMatchObject({ workJobId: jobId, workThreadId: threadId });
      const main = await listMessages(server, owner, workspaceId, projectId);
      expect(main.messages.some((message) => message.id === retried.threadRootMessageId)).toBe(false);
    });

    it("allows restarting cancelled jobs, but not running ones; unauthorized users get 403", async () => {
      const { jobId } = await assignedJob();
      const mia = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
      // The job is running (not yet failed): no retry.
      expect((await server.request("POST", `${jobsPath()}/${jobId}/retry`, { body: {}, cookie: owner })).status).toBe(409);
      // Mia is neither creator nor runner owner nor admin.
      expect((await server.request("POST", `${jobsPath()}/${jobId}/cancel`, { body: {}, cookie: mia.cookie })).status).toBe(403);

      await server.request("POST", `${jobsPath()}/${jobId}/cancel`, { body: {}, cookie: owner });
      const again = await server.request("POST", `${jobsPath()}/${jobId}/retry`, { body: {}, cookie: owner });
      expect(again.status).toBe(201);
      expect(idOf(again.body)).not.toBe(jobId);
    });
  });
});

describe.skipIf(databaseUrl === undefined)("Usage limit per capability (FR-RUN-09, with Postgres)", () => {
  let server: TestServer;
  let socket: TestHostSocket | undefined;

  beforeAll(async () => {
    server = await startServer();
  });

  afterAll(async () => {
    socket?.close();
    await server.close();
  });

  it("holds only jobs of the exhausted capability; jobs of the other capability keep running", async () => {
    await server.truncate();
    const { cookie: owner, workspaceId } = await setupAdmin(server);
    const projectId = await createProject(server, owner, workspaceId);
    const template = await createTemplate(server, owner, workspaceId, teamBody({ agents: [agentBody("code-reviewer"), agentBody("coder", "codex")] }));
    await instantiate(server, owner, workspaceId, projectId, template.id);
    const host = await enrollHost(server, owner, workspaceId, "Laptop");
    const connected = await TestHostSocket.connect(server.baseUrl);
    socket = connected;
    connected.send(helloFor(host, { capabilities: [{ name: "claude", version: "2.0.0" }, { name: "codex", version: "0.174.0" }] }));
    await connected.waitFor("welcome");
    await startRunningRunner(server, owner, workspaceId, projectId, host.hostId, connected);
    const detailOf = async (jobId: string): Promise<JobDetail> => JobDetail.parse((await server.request("GET", `/api/workspaces/${workspaceId}/projects/${projectId}/jobs/${jobId}`, { cookie: owner })).body);

    const first = await postMessage(server, owner, workspaceId, projectId, "@coder build it");
    const assigned = await connected.waitFor("assignJob", 3000);
    expect(assigned.jobId).toBe(String(first.jobId));
    connected.send({ type: "jobResult", jobId: assigned.jobId, status: "failed", error: "Usage limit reached: Please try again later.", usageLimit: { resetsAt: null }, repositories: [] });
    await expect.poll(async () => (await detailOf(assigned.jobId)).queueReason, { timeout: 2000 }).toMatch(/^Waiting for usage allowance \(Codex\)/);

    const codex = await postMessage(server, owner, workspaceId, projectId, "@coder another one");
    const claude = await postMessage(server, owner, workspaceId, projectId, "@code-reviewer check");
    await expect.poll(async () => (await detailOf(String(claude.jobId))).status, { timeout: 3000 }).toBe("assigned");
    await expect.poll(async () => (await detailOf(String(codex.jobId))).queueReason, { timeout: 3000 }).toMatch(/^Waiting for usage allowance \(Codex\)/);
    expect((await detailOf(String(codex.jobId))).status).toBe("queued");
  });
});
