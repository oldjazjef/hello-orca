import { type AssignJobMessage, type ChatMessage, ContextMentionCandidateListResponse, Job, JobListResponse, ProjectTeamListResponse, Runner, SidebarJobListResponse, UPLOAD_HEADER } from "@orca/protocol";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { connectHost, enrollHost, helloFor, TestHostSocket, type EnrolledHost } from "./host-client.js";
import { databaseUrl, registerMember, setupAdmin, startServer, type TestServer } from "./helpers.js";
import { agentBody, createProject, createTemplate, idOf, instantiate, listMessages, postMessage, runnersOf, startRunningRunner, teamBody } from "./work-helpers.js";

process.env["ORCA_LOGIN_RATE_LIMIT"] = "1000";

describe.skipIf(databaseUrl === undefined)("Jobs and scheduling (with Postgres)", () => {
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
  });

  beforeEach(async () => {
    for (const socket of sockets.splice(0)) {
      socket.close();
    }
    await server.truncate();
    ({ cookie: owner, workspaceId } = await setupAdmin(server));
    projectId = await createProject(server, owner, workspaceId);
    // The tests assume one job per runner; separate tests check parallelism.
    await server.sql`UPDATE projects SET max_parallel_jobs = 1 WHERE id = ${projectId}`;
    const template = await createTemplate(server, owner, workspaceId, teamBody({ agents: [agentBody("code-reviewer")] }));
    await instantiate(server, owner, workspaceId, projectId, template.id);
  });

  const jobsPath = () => `/api/workspaces/${workspaceId}/projects/${projectId}/jobs`;

  async function connected(host: EnrolledHost): Promise<TestHostSocket> {
    const socket = await connectHost(server, host);
    sockets.push(socket);
    return socket;
  }

  async function jobsOf(cookie = owner): Promise<Job[]> {
    const res = await server.request("GET", jobsPath(), { cookie });
    expect(res.status).toBe(200);
    return JobListResponse.parse(res.body).jobs;
  }

  async function jobByNumber(number: number): Promise<Job> {
    const job = (await jobsOf()).find((candidate) => candidate.number === number);
    if (job === undefined) {
      throw new Error(`Job ${String(number)} is missing`);
    }
    return job;
  }

  async function threadStatuses(rootId: string): Promise<string[]> {
    const list = await listMessages(server, owner, workspaceId, projectId, `?threadId=${rootId}`);
    return list.messages.filter((message) => message.kind === "job_status").map((message) => message.body);
  }

  const assignments = (socket: TestHostSocket): AssignJobMessage[] => socket.messages.filter((message): message is AssignJobMessage => message.type === "assignJob");

  /** A host with a runner; returns host, socket and runner ID. */
  async function hostWithRunner(name = "Laptop") {
    const host = await enrollHost(server, owner, workspaceId, name);
    const socket = await connected(host);
    const runnerId = await startRunningRunner(server, owner, workspaceId, projectId, host.hostId, socket);
    return { host, socket, runnerId };
  }

  describe("Creating from mentions (FR-CHAT-04, FR-JOB-01/02)", () => {
    it("creates a job with number and branch; without a runner it stays in the queue and the chat names the reason", async () => {
      const message: ChatMessage = await postMessage(server, owner, workspaceId, projectId, "@code-reviewer check the module");
      expect(message.jobId).not.toBeNull();

      const job = await jobByNumber(1);
      expect(job).toMatchObject({
        id: message.jobId,
        number: 1,
        status: "queued",
        branch: "orca/job-1",
        agentHandle: "code-reviewer",
        teamName: "Code",
        instruction: "@code-reviewer check the module",
        createdByName: "Ada Admin",
        threadRootMessageId: message.id,
        queueReason: "No runner with capability claude available.",
        usageLimitUntil: null,
        hostName: null,
        runnerId: null,
      });
      expect(await threadStatuses(message.id)).toEqual(["Job #1 is waiting: No runner with capability claude available."]);

      // A second trigger without a new reason produces no further chat message.
      await server.request("GET", jobsPath(), { cookie: owner });
      expect(await threadStatuses(message.id)).toHaveLength(1);
    });

    it("mentioning a team makes the team's first agent start the job", async () => {
      const template = await createTemplate(server, owner, workspaceId, teamBody({ name: "Graphics", handle: "graphics", agents: [agentBody("sprite-maker", "claude"), agentBody("second")] }));
      await instantiate(server, owner, workspaceId, projectId, template.id);
      await postMessage(server, owner, workspaceId, projectId, "@graphics a sprite");
      expect(await jobByNumber(1)).toMatchObject({ agentHandle: "sprite-maker", teamName: "Graphics" });
    });

    it("numbers jobs per project continuously", async () => {
      await postMessage(server, owner, workspaceId, projectId, "@code-reviewer one");
      await postMessage(server, owner, workspaceId, projectId, "@code-reviewer two");
      expect((await jobsOf()).map((job) => job.number)).toEqual([2, 1]);
    });

    it("reports the missing capability match, even if a runner is running", async () => {
      const host = await enrollHost(server, owner, workspaceId, "Codex machine");
      const socket = await TestHostSocket.connect(server.baseUrl);
      sockets.push(socket);
      socket.send(helloFor(host, { capabilities: [{ name: "codex" }] }));
      await socket.waitFor("welcome");
      await startRunningRunner(server, owner, workspaceId, projectId, host.hostId, socket);

      const message = await postMessage(server, owner, workspaceId, projectId, "@code-reviewer please");
      expect((await jobByNumber(1)).queueReason).toBe("No runner with capability claude available.");
      expect(assignments(socket)).toHaveLength(0);
      expect(await threadStatuses(message.id)).toEqual(["Job #1 is waiting: No runner with capability claude available."]);
    });
  });

  describe("Scheduling (FR-JOB-03/04)", () => {
    it("explains @ref:, @board: and @file: mentions in the agent's and team's prompts when the job is assigned", async () => {
      const base = `/api/workspaces/${workspaceId}/projects/${projectId}`;
      const mira = { name: "Mira", kind: "character", description: "Apprentice mage.", traits: [], palette: [], promptTemplate: "" };
      expect((await server.request("PUT", `${base}/references/mira`, { cookie: owner, body: mira })).status).toBe(200);
      const upload = await fetch(`${server.baseUrl}${base}/files/content?path=${encodeURIComponent("guides/tone of voice.md")}`, {
        method: "PUT",
        headers: { cookie: owner, "content-type": "application/octet-stream", [UPLOAD_HEADER]: "1" },
        body: "Friendly.",
      });
      expect(upload.status).toBe(200);
      const role = 'Draw like @ref:mira, write like @file:"guides/tone of voice.md".';
      const template = await createTemplate(server, owner, workspaceId, teamBody({ name: "Comics", handle: "comics", goal: "Fill the @board:board", agents: [{ ...agentBody("artist"), rolePrompt: role }] }));
      await instantiate(server, owner, workspaceId, projectId, template.id);

      const { socket } = await hostWithRunner();
      await postMessage(server, owner, workspaceId, projectId, "@artist draw @ref:mira again, not @file:gone.png");
      const { prompt } = await socket.waitFor("assignJob");
      expect(prompt.agent.startsWith(`${role}\n\nYour instructions point to these items of the project`)).toBe(true);
      expect(prompt.agent).toContain('- @ref:mira = reference "Mira", character');
      expect(prompt.agent).toContain('- @file:"guides/tone of voice.md" = file in Files (text/markdown, 9 bytes): fetch it with mcp__orca__read_file (path: "guides/tone of voice.md").');
      expect(prompt.agent).toContain('- @board:board = board "Board" (0 elements)');
      // The chat message brought its own note; it is not explained twice.
      expect(prompt.instruction).toContain("- @file:gone.png: no file with this path in Files");
      expect(prompt.instruction.match(/- @ref:mira = /g)).toHaveLength(1);
      expect(prompt.instruction).not.toContain("Your instructions point to");
      // The stored role stays as written.
      expect(await server.sql`SELECT agent_prompt FROM jobs WHERE number = 1`).toEqual([{ agent_prompt: role }]);

      // Files are only suggested on request: older apps do not know the kind.
      const kinds = async (query: string): Promise<string[]> =>
        ContextMentionCandidateListResponse.parse((await server.request("GET", `${base}/context-mention-candidates${query}`, { cookie: owner })).body).candidates.map((entry) => `${entry.kind}:${entry.key}`);
      expect(await kinds("")).toEqual(["ref:mira", "board:board", "job:1"]);
      expect(await kinds("?files=true")).toEqual(["ref:mira", "board:board", "job:1", "file:guides/tone of voice.md"]);
    });

    it("assigns the job to a running runner and sends assignJob to the host", async () => {
      const { socket, runnerId } = await hostWithRunner();
      const message = await postMessage(server, owner, workspaceId, projectId, "@code-reviewer check the module");

      const sent = await socket.waitFor("assignJob");
      expect(sent).toMatchObject({
        jobNumber: 1,
        branch: "orca/job-1",
        projectId,
        runnerId,
        repositories: [{ alias: "hello", url: "https://github.com/octocat/Hello-World.git", defaultBranch: "master" }],
      });
      expect(sent.prompt.team).toContain("Team: Code");
      expect(sent.prompt.team).toContain("Task: Build software");
      expect(sent.prompt.agent).toBe("Role of code-reviewer");
      expect(sent.prompt.instruction).toBe("@code-reviewer check the module");

      const job = await jobByNumber(1);
      expect(job).toMatchObject({ status: "assigned", runnerId, hostName: "Laptop", runnerOwnerName: "Ada Admin", queueReason: null });
      expect(await threadStatuses(message.id)).toContain("Job #1 assigned to the runner of Ada Admin on host Laptop.");
    });

    it("stays with the owner on an own runner (own_only); everyone opens the runner to all members", async () => {
      const { socket, runnerId } = await hostWithRunner();
      const mia = await registerMember(server, owner, workspaceId, "member", "mia@example.com");

      const blocked = await postMessage(server, mia.cookie, workspaceId, projectId, "@code-reviewer from Mia");
      expect((await jobByNumber(1)).queueReason).toBe('No runner with capability claude available that belongs to the creator (policy "own jobs only").');
      expect(await threadStatuses(blocked.id)).toHaveLength(1);
      expect(assignments(socket)).toHaveLength(0);

      const changed = await server.request("PATCH", `/api/workspaces/${workspaceId}/projects/${projectId}/runners/${runnerId}`, { body: { policy: "everyone" }, cookie: owner });
      expect(Runner.parse(changed.body).policy).toBe("everyone");
      await expect.poll(async () => (await jobByNumber(1)).status, { timeout: 2000 }).toBe("assigned");
      // The assignment reaches the host after the status is stored (the briefing with knowledge is built in between).
      await expect.poll(() => assignments(socket).map((message) => message.jobNumber), { timeout: 2000 }).toEqual([1]);
    });

    it("holds at most one active job per runner and names the utilization", async () => {
      await hostWithRunner();
      await postMessage(server, owner, workspaceId, projectId, "@code-reviewer one");
      const second = await postMessage(server, owner, workspaceId, projectId, "@code-reviewer two");
      expect((await jobByNumber(1)).status).toBe("assigned");
      expect((await jobByNumber(2)).queueReason).toBe("All runners with capability claude are busy.");
      expect(await threadStatuses(second.id)).toEqual(["Job #2 is waiting: All runners with capability claude are busy."]);
    });

    it("lets as many jobs run in parallel per runner as the project allows", async () => {
      await server.sql`UPDATE projects SET max_parallel_jobs = 2 WHERE id = ${projectId}`;
      await hostWithRunner();
      await postMessage(server, owner, workspaceId, projectId, "@code-reviewer one");
      await postMessage(server, owner, workspaceId, projectId, "@code-reviewer two");
      await postMessage(server, owner, workspaceId, projectId, "@code-reviewer three");
      expect((await jobByNumber(1)).status).toBe("assigned");
      expect((await jobByNumber(2)).status).toBe("assigned");
      expect((await jobByNumber(3)).status).toBe("queued");
    });

    it("gives the slot of a job that waits for a human to the next job, up to three times the slots", async () => {
      const { socket } = await hostWithRunner();
      const ask = async (number: number) => {
        const job = await jobByNumber(number);
        socket.send({ type: "jobStatus", jobId: job.id, status: "running" });
        await expect.poll(async () => (await jobByNumber(number)).status, { timeout: 2000 }).toBe("running");
        socket.send({ type: "agentRequest", requestId: randomUUID(), jobId: job.id, call: { tool: "ask_human", input: { question: "Which one?" } } });
        await expect.poll(async () => (await jobByNumber(number)).status, { timeout: 2000 }).toBe("waiting_for_input");
      };
      await postMessage(server, owner, workspaceId, projectId, "@code-reviewer one");
      await postMessage(server, owner, workspaceId, projectId, "@code-reviewer two");
      await postMessage(server, owner, workspaceId, projectId, "@code-reviewer three");
      await postMessage(server, owner, workspaceId, projectId, "@code-reviewer four");
      expect((await jobByNumber(2)).status).toBe("queued");

      await ask(1);
      await expect.poll(async () => (await jobByNumber(2)).status, { timeout: 2000 }).toBe("assigned");
      await ask(2);
      await expect.poll(async () => (await jobByNumber(3)).status, { timeout: 2000 }).toBe("assigned");
      await ask(3);
      // Three open jobs on one slot: the fourth waits until one of them has ended, and says so.
      await expect
        .poll(async () => (await jobByNumber(4)).queueReason, { timeout: 2000 })
        .toBe("Too many jobs wait for an answer or a review. This job starts when one of them has ended.");
      expect((await jobByNumber(4)).status).toBe("queued");
      socket.send({ type: "jobStatus", jobId: (await jobByNumber(1)).id, status: "succeeded" });
      await expect.poll(async () => (await jobByNumber(4)).status, { timeout: 2000 }).toBe("assigned");
    });

    it("does not release a runner with the approval policy (approval) yet, with a clear reason", async () => {
      const { runnerId } = await hostWithRunner();
      await server.request("PATCH", `/api/workspaces/${workspaceId}/projects/${projectId}/runners/${runnerId}`, { body: { policy: "approval" }, cookie: owner });
      await postMessage(server, owner, workspaceId, projectId, "@code-reviewer approval needed");
      expect((await jobByNumber(1)).queueReason).toBe("Approval by the owner required (not supported yet).");
      expect((await jobByNumber(1)).status).toBe("queued");
    });

    it("sends the assignment again when the host reconnects", async () => {
      const host = await enrollHost(server, owner, workspaceId, "Laptop");
      const first = await connected(host);
      const runnerId = await startRunningRunner(server, owner, workspaceId, projectId, host.hostId, first);
      await postMessage(server, owner, workspaceId, projectId, "@code-reviewer after the restart");
      await first.waitFor("assignJob");
      first.close();
      await first.waitForClose();

      const second = await TestHostSocket.connect(server.baseUrl);
      sockets.push(second);
      second.send(helloFor(host, { runners: [{ runnerId, state: "running" }] }));
      await second.waitFor("welcome");
      expect((await second.waitFor("assignJob")).jobNumber).toBe(1);
    });

    it("puts jobs of a stopped runner back in the queue", async () => {
      const { runnerId, socket } = await hostWithRunner();
      const message = await postMessage(server, owner, workspaceId, projectId, "@code-reviewer gets interrupted");
      await socket.waitFor("assignJob");

      const stopped = await server.request("POST", `/api/workspaces/${workspaceId}/projects/${projectId}/runners/${runnerId}/stop`, { body: {}, cookie: owner });
      expect(stopped.status).toBe(200);
      expect(await socket.waitFor("stopRunner")).toEqual({ type: "stopRunner", runnerId });
      await expect.poll(async () => (await jobByNumber(1)).status, { timeout: 2000 }).toBe("queued");
      // The server saves the status first and posts the message right after it.
      await expect.poll(() => threadStatuses(message.id), { timeout: 2000 }).toContain("Runner no longer available (Runner stopped): job #1 will be rescheduled.");
      expect((await jobByNumber(1)).queueReason).toBe("No runner with capability claude available.");
      expect((await runnersOf(server, owner, workspaceId, projectId))[0]?.state).toBe("stopped");
    });
  });

  describe("Status reports of the host (FR-JOB-07)", () => {
    it("takes over running and succeeded, then starts the waiting job and ignores invalid transitions", async () => {
      const { socket } = await hostWithRunner();
      await postMessage(server, owner, workspaceId, projectId, "@code-reviewer one");
      await postMessage(server, owner, workspaceId, projectId, "@code-reviewer two");
      const first = await jobByNumber(1);
      expect(first.status).toBe("assigned");

      // A job that is not running yet cannot be "waiting for input".
      socket.send({ type: "jobStatus", jobId: first.id, status: "waiting_for_input" });
      socket.send({ type: "jobStatus", jobId: first.id, status: "running" });
      await expect.poll(async () => (await jobByNumber(1)).status, { timeout: 2000 }).toBe("running");
      expect((await jobByNumber(1)).startedAt).not.toBeNull();

      socket.send({ type: "jobStatus", jobId: first.id, status: "succeeded" });
      await expect.poll(async () => (await jobByNumber(1)).status, { timeout: 2000 }).toBe("succeeded");
      expect((await jobByNumber(1)).finishedAt).not.toBeNull();

      // When it finishes, the waiting job is assigned to the runner that became free.
      await expect.poll(() => assignments(socket).map((message) => message.jobNumber), { timeout: 2000 }).toEqual([1, 2]);
      expect(await threadStatuses(first.threadRootMessageId)).toEqual([
        "Job #1 assigned to the runner of Ada Admin on host Laptop.",
        "Job #1 is running.",
        "Job #1 finished successfully.",
      ]);
      expect((await jobByNumber(2)).status).toBe("assigned");

      // A status report for a foreign (unknown) job is ignored.
      socket.send({ type: "jobStatus", jobId: "00000000-0000-4000-8000-000000000000", status: "failed", error: "whatever" });
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect((await jobByNumber(2)).status).toBe("assigned");
    });

    it("reports errors with a reason in the chat", async () => {
      const { socket } = await hostWithRunner();
      const message = await postMessage(server, owner, workspaceId, projectId, "@code-reviewer fails");
      const job = await jobByNumber(1);
      socket.send({ type: "jobStatus", jobId: job.id, status: "running" });
      socket.send({ type: "jobStatus", jobId: job.id, status: "failed", error: "CLI ended with code 1" });
      await expect.poll(async () => (await jobByNumber(1)).status, { timeout: 2000 }).toBe("failed");
      expect((await jobByNumber(1)).error).toBe("CLI ended with code 1");
      // The server saves the status first and posts the message right after it.
      await expect.poll(() => threadStatuses(message.id), { timeout: 2000 }).toContain("Job #1 failed: CLI ended with code 1");
    });
  });

  describe("Archiving flows (display only)", () => {
    it("sets flowArchivedAt of the named jobs and restores them; status and queue stay unchanged", async () => {
      await postMessage(server, owner, workspaceId, projectId, "@code-reviewer first");
      await postMessage(server, owner, workspaceId, projectId, "@code-reviewer second");
      const first = await jobByNumber(1);
      const second = await jobByNumber(2);
      expect(first.flowArchivedAt).toBeNull();

      const archivePath = `${jobsPath()}/archive-flow`;
      const mia = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
      const archived = await server.request("POST", archivePath, { body: { jobIds: [first.id], archived: true }, cookie: mia.cookie });
      expect(archived.status).toBe(200);
      expect(JobListResponse.parse(archived.body).jobs.map((job) => job.id)).toEqual([first.id]);

      const after = await jobByNumber(1);
      expect(after.flowArchivedAt).not.toBeNull();
      expect(after.status).toBe(first.status);
      expect((await jobByNumber(2)).flowArchivedAt).toBeNull();

      const restored = await server.request("POST", archivePath, { body: { jobIds: [first.id, second.id], archived: false }, cookie: owner });
      expect(restored.status).toBe(200);
      expect((await jobByNumber(1)).flowArchivedAt).toBeNull();

      // The server rejects foreign job IDs and empty lists.
      expect((await server.request("POST", archivePath, { body: { jobIds: ["00000000-0000-4000-8000-000000000000"], archived: true }, cookie: owner })).status).toBe(404);
      expect((await server.request("POST", archivePath, { body: { jobIds: [], archived: true }, cookie: owner })).status).toBe(400);
    });
  });

  describe("Jobs of the workspace (\"Runs\" sidebar)", () => {
    it("lists open and recently finished jobs of all projects, the newest attempt per number, with PRs; members only", async () => {
      const second = await createProject(server, owner, workspaceId, "second");
      const template = await createTemplate(server, owner, workspaceId, teamBody({ name: "Second team", handle: "second", agents: [agentBody("writer")] }));
      await instantiate(server, owner, workspaceId, second, template.id);
      await postMessage(server, owner, workspaceId, projectId, "@code-reviewer first");
      await postMessage(server, owner, workspaceId, second, "@writer in the second project");
      await postMessage(server, owner, workspaceId, projectId, "@code-reviewer is cancelled and restarted");
      await postMessage(server, owner, workspaceId, projectId, "@code-reviewer long done");
      const first = await jobByNumber(1);
      const retried = await jobByNumber(2);
      expect((await server.request("POST", `${jobsPath()}/${retried.id}/cancel`, { body: {}, cookie: owner })).status).toBe(200);
      expect((await server.request("POST", `${jobsPath()}/${retried.id}/retry`, { body: {}, cookie: owner })).status).toBe(201);
      const old = await jobByNumber(3);
      await server.sql`UPDATE jobs SET status = 'succeeded', created_at = now() - interval '20 days', finished_at = now() - interval '10 days' WHERE id = ${old.id}`;
      await server.sql`INSERT INTO job_repositories (job_id, alias, branch, pushed, pull_request_url, pr_number, pr_state)
        VALUES (${first.id}, 'hello', 'orca/job-1', true, 'https://github.com/octocat/Hello-World/pull/67', 67, 'open')`;

      const path = `/api/workspaces/${workspaceId}/sidebar-jobs`;
      const res = await server.request("GET", path, { cookie: owner });
      expect(res.status).toBe(200);
      const list = SidebarJobListResponse.parse(res.body).jobs;
      expect(list.map((job) => [job.projectId, job.number, job.attempt]).sort()).toEqual(
        [
          [projectId, 1, 1],
          [projectId, 2, 2],
          [second, 1, 1],
        ].sort(),
      );
      expect(list.find((job) => job.id === first.id)?.pullRequests).toEqual([{ number: 67, url: "https://github.com/octocat/Hello-World/pull/67", state: "open" }]);

      // A member of another workspace does not see the jobs; the other workspace's list is empty.
      const other = await server.request("POST", "/api/workspaces", { body: { name: "Other" }, cookie: owner });
      const otherId = Job.pick({ id: true }).parse(other.body).id;
      const guest = await registerMember(server, owner, otherId, "member", "guest@example.com");
      expect((await server.request("GET", path, { cookie: guest.cookie })).status).toBe(404);
      const otherList = await server.request("GET", `/api/workspaces/${otherId}/sidebar-jobs`, { cookie: owner });
      expect(SidebarJobListResponse.parse(otherList.body).jobs).toEqual([]);
    });
  });

  describe("Cancellation (FR-JOB-08)", () => {
    it("allows the creator, the runner owner and admins; sends cancelJob to the host", async () => {
      const { socket, runnerId } = await hostWithRunner();
      const mia = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
      const bob = await registerMember(server, owner, workspaceId, "member", "bob@example.com");
      await server.request("PATCH", `/api/workspaces/${workspaceId}/projects/${projectId}/runners/${runnerId}`, { body: { policy: "everyone" }, cookie: owner });
      await postMessage(server, mia.cookie, workspaceId, projectId, "@code-reviewer from Mia");
      await postMessage(server, mia.cookie, workspaceId, projectId, "@code-reviewer second");
      const first = await jobByNumber(1);
      expect(first.status).toBe("assigned");
      expect((await jobByNumber(2)).status).toBe("queued");

      const cancelPath = (jobId: string) => `${jobsPath()}/${jobId}/cancel`;
      const cancelJobs = () => socket.messages.filter((message) => message.type === "cancelJob").map((message) => message.jobId);
      expect((await server.request("POST", cancelPath(first.id), { body: {}, cookie: bob.cookie })).status).toBe(403);

      // The creator cancels; the waiting job moves up to the runner that became free.
      const cancelled = await server.request("POST", cancelPath(first.id), { body: {}, cookie: mia.cookie });
      expect(cancelled.status).toBe(200);
      expect(Job.parse(cancelled.body).status).toBe("cancelled");
      expect(await socket.waitFor("cancelJob")).toEqual({ type: "cancelJob", jobId: first.id, runnerId });
      await expect.poll(() => assignments(socket).map((message) => message.jobNumber), { timeout: 2000 }).toEqual([1, 2]);
      expect((await server.request("POST", cancelPath(first.id), { body: {}, cookie: mia.cookie })).status).toBe(409);

      // A job in the queue can be cancelled without cancelJob; the runner owner may do that.
      await postMessage(server, mia.cookie, workspaceId, projectId, "@code-reviewer third");
      const queued = await jobByNumber(3);
      expect(queued.status).toBe("queued");
      expect(Job.parse((await server.request("POST", cancelPath(queued.id), { body: {}, cookie: owner })).body).status).toBe("cancelled");

      // An assigned job (job 2) is cancelled by the admin.
      const second = await jobByNumber(2);
      expect(Job.parse((await server.request("POST", cancelPath(second.id), { body: {}, cookie: owner })).body).status).toBe("cancelled");
      await expect.poll(() => cancelJobs(), { timeout: 2000 }).toEqual([first.id, second.id]);

      const audit = await server.sql`SELECT count(*)::int AS n FROM audit_log WHERE action = 'job.cancelled'`;
      expect(audit).toEqual([{ n: 3 }]);
    });

    it("no longer lets a job run on the host after cancellation; status reports about it have no effect", async () => {
      const { socket } = await hostWithRunner();
      await postMessage(server, owner, workspaceId, projectId, "@code-reviewer cancel");
      const job = await jobByNumber(1);
      await server.request("POST", `${jobsPath()}/${job.id}/cancel`, { body: {}, cookie: owner });
      socket.send({ type: "jobStatus", jobId: job.id, status: "running" });
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect((await jobByNumber(1)).status).toBe("cancelled");
    });
  });

  describe("Query", () => {
    it("shows runner, host and owner of a job and hides jobs from strangers", async () => {
      await hostWithRunner("Workshop");
      const message = await postMessage(server, owner, workspaceId, projectId, "@code-reviewer show me");
      const jobId = String(message.jobId);
      const detail = await server.request("GET", `${jobsPath()}/${jobId}`, { cookie: owner });
      expect(Job.parse(detail.body)).toMatchObject({ status: "assigned", hostName: "Workshop", runnerOwnerName: "Ada Admin", createdByName: "Ada Admin" });

      const other = await server.request("POST", "/api/workspaces", { body: { name: "Other" }, cookie: owner });
      const stranger = await registerMember(server, owner, idOf(other.body), "member", "stranger@example.com");
      expect((await server.request("GET", jobsPath(), { cookie: stranger.cookie })).status).toBe(404);
      expect((await server.request("GET", `${jobsPath()}/${jobId}`, { cookie: stranger.cookie })).status).toBe(404);
      const mia = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
      expect((await server.request("GET", `${jobsPath()}/${jobId}`, { cookie: mia.cookie })).status).toBe(200);
      expect((await server.request("GET", `${jobsPath()}/00000000-0000-4000-8000-000000000000`, { cookie: owner })).status).toBe(404);
    });
  });

  describe("Permissions and CLI choice (step 7a)", () => {
    it("sends the agent's capability and permissions with assignJob", async () => {
      const template = await createTemplate(
        server,
        owner,
        workspaceId,
        teamBody({ name: "Maintenance", handle: "maintenance", agents: [agentBody("maintainer", "claude", { permissions: { mode: "edit_and_run", allowedCommands: ["pnpm test"] } })] }),
      );
      await instantiate(server, owner, workspaceId, projectId, template.id);
      const { socket } = await hostWithRunner();
      await postMessage(server, owner, workspaceId, projectId, "@maintainer clean up");

      const sent = await socket.waitFor("assignJob");
      expect(sent).toMatchObject({ capability: "claude", permissions: { mode: "edit_and_run", allowedCommands: ["pnpm test"] } });
    });

    it("sends the agent's model with assignJob and shows it on the job; without a model the field is missing", async () => {
      const template = await createTemplate(
        server,
        owner,
        workspaceId,
        teamBody({ name: "Models", handle: "models", agents: [agentBody("fast", "claude", { model: " haiku ", effort: "low" })] }),
      );
      expect(template.agents[0]?.model).toBe("haiku");
      await instantiate(server, owner, workspaceId, projectId, template.id);
      const { socket } = await hostWithRunner();
      await postMessage(server, owner, workspaceId, projectId, "@fast quick check");

      const sent = await socket.waitFor("assignJob");
      expect(sent.model).toBe("haiku");
      expect(sent.effort).toBe("low");
      const listed = JobListResponse.parse((await server.request("GET", `/api/workspaces/${workspaceId}/projects/${projectId}/jobs`, { cookie: owner })).body);
      expect(listed.jobs.find((job) => job.id === sent.jobId)?.model).toBe("haiku");

      socket.send({ type: "jobStatus", jobId: sent.jobId, status: "running" });
      socket.send({ type: "jobStatus", jobId: sent.jobId, status: "succeeded" });
      await postMessage(server, owner, workspaceId, projectId, "@code-reviewer without model");
      await expect.poll(() => assignments(socket).length, { timeout: 2000 }).toBe(2);
      expect(assignments(socket)[1]).not.toHaveProperty("model");
      expect(assignments(socket)[1]).not.toHaveProperty("effort");
    });

    it("fixes the agent's mode on the job at the time of the task; later changes have no effect", async () => {
      const { socket } = await hostWithRunner();
      await postMessage(server, owner, workspaceId, projectId, "@code-reviewer first round");
      await socket.waitFor("assignJob");
      expect(assignments(socket).map((message) => message.permissions.mode)).toEqual(["edit"]);

      const teams = ProjectTeamListResponse.parse((await server.request("GET", `/api/workspaces/${workspaceId}/projects/${projectId}/teams`, { cookie: owner })).body).teams;
      const team = teams[0];
      const agent = team?.agents[0];
      const changed = await server.request("PUT", `/api/workspaces/${workspaceId}/projects/${projectId}/teams/${team?.id ?? ""}`, {
        body: teamBody({ agents: [{ id: agent?.id, ...agentBody("code-reviewer", "claude", { permissions: { mode: "read_only", allowedCommands: [] } }) }] }),
        cookie: owner,
      });
      expect(changed.status).toBe(200);

      // The runner has only one slot: the first job must be finished before the second is assigned.
      const firstJobId = assignments(socket)[0]?.jobId ?? "";
      socket.send({ type: "jobStatus", jobId: firstJobId, status: "running" });
      socket.send({ type: "jobStatus", jobId: firstJobId, status: "succeeded" });
      await postMessage(server, owner, workspaceId, projectId, "@code-reviewer second round");
      await expect.poll(() => assignments(socket).length, { timeout: 2000 }).toBe(2);
      expect(assignments(socket).map((message) => message.permissions.mode)).toEqual(["edit", "read_only"]);
    });

    it("sends a Codex agent only to hosts with the codex capability; otherwise it stays in the queue with a reason", async () => {
      const template = await createTemplate(server, owner, workspaceId, teamBody({ name: "Graphics", handle: "graphics", agents: [agentBody("sprite", "codex")] }));
      await instantiate(server, owner, workspaceId, projectId, template.id);
      const { socket: claudeSocket } = await hostWithRunner();
      const message = await postMessage(server, owner, workspaceId, projectId, "@sprite a sprite");

      expect((await jobByNumber(1)).queueReason).toBe("No runner with capability codex available.");
      expect(assignments(claudeSocket)).toHaveLength(0);
      expect(await threadStatuses(message.id)).toEqual(["Job #1 is waiting: No runner with capability codex available."]);

      const host = await enrollHost(server, owner, workspaceId, "Codex machine");
      const codexSocket = await TestHostSocket.connect(server.baseUrl);
      sockets.push(codexSocket);
      codexSocket.send(helloFor(host, { capabilities: [{ name: "codex" }] }));
      await codexSocket.waitFor("welcome");
      await startRunningRunner(server, owner, workspaceId, projectId, host.hostId, codexSocket);

      const sent = await codexSocket.waitFor("assignJob");
      expect(sent).toMatchObject({ jobNumber: 1, capability: "codex", permissions: { mode: "edit", allowedCommands: [] } });
      expect(assignments(claudeSocket)).toHaveLength(0);
    });
  });
});
