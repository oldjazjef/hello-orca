import { type AgentOutcome, type AgentRequestMessage, type AgentResponseMessage, type AgentToolCall, type AssignJobMessage, ChangeSet, type ChatMessage, JobDetail, type MergeChangeSetMessage, MergeSettings, type RefreshChangeSetMessage, type ServerToHostMessage } from "@orca/protocol";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { connectHost, enrollHost, TestHostSocket, type EnrolledHost } from "./host-client.js";
import { databaseUrl, registerMember, setupAdmin, startServer, type TestServer } from "./helpers.js";
import { agentBody, createProject, createTemplate, idOf, instantiate, listMessages, postMessage, startRunningRunner, teamBody } from "./work-helpers.js";

process.env["ORCA_LOGIN_RATE_LIMIT"] = "1000";
// Fast tick for the auto-merge watcher (default 30 s); without auto-merge it only re-queries unknown mergeability.
process.env["ORCA_AUTO_MERGE_INTERVAL_MS"] = "200";

const AuditRow = z.object({ entries: z.array(z.object({ action: z.string(), target: z.record(z.string(), z.union([z.string(), z.number(), z.null()])) })) });
const sha = "b".repeat(40);

describe.skipIf(databaseUrl === undefined)("Change sets: approval, merge and PR state (FR-MERGE-01..05, with Postgres)", () => {
  let server: TestServer;
  let owner: string;
  let workspaceId: string;
  let projectId: string;
  let host: EnrolledHost;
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
    // Second repository: the merge order then has two links.
    await server.request("POST", `/api/workspaces/${workspaceId}/projects/${projectId}/repositories`, {
      body: { url: "https://github.com/octocat/Spoon-Knife.git", alias: "assets", defaultBranch: "main" },
      cookie: owner,
    });
    const template = await createTemplate(server, owner, workspaceId, teamBody({ agents: [agentBody("code-reviewer")] }));
    await instantiate(server, owner, workspaceId, projectId, template.id);
    host = await enrollHost(server, owner, workspaceId, "Laptop");
    socket = await connectHost(server, host);
    sockets.push(socket);
    await startRunningRunner(server, owner, workspaceId, projectId, host.hostId, socket);
  });

  const projectPath = () => `/api/workspaces/${workspaceId}/projects/${projectId}`;

  /** Creates a job, waits for the assignment and returns the job ID and thread root. */
  async function assignedJob(cookie = owner, body = "@code-reviewer build the function"): Promise<{ jobId: string; threadId: string }> {
    const message: ChatMessage = await postMessage(server, cookie, workspaceId, projectId, body);
    const assigned = await socket.waitFor("assignJob", 3000);
    expect(assigned.jobId).toBe(String(message.jobId));
    return { jobId: assigned.jobId, threadId: message.id };
  }

  /** Reports a successful job with PRs in `hello` and `assets` (change set). */
  function reportResult(jobId: string): void {
    socket.send({
      type: "jobResult",
      jobId,
      status: "succeeded",
      summary: "Done.",
      repositories: [
        { alias: "hello", branch: "orca/job-1", pushed: true, commitCount: 1, pullRequestUrl: "https://github.com/octocat/Hello-World/pull/7" },
        { alias: "assets", branch: "orca/job-1", pushed: true, commitCount: 2, pullRequestUrl: "https://github.com/octocat/Spoon-Knife/pull/8" },
      ],
    });
  }

  /** All messages of a type received so far. */
  function messagesOf<T extends ServerToHostMessage["type"]>(type: T): Extract<ServerToHostMessage, { type: T }>[] {
    return socket.messages.filter((message): message is Extract<ServerToHostMessage, { type: T }> => message.type === type);
  }

  /** Waits for a message of the type that arrived after the first `before` (for repeated requests). */
  async function nextOf<T extends ServerToHostMessage["type"]>(type: T, before: number): Promise<Extract<ServerToHostMessage, { type: T }>> {
    await expect.poll(() => messagesOf(type).length, { timeout: 3000 }).toBeGreaterThan(before);
    const message = messagesOf(type)[before];
    if (message === undefined) {
      throw new Error(`No message ${type}.`);
    }
    return message;
  }

  /** The host answers `refreshChangeSet` with the desired PR state. */
  async function answerRefresh(
    jobId: string,
    changeSetId: string,
    states: { alias: string; prState: "open" | "conflict"; mergeable: boolean; checks?: "none" | "pending" | "passing" | "failing" }[],
  ): Promise<void> {
    const refresh = await socket.waitFor("refreshChangeSet", 3000);
    expect(refresh.jobId).toBe(jobId);
    socket.send({ type: "prStatus", jobId, changeSetId: refresh.changeSetId, repositories: states });
  }

  async function detailOf(jobId: string): Promise<JobDetail> {
    const res = await server.request("GET", `${projectPath()}/jobs/${jobId}`, { cookie: owner });
    expect(res.status).toBe(200);
    return JobDetail.parse(res.body);
  }

  /** A job with a change set whose PRs the host reported as open and mergeable. */
  async function readyChangeSet(): Promise<{ jobId: string; threadId: string; changeSetId: string }> {
    const { jobId, threadId } = await assignedJob();
    reportResult(jobId);
    await answerRefresh(jobId, await changeSetIdOf(jobId), [
      { alias: "assets", prState: "open", mergeable: true },
      { alias: "hello", prState: "open", mergeable: true },
    ]);
    await expect.poll(async () => (await detailOf(jobId)).repositories.every((row) => row.mergeable === true), { timeout: 2000 }).toBe(true);
    return { jobId, threadId, changeSetId: await changeSetIdOf(jobId) };
  }

  /** The ID of the change set; waits until the server created it after the result. */
  async function changeSetIdOf(jobId: string): Promise<string> {
    const found = async (): Promise<string | undefined> => z.array(z.object({ id: z.uuid() })).parse(await server.sql`SELECT id FROM change_sets WHERE job_id = ${jobId}`)[0]?.id;
    let id: string | undefined;
    await expect.poll(async () => {
      id = await found();
      return id !== undefined;
    }, { timeout: 3000 }).toBe(true);
    if (id === undefined) {
      throw new Error("No change set.");
    }
    return id;
  }

  async function approve(jobId: string, cookie = owner): Promise<{ status: number; body: unknown }> {
    return server.request("POST", `${projectPath()}/jobs/${jobId}/change-set/approve-and-merge`, { cookie, body: {} });
  }

  describe("Creating and PR state (FR-MERGE-01/02, FR-CHAT-06)", () => {
    it("creates the change set from the result, queries the PR state and notifies the creator", async () => {
      const { jobId, threadId } = await assignedJob();
      reportResult(jobId);
      const changeSetId = await changeSetIdOf(jobId);
      await answerRefresh(jobId, changeSetId, [
        { alias: "assets", prState: "open", mergeable: true },
        { alias: "hello", prState: "open", mergeable: true },
      ]);

      await expect.poll(async () => (await detailOf(jobId)).repositories.every((row) => row.mergeable === true), { timeout: 2000 }).toBe(true);
      const detail = await detailOf(jobId);
      expect(detail.changeSet).toMatchObject({ id: changeSetId, status: "open", mergeableByOrca: true, canApprove: true, canResolveConflicts: true, approvedByName: null });
      expect(detail.repositories.find((row) => row.alias === "hello")).toMatchObject({ prNumber: 7, prState: "open", mergeable: true });

      // The state is "ready for approval": the coordinator takes over (approval run) and announces this in the job's thread
      // (a sub-task of the work) with a mention of the creator; its recommendation then appears directly below.
      await expect
        .poll(async () => (await listMessages(server, owner, workspaceId, projectId, `?threadId=${threadId}`)).messages.some((message) => message.body.includes("is ready for approval")), { timeout: 2000 })
        .toBe(true);
      const main = await listMessages(server, owner, workspaceId, projectId, `?threadId=${threadId}`);
      const ready = main.messages.find((message) => message.body.includes("is ready for approval"));
      expect(ready?.threadId).toBe(threadId);
      expect(ready?.body).toContain("Change set #1 from code-reviewer is ready for approval");
      expect(ready?.kind).toBe("agent");
      expect(ready?.mentions.map((mention) => mention.kind)).toEqual(["user"]);
      expect(ready?.body.startsWith("@ada-admin")).toBe(true);
      expect(threadId).not.toBe(ready?.id);
      const reviews = z
        .array(z.object({ number: z.number(), coordinator: z.boolean(), instruction: z.string() }))
        .parse(await server.sql`SELECT number, coordinator, instruction FROM jobs WHERE reviews_job_id = ${jobId}`);
      expect(reviews).toHaveLength(1);
      expect(reviews[0]?.coordinator).toBe(true);
      expect(reviews[0]?.instruction).toContain("You may not merge #1 on your own");
      expect(ready?.jobId).not.toBeNull();
      const view = await detailOf(jobId);
      expect(view.changeSet?.autoMergeNote).toContain("The coordinator is checking the approval");
    });

    it("waits for running checks, then asks the creator without a coordinator run; \"yes\" in the thread goes to the coordinator", async () => {
      const { jobId, threadId } = await assignedJob();
      reportResult(jobId);
      const first = await socket.waitFor("refreshChangeSet", 3000);
      const report = (changeSetId: string, checks: "pending" | "passing"): void => {
        socket.send({
          type: "prStatus",
          jobId,
          changeSetId,
          repositories: [
            { alias: "assets", prState: "open", mergeable: true, checks },
            { alias: "hello", prState: "open", mergeable: true, checks },
          ],
        });
      };
      const texts = async (): Promise<string[]> => (await listMessages(server, owner, workspaceId, projectId, `?threadId=${threadId}`)).messages.map((message) => message.body);
      const before = messagesOf("refreshChangeSet").length;
      report(first.changeSetId, "pending");
      // hello-orca asks again by itself; until the checks are done nobody is asked.
      const again = await nextOf("refreshChangeSet", before);
      expect((await texts()).some((text) => text.includes("is ready for approval"))).toBe(false);
      expect((await detailOf(jobId)).pendingDecision).toBeNull();

      report(again.changeSetId, "passing");
      const question = '@ada-admin Change set #1 is ready for approval: no conflict, checks are green. Click "Approve and merge" or reply with yes.';
      await expect.poll(texts, { timeout: 3000 }).toContain(question);
      await expect.poll(async () => (await detailOf(jobId)).pendingDecision, { timeout: 3000 }).toBe("approval");
      report(again.changeSetId, "passing");
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect((await texts()).filter((text) => text === question)).toHaveLength(1);
      expect(await server.sql`SELECT id FROM jobs WHERE reviews_job_id = ${jobId}`).toHaveLength(0);

      const reply = await server.request("POST", `${projectPath()}/messages`, { cookie: owner, body: { body: "Ja, bitte mergen", threadId } });
      expect(reply.status).toBe(201);
      const instructions = async (): Promise<string[]> => (await server.sql<{ instruction: string }[]>`SELECT instruction FROM jobs WHERE project_id = ${projectId} AND coordinator`).map((row) => row.instruction);
      await expect.poll(async () => (await instructions()).some((text) => text.startsWith("Change set #1 is open and waits for approval; the message approves it.")), { timeout: 3000 }).toBe(true);
      expect(await server.sql`SELECT id FROM jobs WHERE continues_job_id = ${jobId}`).toHaveLength(0);
    });

    it("re-queries by itself while GitHub does not know the mergeability yet, then starts the approval and stops querying", async () => {
      const { jobId } = await assignedJob();
      reportResult(jobId);
      const first = await socket.waitFor("refreshChangeSet", 3000);
      // GitHub is still computing: the host reports open pull requests with unknown mergeability.
      socket.send({
        type: "prStatus",
        jobId,
        changeSetId: first.changeSetId,
        repositories: [
          { alias: "assets", prState: "open", mergeable: null },
          { alias: "hello", prState: "open", mergeable: null },
        ],
      });
      const reviews = async (): Promise<number> => (await server.sql`SELECT id FROM jobs WHERE reviews_job_id = ${jobId}`).length;
      const before = messagesOf("refreshChangeSet").length;
      const again = await nextOf("refreshChangeSet", before);
      expect(again.jobId).toBe(jobId);
      expect(await reviews()).toBe(0);
      socket.send({
        type: "prStatus",
        jobId,
        changeSetId: again.changeSetId,
        repositories: [
          { alias: "assets", prState: "open", mergeable: true },
          { alias: "hello", prState: "open", mergeable: true },
        ],
      });
      await expect.poll(reviews, { timeout: 3000 }).toBe(1);
      const settled = messagesOf("refreshChangeSet").length;
      await new Promise((resolve) => setTimeout(resolve, 600));
      expect(messagesOf("refreshChangeSet").length).toBe(settled);
      expect(await reviews()).toBe(1);
    });

    it("a reply in the thread and the start of the approval at the same moment do not deadlock", async () => {
      const { jobId, threadId } = await assignedJob();
      reportResult(jobId);
      await changeSetIdOf(jobId);
      const waitingForLock = async (): Promise<number> =>
        z.array(z.object({ count: z.number() })).parse(await server.sql`SELECT count(*)::int AS count FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`)[0]?.count ?? 0;

      // Holding the project's row stops both transactions at the job counter: first the reply, then the approval, which
      // already holds the job's row that the reply's continuation refers to.
      let reply: Promise<{ status: number }> | undefined;
      await server.sql.begin(async (tx) => {
        await tx`UPDATE projects SET job_counter = job_counter WHERE id = ${projectId}`;
        reply = server.request("POST", `${projectPath()}/messages`, { cookie: owner, body: { body: "Yes, add the title", threadId } });
        await expect.poll(waitingForLock, { timeout: 3000 }).toBe(1);
        await answerRefresh(jobId, await changeSetIdOf(jobId), [
          { alias: "assets", prState: "open", mergeable: true, checks: "none" },
          { alias: "hello", prState: "open", mergeable: true, checks: "none" },
        ]);
        await expect.poll(waitingForLock, { timeout: 3000 }).toBe(2);
      });

      expect((await reply)?.status).toBe(201);
      // Which of the two gets the lock first is up to PostgreSQL; both jobs must exist.
      const created = async (): Promise<unknown> =>
        server.sql`SELECT continues_job_id, reviews_job_id FROM jobs WHERE id <> ${jobId} ORDER BY continues_job_id NULLS LAST`;
      await expect.poll(created, { timeout: 3000 }).toEqual([
        { continues_job_id: jobId, reviews_job_id: null },
        { continues_job_id: null, reviews_job_id: jobId },
      ]);
    });

    it("does not re-query unknown mergeability while the plan of the job is still running", async () => {
      const { jobId } = await assignedJob();
      const [plan] = z.array(z.object({ id: z.uuid() })).parse(
        await server.sql`INSERT INTO plans (project_id, coordinator_job_id, status, summary) VALUES (${projectId}, ${jobId}, 'executing', 'Test') RETURNING id`,
      );
      const planId = String(plan?.id);
      await server.sql`INSERT INTO plan_tasks (plan_id, key, target, instruction, position, job_id) VALUES (${planId}, 'a', 'code-reviewer', 'x', 0, ${jobId})`;
      await server.sql`INSERT INTO plan_tasks (plan_id, key, target, instruction, depends_on, position) VALUES (${planId}, 'b', 'code-reviewer', 'y', '["a"]'::jsonb, 1)`;
      reportResult(jobId);
      await socket.waitFor("refreshChangeSet", 3000);
      const before = messagesOf("refreshChangeSet").length;
      await new Promise((resolve) => setTimeout(resolve, 600));
      expect(messagesOf("refreshChangeSet").length).toBe(before);
      await server.sql`UPDATE plans SET status = 'done' WHERE id = ${planId}`;
      expect((await nextOf("refreshChangeSet", before)).jobId).toBe(jobId);
    });

    it("replaces the open change set of an earlier job that pushed to the same PR", async () => {
      const first = await assignedJob();
      reportResult(first.jobId);
      await changeSetIdOf(first.jobId);
      const message = await postMessage(server, owner, workspaceId, projectId, "@code-reviewer check again");
      const assigned = await nextOf("assignJob", 1);
      const second = { jobId: assigned.jobId };
      expect(second.jobId).toBe(String(message.jobId));
      reportResult(second.jobId);
      await changeSetIdOf(second.jobId);
      await expect.poll(async () => (await detailOf(first.jobId)).changeSet, { timeout: 2000 }).toBeNull();
      expect((await detailOf(second.jobId)).changeSet?.status).toBe("open");
    });

    it("does not report a job without a PR as a change set", async () => {
      const { jobId } = await assignedJob();
      socket.send({ type: "jobResult", jobId, status: "succeeded", repositories: [{ alias: "hello", branch: "orca/job-1", pushed: false, commitCount: 0 }] });
      await expect.poll(async () => (await detailOf(jobId)).status, { timeout: 2000 }).toBe("succeeded");
      expect((await detailOf(jobId)).changeSet).toBeNull();
    });
  });

  describe("Approval and merge (FR-MERGE-03/04)", () => {
    it("does not let a member without members_may_merge approve, but with the setting their own job", async () => {
      const member = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
      // The owner's runner by default only takes their jobs (policy "own_only"); we open it for a member.
      const runnerRows = await server.sql<{ id: string }[]>`SELECT id FROM runners WHERE project_id = ${projectId}`;
      const runnerId = runnerRows[0]?.id;
      await server.request("PATCH", `${projectPath()}/runners/${String(runnerId)}`, { cookie: owner, body: { policy: "everyone" } });
      const { jobId } = await assignedJob(member.cookie, "@code-reviewer check this");
      reportResult(jobId);
      await answerRefresh(jobId, await changeSetIdOf(jobId), [
        { alias: "assets", prState: "open", mergeable: true },
        { alias: "hello", prState: "open", mergeable: true },
      ]);
      await expect.poll(async () => (await detailOf(jobId)).changeSet?.status, { timeout: 2000 }).toBe("open");

      const denied = await approve(jobId, member.cookie);
      expect(denied.status).toBe(403);
      const memberView = await server.request("GET", `${projectPath()}/jobs/${jobId}`, { cookie: member.cookie });
      expect(JobDetail.parse(memberView.body).changeSet?.canApprove).toBe(false);

      const settings = await server.request("PUT", `${projectPath()}/merge-settings`, {
        cookie: owner,
        body: { mergeOrder: [], mergeMethod: "squash", membersMayMerge: true, autoMerge: false },
      });
      expect(MergeSettings.parse(settings.body).membersMayMerge).toBe(true);

      const allowed = await approve(jobId, member.cookie);
      expect(allowed.status).toBe(200);
      expect(ChangeSet.parse(allowed.body).status).toBe("merging");
      await socket.waitFor("mergeChangeSet", 3000);
    });

    it("denies members the approval of foreign jobs, even with members_may_merge", async () => {
      const member = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
      await server.request("PUT", `${projectPath()}/merge-settings`, { cookie: owner, body: { mergeOrder: [], mergeMethod: "squash", membersMayMerge: true, autoMerge: false } });
      const { jobId } = await readyChangeSet();
      expect((await approve(jobId, member.cookie)).status).toBe(403);
    });

    it("answers with 409 and the runner owner's name if the host is offline", async () => {
      const { jobId } = await readyChangeSet();
      await server.sql`UPDATE hosts SET status = 'offline' WHERE id = ${host.hostId}`;
      const res = await approve(jobId);
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ message: "The runner of Ada Admin is offline." });
    });

    it("merges via the owner's new runner if the job's runner was replaced after a restart", async () => {
      const { jobId, changeSetId } = await readyChangeSet();
      const [old] = z.array(z.object({ runner_id: z.uuid() })).parse(await server.sql`SELECT runner_id FROM jobs WHERE id = ${jobId}`);
      await server.sql`UPDATE runners SET state = 'stopped', stopped_at = now() WHERE id = ${String(old?.runner_id)}`;
      expect((await approve(jobId)).status).toBe(409);
      const [fresh] = z.array(z.object({ id: z.uuid() })).parse(
        await server.sql`INSERT INTO runners (project_id, host_id, owner_user_id, policy, state) SELECT project_id, host_id, owner_user_id, policy, 'running' FROM runners WHERE id = ${String(old?.runner_id)} RETURNING id`,
      );
      expect((await approve(jobId)).status).toBe(200);
      expect(await socket.waitFor("mergeChangeSet", 3000)).toMatchObject({ jobId, changeSetId, runnerId: fresh?.id });
    });

    it("sends mergeChangeSet in the project's merge order and stores the position", async () => {
      await server.request("PUT", `${projectPath()}/merge-settings`, {
        cookie: owner,
        body: { mergeOrder: ["assets", "hello"], mergeMethod: "rebase", membersMayMerge: false, autoMerge: false },
      });
      const { jobId, changeSetId } = await readyChangeSet();
      const res = await approve(jobId);
      expect(res.status).toBe(200);
      expect(ChangeSet.parse(res.body)).toMatchObject({ status: "merging", approvedByName: "Ada Admin", mergeMethod: "rebase" });

      const message: MergeChangeSetMessage = await socket.waitFor("mergeChangeSet", 3000);
      expect(message.changeSetId).toBe(changeSetId);
      expect(message.method).toBe("rebase");
      expect(message.repositories.map((row) => [row.alias, row.prNumber, row.mergeOrder])).toEqual([
        ["assets", 8, 0],
        ["hello", 7, 1],
      ]);
      const positions = z.array(z.object({ alias: z.string(), merge_order: z.number() })).parse(await server.sql`SELECT alias, merge_order FROM job_repositories WHERE job_id = ${jobId} ORDER BY alias`);
      expect(positions).toEqual([
        { alias: "assets", merge_order: 0 },
        { alias: "hello", merge_order: 1 },
      ]);
    });

    it("processes mergeResult \"merged\": rows, thread, audit and status", async () => {
      const { jobId, threadId } = await readyChangeSet();
      expect((await approve(jobId)).status).toBe(200);
      await socket.waitFor("mergeChangeSet", 3000);
      socket.send({
        type: "mergeResult",
        jobId,
        changeSetId: await changeSetIdOf(jobId),
        status: "merged",
        repositories: [
          { alias: "assets", prState: "merged", mergeable: null, mergeCommitSha: sha },
          { alias: "hello", prState: "merged", mergeable: null, mergeCommitSha: sha },
        ],
      });

      await expect.poll(async () => (await detailOf(jobId)).changeSet?.status, { timeout: 2000 }).toBe("merged");
      const detail = await detailOf(jobId);
      expect(detail.changeSet?.mergedAt).not.toBeNull();
      expect(detail.repositories.every((row) => row.prState === "merged" && row.mergeCommitSha === sha)).toBe(true);

      // The messages are written after the status, so the status alone does not mean they are there yet.
      const bodies = async (): Promise<string[]> => (await listMessages(server, owner, workspaceId, projectId, `?threadId=${threadId}`)).messages.map((message) => message.body);
      await expect.poll(bodies, { timeout: 2000 }).toContain("Change set #1: fully merged.");
      expect((await bodies()).some((body) => body.includes("Merge \"hello\": merged"))).toBe(true);

      const audit = AuditRow.parse((await server.request("GET", `/api/workspaces/${workspaceId}/audit`, { cookie: owner })).body);
      expect(audit.entries.map((entry) => entry.action)).toEqual(expect.arrayContaining(["change_set.approved", "change_set.merged"]));
      const merged = audit.entries.find((entry) => entry.action === "change_set.merged");
      expect(merged?.target).toMatchObject({ jobId, number: 1 });
    });

    it("reports partially_merged with details and logs the error as a merge failure", async () => {
      const { jobId, threadId } = await readyChangeSet();
      expect((await approve(jobId)).status).toBe(200);
      await socket.waitFor("mergeChangeSet", 3000);
      socket.send({
        type: "mergeResult",
        jobId,
        changeSetId: await changeSetIdOf(jobId),
        status: "partially_merged",
        error: "Merge of \"hello\" failed: Branch protection",
        repositories: [
          { alias: "assets", prState: "merged", mergeable: null, mergeCommitSha: sha },
          { alias: "hello", prState: "open", mergeable: true, error: "Merge of \"hello\" failed: Branch protection" },
        ],
      });
      await expect.poll(async () => (await detailOf(jobId)).changeSet?.status, { timeout: 2000 }).toBe("partially_merged");
      const detail = await detailOf(jobId);
      expect(detail.changeSet?.error).toContain("Branch protection");
      expect(detail.repositories.find((row) => row.alias === "hello")?.mergeError).toContain("Branch protection");

      const thread = await listMessages(server, owner, workspaceId, projectId, `?threadId=${threadId}`);
      expect(thread.messages.some((message) => message.body.includes("partly merged"))).toBe(true);
      const audit = AuditRow.parse((await server.request("GET", `/api/workspaces/${workspaceId}/audit`, { cookie: owner })).body);
      expect(audit.entries.some((entry) => entry.action === "change_set.merge_failed")).toBe(true);
    });

    it("allows no second merge as long as one is running", async () => {
      const { jobId } = await readyChangeSet();
      expect((await approve(jobId)).status).toBe(200);
      const again = await approve(jobId);
      expect(again.status).toBe(409);
    });
  });

  describe("Refreshing and conflict job (FR-CHAT-06, FR-MERGE-05)", () => {
    it("refreshes the state on request and sets the state conflict", async () => {
      const { jobId } = await readyChangeSet();
      const before = messagesOf("refreshChangeSet").length;
      const res = await server.request("POST", `${projectPath()}/jobs/${jobId}/change-set/refresh`, { cookie: owner, body: {} });
      expect(res.status).toBe(200);
      const refresh: RefreshChangeSetMessage = await nextOf("refreshChangeSet", before);
      socket.send({
        type: "prStatus",
        jobId,
        changeSetId: refresh.changeSetId,
        repositories: [
          { alias: "assets", prState: "open", mergeable: true },
          { alias: "hello", prState: "conflict", mergeable: false },
        ],
      });
      await expect.poll(async () => (await detailOf(jobId)).changeSet?.status, { timeout: 2000 }).toBe("conflict");
      expect((await detailOf(jobId)).changeSet?.canResolveConflicts).toBe(true);
    });

    it("starts a conflict job on the job's existing branch", async () => {
      const { jobId } = await readyChangeSet();
      const before = messagesOf("refreshChangeSet").length;
      await server.request("POST", `${projectPath()}/jobs/${jobId}/change-set/refresh`, { cookie: owner, body: {} });
      const refresh = await nextOf("refreshChangeSet", before);
      socket.send({ type: "prStatus", jobId, changeSetId: refresh.changeSetId, repositories: [{ alias: "hello", prState: "conflict", mergeable: false }] });
      await expect.poll(async () => (await detailOf(jobId)).changeSet?.status, { timeout: 2000 }).toBe("conflict");

      const assignedBefore = messagesOf("assignJob").length;
      const res = await server.request("POST", `${projectPath()}/jobs/${jobId}/change-set/conflict-job`, { cookie: owner, body: {} });
      expect(res.status).toBe(201);
      const followUpId = idOf(res.body);
      const assigned: AssignJobMessage = await nextOf("assignJob", assignedBefore);
      expect(assigned.jobId).toBe(followUpId);
      expect(assigned.existingBranch).toBe(true);
      expect(assigned.branch).toBe("orca/job-1");
      expect(assigned.prompt.instruction).toContain("origin/master");
      expect(assigned.repositories.map((row) => row.alias).sort()).toEqual(["assets", "hello"]);
    });

    it("requires a conflict for the conflict job", async () => {
      const { jobId } = await readyChangeSet();
      const res = await server.request("POST", `${projectPath()}/jobs/${jobId}/change-set/conflict-job`, { cookie: owner, body: {} });
      expect(res.status).toBe(409);
    });
  });

  describe("Auto-merge (project setting autoMerge)", () => {
    async function setAutoMerge(autoMerge: boolean): Promise<void> {
      const res = await server.request("PUT", `${projectPath()}/merge-settings`, {
        cookie: owner,
        body: { mergeOrder: [], mergeMethod: "squash", membersMayMerge: false, autoMerge },
      });
      expect(res.status).toBe(200);
      expect(MergeSettings.parse(res.body).autoMerge).toBe(autoMerge);
    }

    /** A job with a change set; the host has not yet been asked for the PR state. */
    async function jobWithChangeSet(): Promise<{ jobId: string; threadId: string; changeSetId: string; refresh: RefreshChangeSetMessage }> {
      const { jobId, threadId } = await assignedJob();
      reportResult(jobId);
      const refresh = await socket.waitFor("refreshChangeSet", 3000);
      return { jobId, threadId, changeSetId: refresh.changeSetId, refresh };
    }

    function sendStatus(jobId: string, changeSetId: string, repositories: { alias: string; prState: "open" | "conflict"; mergeable: boolean; checks?: "none" | "pending" | "passing" | "failing" }[]): void {
      socket.send({ type: "prStatus", jobId, changeSetId, repositories });
    }

    const both = (checks: "none" | "pending" | "passing" | "failing", mergeable = true) => [
      { alias: "assets", prState: "open" as const, mergeable, checks },
      { alias: "hello", prState: "open" as const, mergeable, checks },
    ];

    /** Notices of the work: the main channel and the threads of its entries (sub-tasks and notices live there). */
    async function workTexts(): Promise<string[]> {
      const main = (await listMessages(server, owner, workspaceId, projectId)).messages;
      const threads = await Promise.all(main.map(async (root) => (await listMessages(server, owner, workspaceId, projectId, `?threadId=${root.id}`)).messages));
      const byId = new Map([...main, ...threads.flat()].map((message) => [message.id, message]));
      return [...byId.values()].filter((message) => message.kind === "system" || message.kind === "agent").map((message) => message.body);
    }

    async function threadTexts(threadId: string): Promise<string[]> {
      return (await listMessages(server, owner, workspaceId, projectId, `?threadId=${threadId}`)).messages.map((message) => message.body);
    }

    it("stores the setting; default is off", async () => {
      const read = await server.request("GET", `${projectPath()}/merge-settings`, { cookie: owner });
      expect(MergeSettings.parse(read.body).autoMerge).toBe(false);
      await setAutoMerge(true);
      expect(MergeSettings.parse((await server.request("GET", `${projectPath()}/merge-settings`, { cookie: owner })).body).autoMerge).toBe(true);
    });

    it("merges a mergeable change set with green checks without approval; the thread names the auto-merge", async () => {
      await setAutoMerge(true);
      const { jobId, threadId, changeSetId } = await jobWithChangeSet();
      sendStatus(jobId, changeSetId, both("passing"));

      const merge: MergeChangeSetMessage = await socket.waitFor("mergeChangeSet", 3000);
      expect(merge).toMatchObject({ jobId, changeSetId, method: "squash" });
      expect(merge.repositories.map((row) => row.alias)).toEqual(["assets", "hello"]);
      const rows = z.array(z.object({ status: z.string(), approved_by: z.string().nullable() })).parse(await server.sql`SELECT status, approved_by FROM change_sets WHERE id = ${changeSetId}`);
      expect(rows).toEqual([{ status: "merging", approved_by: null }]);
      expect(await threadTexts(threadId)).toContain("Change set #1 is merged automatically (project setting). Merge method: squash.");
      // Without a human no "ready for approval" notification in the main channel.
      expect((await workTexts()).some((text) => text.includes("ready for approval"))).toBe(false);

      socket.send({
        type: "mergeResult",
        jobId,
        changeSetId,
        status: "merged",
        repositories: [
          { alias: "assets", prState: "merged", mergeCommitSha: sha },
          { alias: "hello", prState: "merged", mergeCommitSha: sha },
        ],
      });
      await expect.poll(async () => (await detailOf(jobId)).changeSet?.status, { timeout: 3000 }).toBe("merged");
    });

    it("also merges without checks (host reports none) and with an older host without the field", async () => {
      await setAutoMerge(true);
      const { jobId, changeSetId } = await jobWithChangeSet();
      sendStatus(jobId, changeSetId, [
        { alias: "assets", prState: "open", mergeable: true },
        { alias: "hello", prState: "open", mergeable: true },
      ]);
      await socket.waitFor("mergeChangeSet", 3000);
    });

    it("does not merge with auto-merge off: the change set stays open and is reported as ready", async () => {
      const { jobId, changeSetId } = await jobWithChangeSet();
      sendStatus(jobId, changeSetId, both("passing"));
      await expect.poll(async () => (await workTexts()).some((text) => text.includes("ready for approval")), { timeout: 3000 }).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(messagesOf("mergeChangeSet")).toHaveLength(0);
      expect((await detailOf(jobId)).changeSet?.status).toBe("open");
    });

    it("does not merge on red checks and reports it exactly once in the main chat", async () => {
      await setAutoMerge(true);
      const { jobId, changeSetId } = await jobWithChangeSet();
      sendStatus(jobId, changeSetId, both("failing"));
      const notice = "Change set #1 from code-reviewer is not merged automatically: checks in \"assets\" are red. I will look at it and either merge myself or ask here.";
      await expect.poll(workTexts, { timeout: 3000 }).toContain(notice);

      // Second identical state: no second message.
      const before = messagesOf("refreshChangeSet").length;
      await server.request("POST", `${projectPath()}/jobs/${jobId}/change-set/refresh`, { cookie: owner, body: {} });
      const refresh = await nextOf("refreshChangeSet", before);
      sendStatus(jobId, refresh.changeSetId, both("failing"));
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect((await workTexts()).filter((text) => text === notice)).toHaveLength(1);
      expect(messagesOf("mergeChangeSet")).toHaveLength(0);
      const threadId = (await detailOf(jobId)).threadRootMessageId;
      const main = (await listMessages(server, owner, workspaceId, projectId, `?threadId=${threadId}`)).messages.find((message) => message.body === notice);
      // The message is the announcement by the coordinator who takes over the approval (approval run for #1), in the job's thread.
      expect(main?.kind).toBe("agent");
      const reviews = z.array(z.object({ id: z.uuid() })).parse(await server.sql`SELECT id FROM jobs WHERE reviews_job_id = ${jobId}`);
      expect(reviews).toHaveLength(1);
      expect(main?.jobId).toBe(reviews[0]?.id);
      expect((await detailOf(jobId)).changeSet?.autoMergeNote).toContain("The coordinator is checking the approval");
      expect((await detailOf(jobId)).changeSet?.status).toBe("open");
    });

    it("reports a conflict once, does not merge and has an agent resolve it once", async () => {
      await setAutoMerge(true);
      const { jobId, changeSetId } = await jobWithChangeSet();
      const assignedBefore = messagesOf("assignJob").length;
      const conflict = [
        { alias: "assets", prState: "open" as const, mergeable: true, checks: "passing" as const },
        { alias: "hello", prState: "conflict" as const, mergeable: false, checks: "passing" as const },
      ];
      sendStatus(jobId, changeSetId, conflict);
      const notice = async (): Promise<string[]> => (await workTexts()).filter((text) => text.startsWith("Change set #1 is not merged automatically"));
      await expect.poll(notice, { timeout: 3000 }).toHaveLength(1);
      expect((await notice())[0]).toMatch(/^Change set #1 is not merged automatically: "hello" has a merge conflict\. hello-orca has @[a-z0-9-]+ resolve the conflict \(job #2\) and then merges automatically\.$/);
      expect(messagesOf("mergeChangeSet")).toHaveLength(0);
      const detail = await detailOf(jobId);
      expect(detail.changeSet?.status).toBe("conflict");
      expect(detail.changeSetStatus).toBe("conflict");

      // The conflict job runs on the job's existing branch.
      const assigned: AssignJobMessage = await nextOf("assignJob", assignedBefore);
      expect(assigned.existingBranch).toBe(true);
      expect(assigned.branch).toBe("orca/job-1");

      // Another state with the same conflict starts no second conflict job.
      sendStatus(jobId, changeSetId, conflict);
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(await notice()).toHaveLength(1);
      expect((await workTexts()).filter((text) => text.includes("conflict resolution for #1"))).toHaveLength(1);
    });

    it("starts no conflict job with auto-merge off", async () => {
      const { jobId, changeSetId } = await jobWithChangeSet();
      sendStatus(jobId, changeSetId, [{ alias: "hello", prState: "conflict", mergeable: false, checks: "passing" }]);
      await expect.poll(async () => (await detailOf(jobId)).changeSet?.status, { timeout: 3000 }).toBe("conflict");
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect((await workTexts()).filter((text) => text.includes("Conflict resolution"))).toHaveLength(0);
    });

    it("waits as long as checks are running, queries again by itself and merges as soon as they are green", async () => {
      await setAutoMerge(true);
      const { jobId, changeSetId } = await jobWithChangeSet();
      sendStatus(jobId, changeSetId, both("pending"));
      // The watcher queries again without anyone's involvement.
      const again = await nextOf("refreshChangeSet", 1);
      expect(again.jobId).toBe(jobId);
      expect(messagesOf("mergeChangeSet")).toHaveLength(0);
      expect((await workTexts()).some((text) => text.includes("not merged automatically"))).toBe(false);

      sendStatus(jobId, again.changeSetId, both("passing"));
      await socket.waitFor("mergeChangeSet", 3000);
    });

    it("gives up after two hours, reports it once and no longer queries", async () => {
      await setAutoMerge(true);
      const { jobId, changeSetId } = await jobWithChangeSet();
      sendStatus(jobId, changeSetId, both("pending"));
      await nextOf("refreshChangeSet", 1);
      await server.sql`UPDATE change_sets SET created_at = now() - interval '3 hours' WHERE id = ${changeSetId}`;
      const notice = "Change set #1 from code-reviewer is not merged automatically: it has been waiting for checks for 2 hours, please check it yourself. I will look at it and either merge myself or ask here.";
      await expect.poll(workTexts, { timeout: 3000 }).toContain(notice);
      await new Promise((resolve) => setTimeout(resolve, 600));
      const count = messagesOf("refreshChangeSet").length;
      await new Promise((resolve) => setTimeout(resolve, 600));
      expect(messagesOf("refreshChangeSet")).toHaveLength(count);
      expect((await workTexts()).filter((text) => text === notice)).toHaveLength(1);
    });

    it("still allows manual approval, also with auto-merge on", async () => {
      await setAutoMerge(true);
      const { jobId, changeSetId } = await jobWithChangeSet();
      sendStatus(jobId, changeSetId, both("pending"));
      await expect.poll(async () => (await detailOf(jobId)).repositories.every((row) => row.mergeable === true), { timeout: 3000 }).toBe(true);
      const res = await approve(jobId);
      expect(res.status).toBe(200);
      expect(ChangeSet.parse(res.body)).toMatchObject({ status: "merging", approvedByName: "Ada Admin" });
      await socket.waitFor("mergeChangeSet", 3000);
    });

    describe("Subtask of a plan", () => {
      /** Plan with two subtasks; the first belongs to the job, the second has no job yet (the plan keeps running). */
      async function planFor(jobId: string, status: "executing" | "failed"): Promise<string> {
        const [plan] = z.array(z.object({ id: z.uuid() })).parse(
          await server.sql`INSERT INTO plans (project_id, coordinator_job_id, status, summary) VALUES (${projectId}, ${jobId}, ${status}, 'Test') RETURNING id`,
        );
        const planId = plan?.id;
        await server.sql`INSERT INTO plan_tasks (plan_id, key, target, instruction, position, job_id) VALUES (${String(planId)}, 'a', 'code-reviewer', 'x', 0, ${jobId})`;
        await server.sql`INSERT INTO plan_tasks (plan_id, key, target, instruction, depends_on, position) VALUES (${String(planId)}, 'b', 'code-reviewer', 'y', '["a"]'::jsonb, 1)`;
        return String(planId);
      }

      it("waits until the plan is finished and then merges", async () => {
        await setAutoMerge(true);
        const { jobId, threadId } = await assignedJob();
        const planId = await planFor(jobId, "executing");
        reportResult(jobId);
        const first = await socket.waitFor("refreshChangeSet", 3000);
        sendStatus(jobId, first.changeSetId, both("passing"));
        await new Promise((resolve) => setTimeout(resolve, 500));
        expect(messagesOf("mergeChangeSet")).toHaveLength(0);
        expect((await workTexts()).some((text) => text.includes("not merged automatically"))).toBe(false);

        // The plan is finished: the query of the change set then triggers the merge.
        await server.sql`UPDATE plans SET status = 'done' WHERE id = ${planId}`;
        const before = messagesOf("refreshChangeSet").length;
        await server.request("POST", `${projectPath()}/jobs/${jobId}/change-set/refresh`, { cookie: owner, body: {} });
        const refresh = await nextOf("refreshChangeSet", before);
        sendStatus(jobId, refresh.changeSetId, both("passing"));
        await socket.waitFor("mergeChangeSet", 3000);
        expect(await threadTexts(threadId)).toContain("Change set #1 is merged automatically (project setting). Merge method: squash.");
      });

      it("triggers a PR query when the plan finishes, and the merge follows", async () => {
        await setAutoMerge(true);
        const { jobId } = await assignedJob();
        // A single subtask: with the job's result the plan is finished.
        const [plan] = z.array(z.object({ id: z.uuid() })).parse(
          await server.sql`INSERT INTO plans (project_id, coordinator_job_id, status, summary) VALUES (${projectId}, ${jobId}, 'executing', 'Test') RETURNING id`,
        );
        await server.sql`INSERT INTO plan_tasks (plan_id, key, target, instruction, position, job_id) VALUES (${String(plan?.id)}, 'a', 'code-reviewer', 'x', 0, ${jobId})`;
        reportResult(jobId);
        await expect.poll(async () => (await server.sql<{ status: string }[]>`SELECT status FROM plans WHERE id = ${String(plan?.id)}`)[0]?.status, { timeout: 3000 }).toBe("done");
        await expect.poll(() => messagesOf("refreshChangeSet").length, { timeout: 3000 }).toBeGreaterThan(0);
        const refresh = messagesOf("refreshChangeSet").at(-1);
        sendStatus(jobId, refresh?.changeSetId ?? "", both("passing"));
        await socket.waitFor("mergeChangeSet", 3000);
      });

      it("does not merge with a failed plan and reports it once in the main chat", async () => {
        await setAutoMerge(true);
        const { jobId } = await assignedJob();
        await planFor(jobId, "failed");
        reportResult(jobId);
        const first = await socket.waitFor("refreshChangeSet", 3000);
        sendStatus(jobId, first.changeSetId, both("passing"));
        const notice = "Change set #1 from code-reviewer is not merged automatically: the plan is not completely finished. I will look at it and either merge myself or ask here.";
        await expect.poll(workTexts, { timeout: 3000 }).toContain(notice);
        await new Promise((resolve) => setTimeout(resolve, 400));
        expect(messagesOf("mergeChangeSet")).toHaveLength(0);
        expect((await workTexts()).filter((text) => text === notice)).toHaveLength(1);
      });
    });
  });

  describe("Approval via the coordinator (merge_change_set)", () => {
    async function setAutoMergeTo(enabled: boolean): Promise<void> {
      const res = await server.request("PUT", `${projectPath()}/merge-settings`, { cookie: owner, body: { mergeOrder: [], mergeMethod: "squash", membersMayMerge: false, autoMerge: enabled } });
      expect(res.status).toBe(200);
    }

    /** The coordinator's approval run for the job; waits until it is assigned to the runner, and reports it as running. */
    async function runningReview(jobId: string): Promise<{ id: string; number: number }> {
      let review: { id: string; number: number } | undefined;
      await expect
        .poll(async () => {
          review = z.array(z.object({ id: z.uuid(), number: z.number() })).parse(await server.sql`SELECT id, number FROM jobs WHERE reviews_job_id = ${jobId}`)[0];
          return review !== undefined && messagesOf("assignJob").some((message) => message.jobId === review?.id);
        }, { timeout: 3000 })
        .toBe(true);
      if (review === undefined) {
        throw new Error("No approval run.");
      }
      socket.send({ type: "jobStatus", jobId: review.id, status: "running" });
      const reviewId = review.id;
      await expect.poll(async () => (await detailOf(reviewId)).status, { timeout: 2000 }).toBe("running");
      return review;
    }

    async function callTool(jobId: string, call: AgentToolCall): Promise<AgentOutcome> {
      const requestId = randomUUID();
      const request: AgentRequestMessage = { type: "agentRequest", jobId, requestId, call };
      socket.send(request);
      const isResponse = (message: unknown): message is AgentResponseMessage =>
        typeof message === "object" && message !== null && "type" in message && message.type === "agentResponse" && "requestId" in message && message.requestId === requestId;
      await expect.poll(() => socket.messages.some(isResponse), { timeout: 3000 }).toBe(true);
      const found = socket.messages.find(isResponse);
      if (found === undefined) {
        throw new Error("unreachable");
      }
      return found.outcome;
    }

    it("auto-merge on, plan failed: the coordinator checks, merges itself and the thread names it", async () => {
      await setAutoMergeTo(true);
      const { jobId, threadId } = await assignedJob();
      const [plan] = z.array(z.object({ id: z.uuid() })).parse(
        await server.sql`INSERT INTO plans (project_id, coordinator_job_id, status, summary) VALUES (${projectId}, ${jobId}, 'failed', 'Test') RETURNING id`,
      );
      await server.sql`INSERT INTO plan_tasks (plan_id, key, target, instruction, position, job_id) VALUES (${String(plan?.id)}, 'sprites', 'code-reviewer', 'x', 0, ${jobId})`;
      reportResult(jobId);
      const first = await socket.waitFor("refreshChangeSet", 3000);
      socket.send({ type: "prStatus", jobId, changeSetId: first.changeSetId, repositories: ["assets", "hello"].map((alias) => ({ alias, prState: "open" as const, mergeable: true, checks: "passing" as const })) });

      const review = await runningReview(jobId);
      const assign = messagesOf("assignJob").find((message) => message.jobId === review.id);
      expect(assign?.prompt.team).toContain("mcp__orca__merge_change_set");
      expect(assign?.prompt.instruction).toContain("You may merge #1 yourself with mcp__orca__merge_change_set");
      expect(assign?.prompt.instruction).toContain("- sprites: Job #1, succeeded");
      expect((await detailOf(review.id)).reviewsJobId).toBe(jobId);

      const outcome = await callTool(review.id, { tool: "merge_change_set", input: { job: 1, reason: "The sprites step is complete on its own." } });
      expect(outcome).toEqual({ ok: true, result: { tool: "merge_change_set", jobNumber: 1 } });
      await socket.waitFor("mergeChangeSet", 3000);
      expect((await detailOf(jobId)).changeSet?.status).toBe("merging");
      const thread = (await listMessages(server, owner, workspaceId, projectId, `?threadId=${threadId}`)).messages.map((message) => message.body);
      expect(thread).toContain(
        `Change set #1 approved by the coordinator (#${String(review.number)}): The sprites step is complete on its own. Merge method: squash.`,
      );
      // A second call finds no open change set any more.
      const again = await callTool(review.id, { tool: "merge_change_set", input: { job: 1, reason: "Again." } });
      expect(again.ok).toBe(false);
    });

    it("auto-merge off: the approval run may not merge, the approval stays with the human", async () => {
      const { jobId } = await readyChangeSet();
      const review = await runningReview(jobId);
      const outcome = await callTool(review.id, { tool: "merge_change_set", input: { job: 1, reason: "Looks good." } });
      expect(outcome.ok).toBe(false);
      expect(outcome.ok ? "" : outcome.error).toContain("\"Auto-merge\" is off in this project");
      expect(messagesOf("mergeChangeSet")).toHaveLength(0);
      // The human approves (button below the coordinator's answer): merge as before.
      const res = await approve(jobId);
      expect(res.status).toBe(200);
      await socket.waitFor("mergeChangeSet", 3000);
    });

    it("auto-merge off: a human's approval in words in the thread lets the approval run merge, other messages do not", async () => {
      const { jobId, threadId } = await readyChangeSet();
      const review = await runningReview(jobId);
      const [ownerRow] = z.array(z.object({ id: z.uuid() })).parse(await server.sql`SELECT id FROM users ORDER BY created_at LIMIT 1`);
      const insert = async (kind: "human" | "agent", body: string, thread: string | null): Promise<string> => {
        const [row] = z
          .array(z.object({ id: z.uuid() }))
          .parse(await server.sql`INSERT INTO chat_messages (project_id, thread_id, kind, author_user_id, body) VALUES (${projectId}, ${thread}, ${kind}, ${kind === "human" ? String(ownerRow?.id) : null}, ${body}) RETURNING id`);
        return String(row?.id);
      };
      const elsewhere = await insert("human", "Gut", null);
      const rejected = await callTool(review.id, { tool: "merge_change_set", input: { job: 1, reason: "Approved in the chat.", approvalMessageId: elsewhere } });
      expect(rejected.ok ? "" : rejected.error).toContain("not an approval hello-orca can accept");
      const fromAgent = await insert("agent", "Gut", threadId);
      expect((await callTool(review.id, { tool: "merge_change_set", input: { job: 1, reason: "x", approvalMessageId: fromAgent } })).ok).toBe(false);

      const approval = await insert("human", "Gut, so lassen", threadId);
      const outcome = await callTool(review.id, { tool: "merge_change_set", input: { job: 1, reason: "Eme approved it in the thread.", approvalMessageId: approval } });
      expect(outcome).toEqual({ ok: true, result: { tool: "merge_change_set", jobNumber: 1 } });
      await socket.waitFor("mergeChangeSet", 3000);
      const thread = (await listMessages(server, owner, workspaceId, projectId, `?threadId=${threadId}`)).messages.map((message) => message.body);
      expect(thread.some((body) => body.includes("approved by the coordinator on behalf of"))).toBe(true);
    });

    it("rejects red checks, even if auto-merge is on", async () => {
      await setAutoMergeTo(true);
      const { jobId } = await assignedJob();
      reportResult(jobId);
      const first = await socket.waitFor("refreshChangeSet", 3000);
      socket.send({ type: "prStatus", jobId, changeSetId: first.changeSetId, repositories: ["assets", "hello"].map((alias) => ({ alias, prState: "open" as const, mergeable: true, checks: "failing" as const })) });
      const review = await runningReview(jobId);
      const outcome = await callTool(review.id, { tool: "merge_change_set", input: { job: 1, reason: "Whatever." } });
      expect(outcome.ok ? "" : outcome.error).toContain("checks in \"assets\" are red");
      expect(messagesOf("mergeChangeSet")).toHaveLength(0);
    });
  });

  describe("Merge settings (FR-MERGE-04)", () => {
    it("reads the settings for all members, changes them only for owners and admins and checks aliases", async () => {
      const member = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
      const read = await server.request("GET", `${projectPath()}/merge-settings`, { cookie: member.cookie });
      expect(MergeSettings.parse(read.body)).toEqual({ mergeOrder: [], mergeMethod: "squash", membersMayMerge: false, autoMerge: false });
      const denied = await server.request("PUT", `${projectPath()}/merge-settings`, { cookie: member.cookie, body: { mergeOrder: [], mergeMethod: "squash", membersMayMerge: true, autoMerge: false } });
      expect(denied.status).toBe(403);
      const unknown = await server.request("PUT", `${projectPath()}/merge-settings`, { cookie: owner, body: { mergeOrder: ["does-not-exist"], mergeMethod: "squash", membersMayMerge: false, autoMerge: false } });
      expect(unknown.status).toBe(400);
    });
  });
});
