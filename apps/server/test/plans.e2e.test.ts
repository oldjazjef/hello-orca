import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { type AgentOutcome, type AgentRequestMessage, type AgentResponseMessage, type AgentToolCall, type AssignJobMessage, BoardOpsResponse, ChatMessage, ChatMessageListResponse, CoordinatorSettings, Job, JobListResponse, Plan, PROJECT_STREAM_PATH, ProjectServerMessage, ProjectTeamListResponse, parseWireMessage } from "@orca/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { connectHost, enrollHost, type EnrolledHost, TestHostSocket } from "./host-client.js";
import { databaseUrl, registerMember, setupAdmin, startServer, type TestServer } from "./helpers.js";
import { agentBody, createProject, createTemplate, instantiate, listMessages, postMessage, startRunningRunner, teamBody } from "./work-helpers.js";

process.env["ORCA_LOGIN_RATE_LIMIT"] = "1000";

const MIGRATION_FILE = new URL("../drizzle/0009_coordinator_plans.sql", import.meta.url);
const MIGRATION_FILE_0010 = new URL("../drizzle/0010_coordinator_team_handles.sql", import.meta.url);
/**
 * A failure for which hello-orca starts no failure analysis (the error names an account limit that no new attempt
 * fixes). Not "Usage limit reached" from the host: that would not be a failure, the job would wait for new allowance.
 */
const ACCOUNT_LIMIT_ERROR = "Account locked: usage limit of the account exceeded";

/** A subtask for plans in the tests. */
function task(key: string, target: string, dependsOn: string[] = [], instruction = `Task ${key}`) {
  return { key, target, instruction, repositories: [], dependsOn };
}

describe.skipIf(databaseUrl === undefined)("Coordinator, plans, dependencies and request_job (with Postgres)", () => {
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
    // The tests assume one job per runner; separate tests check parallelism.
    await server.sql`UPDATE projects SET max_parallel_jobs = 1 WHERE id = ${projectId}`;
    await instantiate(server, owner, workspaceId, projectId, (await createTemplate(server, owner, workspaceId, teamBody({ agents: [agentBody("code-reviewer")] }))).id);
    await instantiate(server, owner, workspaceId, projectId, (await createTemplate(server, owner, workspaceId, teamBody({ name: "Graphics", handle: "graphics", agents: [agentBody("artist")] }))).id);
    host = await enrollHost(server, owner, workspaceId, "Laptop");
    socket = await connectHost(server, host);
    sockets.push(socket);
    await startRunningRunner(server, owner, workspaceId, projectId, host.hostId, socket);
  });

  const base = () => `/api/workspaces/${workspaceId}/projects/${projectId}`;

  async function jobsList(): Promise<Job[]> {
    const res = await server.request("GET", `${base()}/jobs`, { cookie: owner });
    expect(res.status).toBe(200);
    return JobListResponse.parse(res.body).jobs;
  }

  async function jobOf(jobId: string): Promise<Job> {
    const res = await server.request("GET", `${base()}/jobs/${jobId}`, { cookie: owner });
    expect(res.status).toBe(200);
    return Job.parse(res.body);
  }

  /** Waits until the host is assigned the job and returns the assignment. */
  async function assignedTo(jobId: string, target: TestHostSocket = socket): Promise<AssignJobMessage> {
    const isAssign = (message: unknown): message is AssignJobMessage =>
      typeof message === "object" && message !== null && "type" in message && message.type === "assignJob" && "jobId" in message && message.jobId === jobId;
    await expect.poll(() => target.messages.some(isAssign), { timeout: 3000 }).toBe(true);
    const found = target.messages.find(isAssign);
    if (found === undefined) {
      throw new Error("unreachable");
    }
    return found;
  }

  /** Starts a job like the host: assigned, then running. */
  async function runJob(jobId: string): Promise<void> {
    await assignedTo(jobId);
    socket.send({ type: "jobStatus", jobId, status: "running" });
    await expect.poll(async () => (await jobOf(jobId)).status, { timeout: 2000 }).toBe("running");
  }

  async function finishJob(jobId: string, status: "succeeded" | "failed", error?: string): Promise<void> {
    socket.send(status === "succeeded" ? { type: "jobResult", jobId, status, repositories: [], summary: "Done." } : { type: "jobResult", jobId, status, repositories: [], error: error ?? "Error" });
    await expect.poll(async () => (await jobOf(jobId)).status, { timeout: 2000 }).toBe(status);
  }

  function callTool(jobId: string, call: AgentToolCall): string {
    const requestId = randomUUID();
    const message: AgentRequestMessage = { type: "agentRequest", jobId, requestId, call };
    socket.send(message);
    return requestId;
  }

  async function outcomeOf(requestId: string): Promise<AgentOutcome> {
    const isResponse = (message: unknown): message is AgentResponseMessage =>
      typeof message === "object" && message !== null && "type" in message && message.type === "agentResponse" && "requestId" in message && message.requestId === requestId;
    await expect.poll(() => socket.messages.some(isResponse), { timeout: 3000 }).toBe(true);
    const found = socket.messages.find(isResponse);
    if (found === undefined) {
      throw new Error("unreachable");
    }
    return found.outcome;
  }

  async function planOf(planId: string, cookie = owner): Promise<Plan> {
    const res = await server.request("GET", `${base()}/plans/${planId}`, { cookie });
    expect(res.status).toBe(200);
    return Plan.parse(res.body);
  }

  /** Follows the project like a browser: the plan status of each job as last announced live. */
  async function livePlanStatus(): Promise<{ readonly byJob: Map<string, string | undefined>; close(): void }> {
    const byJob = new Map<string, string | undefined>();
    const ws = new WebSocket(`${server.baseUrl.replace(/^http/, "ws")}${PROJECT_STREAM_PATH}`, { headers: { cookie: owner } });
    let subscribed = false;
    ws.on("message", (data) => {
      const message = parseWireMessage(ProjectServerMessage, Buffer.isBuffer(data) ? data.toString("utf8") : "");
      if (message?.type === "subscribed") {
        subscribed = true;
      } else if (message?.type === "jobUpdated") {
        byJob.set(message.job.id, message.job.plan?.status);
      }
    });
    await new Promise((resolve, reject) => {
      ws.once("open", resolve);
      ws.once("error", reject);
    });
    ws.send(JSON.stringify({ type: "subscribe", projectIds: [projectId] }));
    await expect.poll(() => subscribed, { timeout: 3000 }).toBe(true);
    return {
      byJob,
      close: () => {
        ws.close();
      },
    };
  }

  async function threadOf(threadId: string): Promise<ChatMessage[]> {
    const res = await server.request("GET", `/api/workspaces/${workspaceId}/projects/${projectId}/messages?threadId=${threadId}`, { cookie: owner });
    expect(res.status).toBe(200);
    return ChatMessageListResponse.parse(res.body).messages;
  }

  /** `@koordinator` in the main channel; the coordinator job runs and proposes the plan. Returns plan, job and message. */
  async function proposeViaCoordinator(tasks: ReturnType<typeof task>[], summary = "Build the menu"): Promise<{ planId: string; jobId: string; threadId: string }> {
    const message = await postMessage(server, owner, workspaceId, projectId, "@koordinator Build a menu");
    const jobId = String(message.jobId);
    await runJob(jobId);
    const requestId = callTool(jobId, { tool: "propose_plan", input: { summary, tasks } });
    const outcome = await outcomeOf(requestId);
    if (!outcome.ok || outcome.result.tool !== "propose_plan") {
      throw new Error(`Plan rejected: ${outcome.ok ? "wrong result" : outcome.error}`);
    }
    return { planId: outcome.result.planId, jobId, threadId: message.id };
  }

  /** The coordinator's failure analysis for a failed job (waits until it has been created). */
  async function recoveryOf(failedJobId: string): Promise<string> {
    const find = async (): Promise<string | undefined> => {
      const rows = await server.sql<{ id: string }[]>`SELECT id FROM jobs WHERE recovers_job_id = ${failedJobId}`;
      return rows[0]?.id;
    };
    await expect.poll(find, { timeout: 3000 }).toBeDefined();
    return String(await find());
  }

  async function setApprovalRequired(required: boolean): Promise<void> {
    const res = await server.request("PUT", `${base()}/coordinator`, { body: { planApprovalRequired: required, maxParallelJobs: 3, prompt: "Coordinator prompt" }, cookie: owner });
    expect(res.status).toBe(200);
  }

  describe("Coordinator per project (FR-KOOR-01)", () => {
    it("creates a coordinator team with an agent when the project is created", async () => {
      const teams = ProjectTeamListResponse.parse((await server.request("GET", `${base()}/teams`, { cookie: owner })).body).teams;
      const coordinator = teams.flatMap((team) => team.agents).find((agent) => agent.handle === "koordinator");
      expect(coordinator).toMatchObject({ capability: "claude", permissions: { mode: "read_only", allowedCommands: [] } });
      const settings = CoordinatorSettings.parse((await server.request("GET", `${base()}/coordinator`, { cookie: owner })).body);
      expect(settings).toMatchObject({ planApprovalRequired: true, maxParallelJobs: 1, handle: "koordinator" });
      expect(settings.prompt).toContain("propose_plan");
    });

    it("adds the coordinator for existing projects with the data step of the migration", async () => {
      await server.sql`DELETE FROM project_teams WHERE project_id = ${projectId} AND handle = 'koordination'`;
      const before = await server.sql`SELECT count(*)::int AS count FROM project_agents WHERE project_id = ${projectId} AND coordinator`;
      expect(before[0]?.["count"]).toBe(0);
      const migration = readFileSync(MIGRATION_FILE, "utf8");
      const step = migration.slice(migration.indexOf("WITH targets AS ("));
      await server.sql.unsafe(step);
      // The step from 0009 creates team and agent both with `koordinator`; 0010 gives the team its own handle.
      await server.sql.unsafe(readFileSync(MIGRATION_FILE_0010, "utf8"));
      const after = await server.sql`SELECT t.handle AS team_handle, a.handle, a.capability, a.permission_mode FROM project_agents a JOIN project_teams t ON t.id = a.team_id WHERE a.project_id = ${projectId} AND a.coordinator`;
      expect(after).toHaveLength(1);
      expect(after[0]).toMatchObject({ team_handle: "koordination", handle: "koordinator", capability: "claude", permission_mode: "read_only" });
    });

    it("protects the coordinator team from deletion and changes via team management", async () => {
      const teams = ProjectTeamListResponse.parse((await server.request("GET", `${base()}/teams`, { cookie: owner })).body).teams;
      const coordinatorTeam = teams.find((team) => team.handle === "koordination");
      expect(coordinatorTeam).toBeDefined();
      const id = coordinatorTeam?.id ?? "";
      expect((await server.request("DELETE", `${base()}/teams/${id}`, { body: {}, cookie: owner })).status).toBe(409);
      expect((await server.request("PUT", `${base()}/teams/${id}`, { body: teamBody({ handle: "koordination", agents: [] }), cookie: owner })).status).toBe(409);
    });

    it("changes the coordinator settings only for owners and admins", async () => {
      const mia = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
      const denied = await server.request("PUT", `${base()}/coordinator`, { body: { planApprovalRequired: false, maxParallelJobs: 3, prompt: "x" }, cookie: mia.cookie });
      expect(denied.status).toBe(403);
      const allowed = await server.request("PUT", `${base()}/coordinator`, { body: { planApprovalRequired: false, maxParallelJobs: 5, prompt: "New prompt" }, cookie: owner });
      expect(CoordinatorSettings.parse(allowed.body)).toMatchObject({ planApprovalRequired: false, maxParallelJobs: 5, prompt: "New prompt" });
    });
  });

  describe("@koordinator and propose_plan (FR-KOOR-02/03)", () => {
    it("creates a coordinator job for @koordinator whose prompt names the teams and the tool", async () => {
      const message = await postMessage(server, owner, workspaceId, projectId, "@koordinator Build a menu");
      const jobId = String(message.jobId);
      const assigned = await assignedTo(jobId);
      expect(assigned.prompt.team).toContain("@code-reviewer");
      expect(assigned.prompt.team).toContain("@artist");
      expect(assigned.prompt.team).toContain("@graphics");
      expect(assigned.prompt.team).toContain("propose_plan");
      expect(assigned.prompt.instruction).toBe("@koordinator Build a menu");
      expect(assigned.permissions.mode).toBe("read_only");
      const job = (await jobsList()).find((row) => row.id === jobId);
      expect(job).toMatchObject({ agentHandle: "koordinator", createdByName: "Ada Admin" });
    });

    it("starts a task from the board: the coordinator gets the selection as context, the chat gets a notice", async () => {
      const boardUrl = `/api/workspaces/${workspaceId}/projects/${projectId}/board/ops`;
      const created = await server.request("POST", boardUrl, {
        cookie: owner,
        body: {
          ops: [
            { op: "create", element: { kind: "note", x: 0, y: 0, w: 200, h: 160, text: "Dark menu\nwith icons", color: "#fde68a" } },
            { op: "create", element: { kind: "comment", x: 10, y: 10, text: "On mobile too?" } },
          ],
        },
      });
      expect(created.status).toBe(200);
      const ids = BoardOpsResponse.parse(created.body).elements.map((element) => element.id);
      const res = await server.request("POST", `/api/workspaces/${workspaceId}/projects/${projectId}/messages`, { cookie: owner, body: { body: "Turn this into a plan", boardElementIds: ids } });
      expect(res.status).toBe(201);
      const message = ChatMessage.parse(res.body);
      expect(message.body).toBe("Turn this into a plan\n\nContext from the board: 1 Note, 1 Comment");
      const assigned = await assignedTo(String(message.jobId));
      expect(assigned.prompt.instruction).toContain("Turn this into a plan\n\nContext from the board (2 selected elements on the board \"Board\"):");
      expect(assigned.prompt.instruction).toContain(`- Note \`${String(ids[0])}\`: "Dark menu with icons"`);
      expect(assigned.prompt.instruction).toContain(`- Comment \`${String(ids[1])}\`: "On mobile too?"`);
      expect(assigned.prompt.instruction).toContain("mcp__orca__board_view");
      expect(assigned.prompt.instruction).toContain('Pass board: "Board" to these tools.');

      const unknown = await server.request("POST", `/api/workspaces/${workspaceId}/projects/${projectId}/messages`, { cookie: owner, body: { body: "Los", boardElementIds: [randomUUID()] } });
      expect(unknown.status).toBe(400);
    });

    it("gives a message in the main channel without a mention to the coordinator, who may also answer without a plan", async () => {
      const message = await postMessage(server, owner, workspaceId, projectId, "What could we tackle next?");
      expect(message.jobId).not.toBeNull();
      const assigned = await assignedTo(String(message.jobId));
      expect(assigned.prompt.instruction).toBe("What could we tackle next?");
      expect(assigned.prompt.team).toContain("Everything else (questions, brainstorming");
      const job = (await jobsList()).find((row) => row.id === message.jobId);
      expect(job).toMatchObject({ agentHandle: "koordinator" });
    });

    it("gives the coordinator the current project status and starts it even when all slots are taken", async () => {
      const conflicted = String((await postMessage(server, owner, workspaceId, projectId, "@code-reviewer Check the login")).jobId);
      await runJob(conflicted);
      await finishJob(conflicted, "succeeded");
      await server.sql`INSERT INTO change_sets (job_id, status, error) VALUES (${conflicted}, 'conflict', 'web: Conflict in login.ts')`;
      const failed = String((await postMessage(server, owner, workspaceId, projectId, "@artist Draw a logo")).jobId);
      await runJob(failed);
      await finishJob(failed, "failed", "Build broken");
      const retriedOrigin = String((await postMessage(server, owner, workspaceId, projectId, "@artist Draw an icon")).jobId);
      await runJob(retriedOrigin);
      await finishJob(retriedOrigin, "failed", "Time limit");
      const retry = await server.request("POST", `${base()}/jobs/${retriedOrigin}/retry`, { cookie: owner });
      expect(retry.status).toBe(201);
      const retried = Job.parse(retry.body).id;
      await runJob(retried);
      await finishJob(retried, "succeeded");
      const running = String((await postMessage(server, owner, workspaceId, projectId, "@code-reviewer Check the tests")).jobId);
      await runJob(running);

      // max_parallel_jobs = 1 and a job is running: the coordinator still gets its own slot.
      const question = await postMessage(server, owner, workspaceId, projectId, "ok are all jobs done?");
      const assigned = await assignedTo(String(question.jobId));
      const team = assigned.prompt.status ?? "";
      const numbers = new Map((await jobsList()).map((job) => [job.id, job.number]));
      const n = (id: string): string => `#${String(numbers.get(id))}`;
      expect(team).toContain("Current project state");
      expect(team).toContain(`${n(running)} @code-reviewer: running`);
      expect(team).toContain(`${n(failed)} @artist: failed`);
      expect(team).toContain("Error: Build broken");
      expect(team).toContain(`${n(conflicted)} @code-reviewer: Conflict`);
      expect(team).toContain("Change set: merge conflict (web: Conflict in login.ts)");
      expect(team).toContain(`${n(retriedOrigin)} @artist: failed, retried as ${n(retried)}`);
      expect(team).toContain(`still open are ${n(running)}, ${n(failed)}, ${n(conflicted)}.`);
      expect(team).not.toContain(`${n(String(question.jobId))} @koordinator`);
    });

    it("creates no job when a message in the main channel mentions only humans", async () => {
      const message = await postMessage(server, owner, workspaceId, projectId, "@ada-admin take a look");
      expect(message.jobId).toBeNull();
    });

    it("rejects propose_plan from an ordinary agent", async () => {
      const message = await postMessage(server, owner, workspaceId, projectId, "@code-reviewer check the module");
      const jobId = String(message.jobId);
      await runJob(jobId);
      const requestId = callTool(jobId, { tool: "propose_plan", input: { summary: "x", tasks: [task("a", "code")] } });
      expect(await outcomeOf(requestId)).toEqual({ ok: false, error: "Only the coordinator can propose a plan." });
    });

    it("shows the plan in the coordinator's thread and waits for approval; approval creates the jobs with dependencies", async () => {
      const { planId, jobId, threadId } = await proposeViaCoordinator([task("sprite", "graphics"), task("code", "code", ["sprite"])]);
      await finishJob(jobId, "succeeded");
      const plan = await planOf(planId);
      expect(plan).toMatchObject({ status: "proposed", canApprove: true, canEdit: true, requestedByName: "Ada Admin" });
      expect(plan.tasks.every((row) => row.jobId === null)).toBe(true);
      const thread = await threadOf(threadId);
      expect(thread.some((message) => message.planId === planId)).toBe(true);
      expect(await jobsList()).toHaveLength(1);
      // No separate notice in the main channel: the work's card shows the plan through the job (`plan`).
      expect((await listMessages(server, owner, workspaceId, projectId)).messages.some((message) => message.body.startsWith("Plan from #"))).toBe(false);
      expect((await jobOf(jobId)).plan).toEqual({ id: planId, status: "proposed" });

      const res = await server.request("POST", `${base()}/plans/${planId}/approve`, { body: {}, cookie: owner });
      expect(res.status).toBe(200);
      const approved = Plan.parse(res.body);
      expect(approved).toMatchObject({ status: "executing", approvedByName: "Ada Admin" });
      const sprite = approved.tasks.find((row) => row.key === "sprite");
      const code = approved.tasks.find((row) => row.key === "code");
      expect(sprite?.jobId).toBeTruthy();
      expect(code?.jobId).toBeTruthy();
      // One plan, one branch: both tasks publish to the plan's branch (one pull request).
      const coordinator = await jobOf(jobId);
      expect((await jobOf(String(sprite?.jobId))).branch).toBe(`orca/plan-${String(coordinator.number)}`);
      expect((await jobOf(String(code?.jobId))).branch).toBe(`orca/plan-${String(coordinator.number)}`);
      // For the flow graph: the plan hangs off the coordinator, the code job off the sprite job.
      const listed = await jobsList();
      expect(listed.find((row) => row.id === sprite?.jobId)).toMatchObject({ dependsOnJobIds: [], plannedByJobId: jobId });
      expect(listed.find((row) => row.id === code?.jobId)).toMatchObject({ dependsOnJobIds: [sprite?.jobId], plannedByJobId: jobId });
      expect(listed.find((row) => row.id === jobId)).toMatchObject({ dependsOnJobIds: [], plannedByJobId: null });

      // The sprite job gets the runner; the code job waits for it (FR-JOB-12).
      await assignedTo(String(sprite?.jobId));
      const waiting = await jobOf(String(code?.jobId));
      expect(waiting).toMatchObject({ status: "queued", queueReason: `Waiting for #${String(sprite?.jobNumber)}`, createdByName: "Ada Admin" });
      expect(socket.messages.some((message) => message.type === "assignJob" && message.jobId === code?.jobId)).toBe(false);
    });

    it("holds an approved plan with startAfter until the awaited plan is done and its pull request merged", async () => {
      const first = await proposeViaCoordinator([task("sprite", "graphics")]);
      await finishJob(first.jobId, "succeeded");
      const firstNumber = (await jobOf(first.jobId)).number;
      const sprite = String(Plan.parse((await server.request("POST", `${base()}/plans/${first.planId}/approve`, { body: {}, cookie: owner })).body).tasks[0]?.jobId);
      await runJob(sprite);

      const message = await postMessage(server, owner, workspaceId, projectId, "@koordinator Use the sprites");
      const coordinator = String(message.jobId);
      await runJob(coordinator);
      const unknown = callTool(coordinator, { tool: "propose_plan", input: { summary: "x", tasks: [task("code", "code")], startAfter: [999] } });
      expect(await outcomeOf(unknown)).toMatchObject({ ok: false });
      const outcome = await outcomeOf(callTool(coordinator, { tool: "propose_plan", input: { summary: "Menu", tasks: [task("code", "code")], startAfter: [firstNumber] } }));
      if (!outcome.ok || outcome.result.tool !== "propose_plan") {
        throw new Error("Plan rejected");
      }
      await finishJob(coordinator, "succeeded");
      const approved = Plan.parse((await server.request("POST", `${base()}/plans/${outcome.result.planId}/approve`, { body: {}, cookie: owner })).body);
      expect(approved.startAfter).toEqual([firstNumber]);
      const code = String(approved.tasks[0]?.jobId);
      await expect.poll(async () => (await jobOf(code)).queueReason).toBe(`Waiting for #${String(firstNumber)} to be merged`);

      const branch = `orca/plan-${String(firstNumber)}`;
      socket.send({ type: "jobResult", jobId: sprite, status: "succeeded", summary: "Done.", repositories: [{ alias: "hello", branch, pushed: true, commitCount: 1, pullRequestUrl: "https://github.com/octocat/Hello-World/pull/7" }] });
      await expect.poll(async () => (await planOf(first.planId)).status, { timeout: 3000 }).toBe("done");
      // Done, but the pull request is still open.
      expect((await jobOf(code)).status).toBe("queued");

      await server.sql`UPDATE job_repositories SET pr_state = 'merged' WHERE job_id = ${sprite}`;
      // Any scheduler pass picks the merge up; here the end of another job triggers it.
      const other = await postMessage(server, owner, workspaceId, projectId, "@koordinator Status?");
      await runJob(String(other.jobId));
      await finishJob(String(other.jobId), "succeeded");
      await assignedTo(code);
    });

    it("ends a job that reported itself blocked as failed, so that the successor does not start", async () => {
      const { planId, jobId } = await proposeViaCoordinator([task("sprite", "graphics"), task("code", "code", ["sprite"])]);
      await finishJob(jobId, "succeeded");
      const approved = Plan.parse((await server.request("POST", `${base()}/plans/${planId}/approve`, { body: {}, cookie: owner })).body);
      const sprite = String(approved.tasks.find((row) => row.key === "sprite")?.jobId);
      const code = String(approved.tasks.find((row) => row.key === "code")?.jobId);
      await runJob(sprite);
      expect(await outcomeOf(callTool(sprite, { tool: "report_blocked", input: { reason: "The images are not on main yet." } }))).toMatchObject({ ok: true });
      socket.send({ type: "jobResult", jobId: sprite, status: "succeeded", summary: "Blocked.", repositories: [] });
      await expect.poll(async () => (await jobOf(sprite)).status, { timeout: 3000 }).toBe("failed");
      expect((await jobOf(sprite)).error).toBe("Blocked: The images are not on main yet.");
      await expect.poll(async () => (await jobOf(code)).queueReason).toContain("(failed)");
    });

    it("forgets a blocked report once the awaited answer arrives", async () => {
      const { planId, jobId } = await proposeViaCoordinator([task("sprite", "graphics"), task("code", "code", ["sprite"])]);
      await finishJob(jobId, "succeeded");
      const approved = Plan.parse((await server.request("POST", `${base()}/plans/${planId}/approve`, { body: {}, cookie: owner })).body);
      const sprite = String(approved.tasks.find((row) => row.key === "sprite")?.jobId);
      const code = String(approved.tasks.find((row) => row.key === "code")?.jobId);
      await runJob(sprite);
      const question = callTool(sprite, { tool: "ask_human", input: { question: "May I use the images?" } });
      await expect.poll(async () => (await jobOf(sprite)).status).toBe("waiting_for_input");
      // The agent gives up waiting and reports itself blocked; the answer comes later.
      expect(await outcomeOf(callTool(sprite, { tool: "report_blocked", input: { reason: "No answer yet." } }))).toMatchObject({ ok: true });
      await postMessage(server, owner, workspaceId, projectId, "Yes.", (await jobOf(sprite)).threadRootMessageId);
      expect(await outcomeOf(question)).toMatchObject({ ok: true });
      await finishJob(sprite, "succeeded");
      expect((await jobOf(sprite)).status).toBe("succeeded");
      await assignedTo(code);
    });

    it("starts the next step after the predecessor succeeds and reports completion in the coordinator thread", async () => {
      const { planId, jobId, threadId } = await proposeViaCoordinator([task("sprite", "graphics"), task("code", "code", ["sprite"])]);
      await finishJob(jobId, "succeeded");
      const approved = Plan.parse((await server.request("POST", `${base()}/plans/${planId}/approve`, { body: {}, cookie: owner })).body);
      const sprite = String(approved.tasks.find((row) => row.key === "sprite")?.jobId);
      const code = String(approved.tasks.find((row) => row.key === "code")?.jobId);
      await runJob(sprite);
      await finishJob(sprite, "succeeded");
      await runJob(code);
      await finishJob(code, "succeeded");

      await expect.poll(async () => (await planOf(planId)).status, { timeout: 3000 }).toBe("done");
      const summary = (await threadOf(threadId)).find((message) => message.body.startsWith("Plan finished"));
      expect(summary?.body).toContain("all subtasks succeeded");
      expect(summary?.body).toContain("- sprite (@graphics)");
    });

    it("holds the successor after a failed predecessor with a clear reason; the plan ends as failed", async () => {
      const { planId, jobId, threadId } = await proposeViaCoordinator([task("sprite", "graphics"), task("code", "code", ["sprite"])]);
      await finishJob(jobId, "succeeded");
      const approved = Plan.parse((await server.request("POST", `${base()}/plans/${planId}/approve`, { body: {}, cookie: owner })).body);
      const sprite = String(approved.tasks.find((row) => row.key === "sprite")?.jobId);
      const code = String(approved.tasks.find((row) => row.key === "code")?.jobId);
      await runJob(sprite);
      await finishJob(sprite, "failed", "Graphics tool broken");

      const failedNumber = String(approved.tasks[0]?.jobNumber);
      await expect.poll(async () => (await jobOf(code)).queueReason, { timeout: 2000 }).toBe(`Waiting for #${failedNumber} (failed)`);
      expect(await jobOf(code)).toMatchObject({ status: "queued" });
      expect(socket.messages.some((message) => message.type === "assignJob" && message.jobId === code)).toBe(false);

      // The coordinator looks at the error; meanwhile the plan stays open. If it restarts nothing, the plan ends.
      const recovery = await recoveryOf(sprite);
      expect((await planOf(planId)).status).toBe("executing");
      await runJob(recovery);
      await finishJob(recovery, "succeeded");
      await expect.poll(async () => (await planOf(planId)).status, { timeout: 3000 }).toBe("failed");
      // The summary is posted after the plan's status changes.
      const summary = async () => (await threadOf(threadId)).find((message) => message.body.startsWith("Plan finished"))?.body ?? "";
      await expect.poll(summary, { timeout: 3000 }).toContain("not all subtasks succeeded");
      expect(await summary()).toContain("not started");
    });

    it("close_plan closes a failed plan including the waiting subtask without restarting anything", async () => {
      const { planId, jobId } = await proposeViaCoordinator([task("sprite", "graphics"), task("code", "code", ["sprite"])]);
      await finishJob(jobId, "succeeded");
      const approved = Plan.parse((await server.request("POST", `${base()}/plans/${planId}/approve`, { body: {}, cookie: owner })).body);
      const sprite = String(approved.tasks.find((row) => row.key === "sprite")?.jobId);
      const code = String(approved.tasks.find((row) => row.key === "code")?.jobId);
      await runJob(sprite);
      await finishJob(sprite, "failed", "Graphics tool broken");
      const recovery = await recoveryOf(sprite);
      await runJob(recovery);
      await finishJob(recovery, "succeeded");
      await expect.poll(async () => (await planOf(planId)).status, { timeout: 3000 }).toBe("failed");

      const planNumber = (await jobOf(jobId)).number;
      const coordinator = String((await postMessage(server, owner, workspaceId, projectId, "@koordinator clean up")).jobId);
      await runJob(coordinator);
      const outcome = await outcomeOf(callTool(coordinator, { tool: "close_plan", input: { plan: planNumber, reason: "Sprites came with another job." } }));
      expect(outcome).toEqual({ ok: true, result: { tool: "close_plan", plan: planNumber, closedJobs: [(await jobOf(sprite)).number, (await jobOf(code)).number].sort((a, b) => a - b) } });
      expect(await planOf(planId)).toMatchObject({ status: "done", closeReason: "Sprites came with another job." });
      expect(await jobOf(sprite)).toMatchObject({ status: "failed", closeReason: "Plan closed: Sprites came with another job." });
      await expect.poll(async () => (await jobOf(code)).status, { timeout: 2000 }).toBe("cancelled");
      expect(socket.messages.some((message) => message.type === "assignJob" && message.jobId === code)).toBe(false);
      expect(await outcomeOf(callTool(coordinator, { tool: "close_plan", input: { plan: planNumber, reason: "Again." } }))).toMatchObject({ ok: false });
      expect(await outcomeOf(callTool(coordinator, { tool: "close_plan", input: { plan: 999, reason: "Does not exist." } }))).toMatchObject({ ok: false });
      await finishJob(coordinator, "succeeded");
    });

    it("starts immediately without an approval requirement and creates the jobs directly", async () => {
      await setApprovalRequired(false);
      const { planId, jobId } = await proposeViaCoordinator([task("sprite", "graphics"), task("code", "code", ["sprite"])]);
      await finishJob(jobId, "succeeded");
      const plan = await planOf(planId);
      expect(plan).toMatchObject({ status: "executing", canApprove: false, canEdit: false });
      expect(plan.tasks.every((row) => row.jobId !== null)).toBe(true);
      expect(await jobsList()).toHaveLength(3);
    });

    it("allows only one plan per coordinator run", async () => {
      const { jobId } = await proposeViaCoordinator([task("a", "code")]);
      const requestId = callTool(jobId, { tool: "propose_plan", input: { summary: "second", tasks: [task("b", "code")] } });
      const outcome = await outcomeOf(requestId);
      expect(outcome.ok).toBe(false);
    });

    it("rejects unknown targets and repositories in the plan and creates nothing", async () => {
      const message = await postMessage(server, owner, workspaceId, projectId, "@koordinator Plan please");
      const jobId = String(message.jobId);
      await runJob(jobId);
      const unknownTarget = callTool(jobId, { tool: "propose_plan", input: { summary: "x", tasks: [task("a", "nobody")] } });
      expect(await outcomeOf(unknownTarget)).toMatchObject({ ok: false });
      const unknownRepo = callTool(jobId, { tool: "propose_plan", input: { summary: "x", tasks: [{ ...task("a", "code"), repositories: ["does-not-exist"] }] } });
      const repoOutcome = await outcomeOf(unknownRepo);
      expect(repoOutcome.ok).toBe(false);
      expect(repoOutcome.ok ? "" : repoOutcome.error).toContain("does-not-exist");
      expect(await jobsList()).toHaveLength(1);
    });
  });

  describe("Error handling by the coordinator", () => {
    /** Plan sprite → code, approved; sprite runs and fails. */
    async function failedPlan(error = "Test fails: sprite.png is missing"): Promise<{ planId: string; sprite: string; code: string; spriteNumber: number }> {
      const { planId, jobId } = await proposeViaCoordinator([task("sprite", "graphics"), task("code", "code", ["sprite"])]);
      await finishJob(jobId, "succeeded");
      const approved = Plan.parse((await server.request("POST", `${base()}/plans/${planId}/approve`, { body: {}, cookie: owner })).body);
      const sprite = String(approved.tasks.find((row) => row.key === "sprite")?.jobId);
      const code = String(approved.tasks.find((row) => row.key === "code")?.jobId);
      await runJob(sprite);
      await finishJob(sprite, "failed", error);
      return { planId, sprite, code, spriteNumber: (await jobOf(sprite)).number };
    }

    it("starts a failure analysis on a failure with error, task and waiting jobs and announces it in the main chat", async () => {
      const { planId, sprite, spriteNumber } = await failedPlan();
      const recovery = await recoveryOf(sprite);
      const assign = await assignedTo(recovery);
      expect(assign.prompt.instruction).toContain(`Job #${String(spriteNumber)} (@artist, plan step sprite) failed`);
      expect(assign.prompt.instruction).toContain("Test fails: sprite.png is missing");
      expect(assign.prompt.instruction).toContain("Task sprite");
      expect(assign.prompt.instruction).toContain("repair attempt 1 of at most 2");
      expect(assign.prompt.team).toContain("mcp__orca__retry_job");
      expect(assign.permissions.mode).toBe("read_only");
      // The failure analysis is a sub-task in the thread of the work (the coordinator's thread), not a new main channel entry.
      const recoveryJob = await jobOf(recovery);
      const work = await threadOf(recoveryJob.workThreadId);
      expect(work.some((message) => message.body.startsWith(`Job #${String(spriteNumber)} (@artist, plan step sprite) failed. I will look at the cause`))).toBe(true);
      expect(recoveryJob.workJobId).not.toBeNull();
      const plan = await planOf(planId);
      expect(plan.status).toBe("executing");
    });

    it("restarts a job once without an analysis if the error is clearly temporary; the plan goes on with the new attempt", async () => {
      const { planId, sprite } = await failedPlan("API Error: 529 overloaded_error");
      const attempts = async (): Promise<{ id: string; attempt: number; chain_root_job_id: string | null }[]> => server.sql`SELECT id, attempt, chain_root_job_id FROM jobs WHERE retry_of_job_id = ${sprite}`;
      await expect.poll(async () => (await attempts()).length, { timeout: 3000 }).toBe(1);
      const [retry] = await attempts();
      expect(retry?.attempt).toBe(2);
      expect(retry?.chain_root_job_id).not.toBeNull();
      expect(await server.sql`SELECT id FROM jobs WHERE recovers_job_id = ${sprite}`).toHaveLength(0);
      const plan = await planOf(planId);
      expect(plan.status).toBe("executing");
      expect(plan.tasks.find((row) => row.key === "sprite")?.jobId).toBe(retry?.id);
    });

    it("retry_job with an adjusted task: the successor waits for the new attempt, runs afterwards and the plan finishes", async () => {
      const { planId, sprite, code } = await failedPlan();
      const recovery = await recoveryOf(sprite);
      await runJob(recovery);
      const spriteNumber = (await jobOf(sprite)).number;
      const requestId = callTool(recovery, { tool: "retry_job", input: { job: spriteNumber, instruction: "Task sprite. Create sprite.png first." } });
      const outcome = await outcomeOf(requestId);
      if (!outcome.ok || outcome.result.tool !== "retry_job") {
        throw new Error(`retry_job rejected: ${outcome.ok ? "wrong result" : outcome.error}`);
      }
      const retry = outcome.result.jobId;
      expect(await jobOf(retry)).toMatchObject({ retryOfJobId: sprite, agentHandle: "artist" });
      // A second call from the same failure analysis is rejected.
      const again = await outcomeOf(callTool(recovery, { tool: "retry_job", input: { job: spriteNumber } }));
      expect(again.ok).toBe(false);
      await finishJob(recovery, "succeeded");
      expect((await planOf(planId)).status).toBe("executing");

      const assign = await assignedTo(retry);
      expect(assign.prompt.instruction).toBe("Task sprite. Create sprite.png first.");
      expect(assign.branch).toBe((await jobOf(sprite)).branch);
      socket.send({ type: "jobStatus", jobId: retry, status: "running" });
      await expect.poll(async () => (await jobOf(retry)).status, { timeout: 2000 }).toBe("running");
      await finishJob(retry, "succeeded");

      await runJob(code);
      await finishJob(code, "succeeded");
      await expect.poll(async () => (await planOf(planId)).status, { timeout: 3000 }).toBe("done");
      const plan = await planOf(planId);
      expect(plan.tasks.find((row) => row.key === "sprite")?.jobId).toBe(retry);
    });

    it("after two unsuccessful new attempts hello-orca asks a human in the main chat instead of repairing further", async () => {
      const { planId, sprite } = await failedPlan();
      let failed = sprite;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const recovery = await recoveryOf(failed);
        await runJob(recovery);
        const outcome = await outcomeOf(callTool(recovery, { tool: "retry_job", input: { job: (await jobOf(failed)).number } }));
        if (!outcome.ok || outcome.result.tool !== "retry_job") {
          throw new Error("retry_job rejected");
        }
        await finishJob(recovery, "succeeded");
        failed = outcome.result.jobId;
        await runJob(failed);
        await finishJob(failed, "failed", "Still broken");
      }
      const number = (await jobOf(failed)).number;
      await expect
        .poll(async () => (await threadOf((await jobOf(failed)).workThreadId)).some((message) => message.body.startsWith(`Job #${String(number)} (@artist) failed even after 2 automatic repair attempts`)), { timeout: 3000 })
        .toBe(true);
      const rows = await server.sql<{ id: string }[]>`SELECT id FROM jobs WHERE recovers_job_id = ${failed}`;
      expect(rows).toHaveLength(0);
      await expect.poll(async () => (await planOf(planId)).status, { timeout: 3000 }).toBe("failed");
    });

    it("starts no failure analysis on a usage limit (the job waits), for jobs without waiting ones, and rejects retry_job from ordinary agents", async () => {
      const { planId, jobId } = await proposeViaCoordinator([task("sprite", "graphics"), task("code", "code", ["sprite"])]);
      await finishJob(jobId, "succeeded");
      const approved = Plan.parse((await server.request("POST", `${base()}/plans/${planId}/approve`, { body: {}, cookie: owner })).body);
      const sprite = String(approved.tasks.find((row) => row.key === "sprite")?.jobId);
      await runJob(sprite);
      socket.send({ type: "jobResult", jobId: sprite, status: "failed", repositories: [], error: "Usage limit reached", usageLimit: { resetsAt: null } });
      // A usage limit is not a failure: the job goes back to the queue and waits for new allowance.
      await expect.poll(async () => (await jobOf(sprite)).usageLimitUntil, { timeout: 2000 }).not.toBeNull();
      expect((await jobOf(sprite)).status).toBe("queued");
      // The limit blocks the host for all Claude jobs; for the rest of the test it is lifted and the waiting job
      // is cleaned up so that it does not occupy the only slot.
      await server.sql`UPDATE jobs SET status = 'cancelled' WHERE id = ${sprite}`;
      await server.sql`DELETE FROM usage_limits`;
      const lone = await postMessage(server, owner, workspaceId, projectId, "@code-reviewer check the module");
      const loneId = String(lone.jobId);
      await runJob(loneId);
      const refused = await outcomeOf(callTool(loneId, { tool: "retry_job", input: { job: (await jobOf(sprite)).number } }));
      expect(refused).toMatchObject({ ok: false });
      await finishJob(loneId, "failed", "broken");
      await new Promise((resolve) => setTimeout(resolve, 300));
      const rows = await server.sql<{ id: string }[]>`SELECT id FROM jobs WHERE recovers_job_id IN (${sprite}, ${loneId})`;
      expect(rows).toHaveLength(0);
    });

    it("\"Try again\" by a human re-attaches the waiting successor to the new attempt", async () => {
      const { planId, sprite, code } = await failedPlan(ACCOUNT_LIMIT_ERROR);
      await expect.poll(async () => (await planOf(planId)).status, { timeout: 3000 }).toBe("failed");
      const res = await server.request("POST", `${base()}/jobs/${sprite}/retry`, { body: {}, cookie: owner });
      expect(res.status).toBe(201);
      const retry = Job.parse(res.body).id;
      expect((await planOf(planId)).status).toBe("executing");
      await runJob(retry);
      await finishJob(retry, "succeeded");
      await runJob(code);
      await finishJob(code, "succeeded");
      await expect.poll(async () => (await planOf(planId)).status, { timeout: 3000 }).toBe("done");
    });
  });

  describe("Unsticking: release_job and messages in the thread of waiting jobs", () => {
    /** #A fails, #B waits for #A via request_job (dependsOnCurrent); #C is another, successful job. */
    async function stuckChain(): Promise<{ failed: Job; waiting: Job; fix: Job }> {
      const origin = await postMessage(server, owner, workspaceId, projectId, "@code-reviewer build the module");
      const failedId = String(origin.jobId);
      await runJob(failedId);
      const outcome = await outcomeOf(callTool(failedId, { tool: "request_job", input: { target: "graphics", instruction: "Add images", dependsOnCurrent: true } }));
      if (!outcome.ok || outcome.result.tool !== "request_job") {
        throw new Error("request_job rejected");
      }
      await finishJob(failedId, "failed", ACCOUNT_LIMIT_ERROR);
      const fixMessage = await postMessage(server, owner, workspaceId, projectId, "@code-reviewer build the module, done right this time");
      const fixId = String(fixMessage.jobId);
      await runJob(fixId);
      await finishJob(fixId, "succeeded");
      return { failed: await jobOf(failedId), waiting: await jobOf(outcome.result.jobId), fix: await jobOf(fixId) };
    }

    it("a message in the thread of the waiting job goes to the coordinator; release_job switches it to the repair and it runs", async () => {
      const { failed, waiting, fix } = await stuckChain();
      await expect.poll(async () => (await jobOf(waiting.id)).queueReason, { timeout: 2000 }).toBe(`Waiting for #${String(failed.number)} (failed)`);

      await postMessage(server, owner, workspaceId, projectId, `Where do we stand here? #${String(failed.number)} was fixed by #${String(fix.number)}`, waiting.threadRootMessageId);
      const latestCoordinator = async (): Promise<string | undefined> =>
        (await server.sql<{ id: string }[]>`SELECT id FROM jobs WHERE coordinator AND recovers_job_id IS NULL ORDER BY number DESC LIMIT 1`)[0]?.id;
      await expect.poll(latestCoordinator, { timeout: 3000 }).toBeDefined();
      const coordinatorId = String(await latestCoordinator());
      const assign = await assignedTo(coordinatorId);
      expect(assign.prompt.instruction).toContain(`A human writes in the thread of job #${String(waiting.number)}`);
      expect(assign.prompt.instruction).toContain(`Predecessors: #${String(failed.number)} (failed).`);
      expect(assign.prompt.instruction).toContain(`already added this message to the task of #${String(waiting.number)}`);
      expect(assign.prompt.team).toContain("mcp__orca__release_job");
      socket.send({ type: "jobStatus", jobId: coordinatorId, status: "running" });
      await expect.poll(async () => (await jobOf(coordinatorId)).status, { timeout: 2000 }).toBe("running");

      const released = await outcomeOf(callTool(coordinatorId, { tool: "release_job", input: { job: waiting.number, from: failed.number, replaceWith: fix.number } }));
      expect(released).toEqual({ ok: true, result: { tool: "release_job", jobNumber: waiting.number, waitingFor: [] } });
      // The coordinator's answer is in the thread of the waiting job.
      callTool(coordinatorId, { tool: "post_message", input: { text: "Done: now waits for the repair." } });
      await finishJob(coordinatorId, "succeeded");
      const thread = await listMessages(server, owner, workspaceId, projectId, `?threadId=${waiting.threadRootMessageId}`);
      expect(thread.messages.some((message) => message.body === `Job #${String(waiting.number)} no longer waits for #${String(failed.number)} and builds on #${String(fix.number)} (changed by the coordinator).`)).toBe(true);
      await expect.poll(async () => (await listMessages(server, owner, workspaceId, projectId, `?threadId=${waiting.threadRootMessageId}`)).messages.some((message) => message.body === "Done: now waits for the repair."), { timeout: 2000 }).toBe(true);

      const next = await assignedTo(waiting.id);
      expect(next.baseBranches).toEqual([fix.branch]);
      // What the human wrote while the job was waiting reaches the agent, after the original task.
      expect(next.prompt.instruction).toMatch(/^Add images\n\nA human added in the thread before the start[^]*Where do we stand here\?/);
    });

    it("release_job only for the coordinator and only for waiting jobs", async () => {
      const { failed, waiting } = await stuckChain();
      const agentJob = String((await postMessage(server, owner, workspaceId, projectId, "@code-reviewer one more thing")).jobId);
      await runJob(agentJob);
      expect(await outcomeOf(callTool(agentJob, { tool: "release_job", input: { job: waiting.number } }))).toMatchObject({ ok: false });
      await finishJob(agentJob, "succeeded");
      const coordinator = String((await postMessage(server, owner, workspaceId, projectId, "@koordinator clean up")).jobId);
      await runJob(coordinator);
      expect(await outcomeOf(callTool(coordinator, { tool: "release_job", input: { job: failed.number } }))).toMatchObject({ ok: false });
      expect(await outcomeOf(callTool(coordinator, { tool: "release_job", input: { job: waiting.number } }))).toMatchObject({ ok: true, result: { waitingFor: [] } });
      await finishJob(coordinator, "succeeded");
    });

    it("close_job closes an obsolete failure without a restart and cancels the waiting job", async () => {
      const { failed, waiting } = await stuckChain();
      const agentJob = String((await postMessage(server, owner, workspaceId, projectId, "@code-reviewer one more thing")).jobId);
      await runJob(agentJob);
      expect(await outcomeOf(callTool(agentJob, { tool: "close_job", input: { job: failed.number, reason: "Done." } }))).toMatchObject({ ok: false });
      await finishJob(agentJob, "succeeded");

      const coordinator = String((await postMessage(server, owner, workspaceId, projectId, "@koordinator close the old jobs")).jobId);
      const assign = await assignedTo(coordinator);
      expect(assign.prompt.team).toContain("mcp__orca__close_job");
      expect(assign.prompt.team).toContain("mcp__orca__close_plan");
      socket.send({ type: "jobStatus", jobId: coordinator, status: "running" });
      await expect.poll(async () => (await jobOf(coordinator)).status, { timeout: 2000 }).toBe("running");
      const before = (await jobsList()).length;

      const closedFailed = await outcomeOf(callTool(coordinator, { tool: "close_job", input: { job: failed.number, reason: "Replaced by the second run." } }));
      expect(closedFailed).toEqual({ ok: true, result: { tool: "close_job", jobNumber: failed.number, cancelled: false, blockedJobs: [waiting.number] } });
      expect(await jobOf(failed.id)).toMatchObject({ status: "failed", closeReason: "Replaced by the second run." });
      expect((await jobOf(failed.id)).closedAt).not.toBeNull();
      expect(await outcomeOf(callTool(coordinator, { tool: "close_job", input: { job: failed.number, reason: "Again." } }))).toMatchObject({ ok: false, error: `Job #${String(failed.number)} is already closed.` });
      expect(await outcomeOf(callTool(coordinator, { tool: "close_job", input: { job: (await jobOf(coordinator)).number, reason: "Ich." } }))).toMatchObject({ ok: false });

      const closedWaiting = await outcomeOf(callTool(coordinator, { tool: "close_job", input: { job: waiting.number, reason: "Images came another way." } }));
      expect(closedWaiting).toEqual({ ok: true, result: { tool: "close_job", jobNumber: waiting.number, cancelled: true, blockedJobs: [] } });
      await expect.poll(async () => (await jobOf(waiting.id)).status, { timeout: 2000 }).toBe("cancelled");
      expect((await jobOf(waiting.id)).closedAt).not.toBeNull();
      // Nothing was restarted.
      expect((await jobsList()).length).toBe(before);
      const thread = await threadOf(waiting.threadRootMessageId);
      expect(thread.some((message) => message.body.includes(`Job #${String(waiting.number)} was`) && message.body.includes("cancelled and closed by the coordinator (#"))).toBe(true);
      await finishJob(coordinator, "succeeded");
    });
  });

  describe("continue_work: a follow-up in the main chat continues an earlier work", () => {
    it("moves the message and the run into the work's thread, where the run then posts and starts tasks", async () => {
      const work = await postMessage(server, owner, workspaceId, projectId, "@koordinator NPCs should walk around");
      const workJob = String(work.jobId);
      await runJob(workJob);
      const step = await outcomeOf(callTool(workJob, { tool: "request_job", input: { target: "code", instruction: "Let NPCs wander", dependsOnCurrent: false } }));
      expect(step).toMatchObject({ ok: true });
      await finishJob(workJob, "succeeded");
      const stepNumber = step.ok && step.result.tool === "request_job" ? step.result.jobNumber : 0;

      const followUp = await postMessage(server, owner, workspaceId, projectId, "If walk frames are missing, codex should deliver them");
      const coordinator = String(followUp.jobId);
      await runJob(coordinator);
      callTool(coordinator, { tool: "post_message", input: { text: "Looking at it." } });
      await expect.poll(async () => (await listMessages(server, owner, workspaceId, projectId, `?threadId=${followUp.id}`)).messages.some((message) => message.body === "Looking at it."), { timeout: 2000 }).toBe(true);

      // Via a step's number: the work is the step's work.
      const outcome = await outcomeOf(callTool(coordinator, { tool: "continue_work", input: { work: stepNumber, reason: "Same NPC walking work." } }));
      expect(outcome).toMatchObject({ ok: true, result: { tool: "continue_work", workJobNumber: (await jobOf(workJob)).number } });
      expect(outcome.ok && outcome.result.tool === "continue_work" ? outcome.result.context.some((line) => line.includes("Let NPCs wander")) : false).toBe(true);

      // The main channel keeps only the work; the follow-up and the run's message are in its thread.
      expect((await listMessages(server, owner, workspaceId, projectId)).messages.map((message) => message.id)).toEqual([work.id]);
      const thread = (await listMessages(server, owner, workspaceId, projectId, `?threadId=${work.id}`)).messages;
      expect(thread.map((message) => message.body)).toEqual(expect.arrayContaining(["If walk frames are missing, codex should deliver them", "Looking at it."]));
      expect(await jobOf(coordinator)).toMatchObject({ workJobId: workJob, workThreadId: work.id });

      // From now on its tasks and messages land in the work's thread too.
      const task = await outcomeOf(callTool(coordinator, { tool: "request_job", input: { target: "code", instruction: "Deliver walk frames", dependsOnCurrent: false } }));
      const taskId = task.ok && task.result.tool === "request_job" ? task.result.jobId : "";
      expect(await jobOf(taskId)).toMatchObject({ workJobId: workJob, workThreadId: work.id });
      expect((await listMessages(server, owner, workspaceId, projectId)).messages).toHaveLength(1);

      // Only once, and not from a thread.
      expect(await outcomeOf(callTool(coordinator, { tool: "continue_work", input: { work: stepNumber, reason: "Again." } }))).toMatchObject({ ok: false });
      await finishJob(coordinator, "succeeded");
    });

    it("refuses unknown jobs and non-coordinator runs", async () => {
      const first = await postMessage(server, owner, workspaceId, projectId, "@koordinator first");
      await runJob(String(first.jobId));
      expect(await outcomeOf(callTool(String(first.jobId), { tool: "continue_work", input: { work: 999, reason: "Nope." } }))).toMatchObject({ ok: false });
      await finishJob(String(first.jobId), "succeeded");
      const agentJob = String((await postMessage(server, owner, workspaceId, projectId, "@code-reviewer one more thing")).jobId);
      await runJob(agentJob);
      expect(await outcomeOf(callTool(agentJob, { tool: "continue_work", input: { work: (await jobOf(String(first.jobId))).number, reason: "Nope." } }))).toMatchObject({ ok: false });
      await finishJob(agentJob, "succeeded");
    });
  });

  describe("Edit, approve and reject a plan (FR-KOOR-04)", () => {
    it("removes subtasks and changes target and task before approval; unknown things are rejected", async () => {
      const { planId, jobId, threadId } = await proposeViaCoordinator([task("sprite", "graphics"), task("code", "code", ["sprite"]), task("test", "code", ["code"])]);
      await finishJob(jobId, "succeeded");
      const bad = await server.request("PUT", `${base()}/plans/${planId}/tasks`, { body: { tasks: [task("sprite", "nobody")] }, cookie: owner });
      expect(bad.status).toBe(400);
      const dangling = await server.request("PUT", `${base()}/plans/${planId}/tasks`, { body: { tasks: [task("code", "code", ["sprite"])] }, cookie: owner });
      expect(dangling.status).toBe(400);

      const res = await server.request("PUT", `${base()}/plans/${planId}/tasks`, {
        body: { tasks: [task("sprite", "code", [], "New task"), task("code", "code", ["sprite"])] },
        cookie: owner,
      });
      expect(res.status).toBe(200);
      const edited = Plan.parse(res.body);
      expect(edited.tasks.map((row) => row.key)).toEqual(["sprite", "code"]);
      expect(edited.tasks[0]).toMatchObject({ target: "code", instruction: "New task" });
      const thread = await threadOf(threadId);
      expect(thread.some((message) => message.body.includes("New task"))).toBe(true);
    });

    it("allows editing only for owners, admins and the requester", async () => {
      const { planId, jobId } = await proposeViaCoordinator([task("a", "code")]);
      await finishJob(jobId, "succeeded");
      const mia = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
      const res = await server.request("PUT", `${base()}/plans/${planId}/tasks`, { body: { tasks: [task("a", "graphics")] }, cookie: mia.cookie });
      expect(res.status).toBe(409);
      expect((await planOf(planId, mia.cookie)).canEdit).toBe(false);
    });

    it("allows no change after approval", async () => {
      const { planId, jobId } = await proposeViaCoordinator([task("a", "code")]);
      await finishJob(jobId, "succeeded");
      await server.request("POST", `${base()}/plans/${planId}/approve`, { body: {}, cookie: owner });
      const res = await server.request("PUT", `${base()}/plans/${planId}/tasks`, { body: { tasks: [task("a", "graphics")] }, cookie: owner });
      expect(res.status).toBe(409);
      const again = await server.request("POST", `${base()}/plans/${planId}/approve`, { body: {}, cookie: owner });
      expect(again.status).toBe(409);
    });

    it("announces the proposing job live when its plan is approved, rejected or closed", async () => {
      const approved = await proposeViaCoordinator([task("a", "code")]);
      await finishJob(approved.jobId, "succeeded");
      const rejected = await proposeViaCoordinator([task("a", "code")]);
      await finishJob(rejected.jobId, "succeeded");
      const closed = await proposeViaCoordinator([task("a", "code")]);
      await finishJob(closed.jobId, "succeeded");
      const cleanUp = String((await postMessage(server, owner, workspaceId, projectId, "@koordinator clean up")).jobId);
      await runJob(cleanUp);
      const closedNumber = (await jobOf(closed.jobId)).number;

      const live = await livePlanStatus();
      try {
        expect((await server.request("POST", `${base()}/plans/${rejected.planId}/reject`, { body: {}, cookie: owner })).status).toBeLessThan(300);
        await expect.poll(() => live.byJob.get(rejected.jobId), { timeout: 3000 }).toBe("rejected");
        expect(await outcomeOf(callTool(cleanUp, { tool: "close_plan", input: { plan: closedNumber, reason: "Replaced." } }))).toMatchObject({ ok: true });
        await expect.poll(() => live.byJob.get(closed.jobId), { timeout: 3000 }).toBe("rejected");
        expect((await server.request("POST", `${base()}/plans/${approved.planId}/approve`, { body: {}, cookie: owner })).status).toBeLessThan(300);
        await expect.poll(() => live.byJob.get(approved.jobId), { timeout: 3000 }).toBe("executing");
      } finally {
        live.close();
      }
    });

    it("rejecting ends the plan without jobs and leaves a notice in the thread", async () => {
      const { planId, jobId, threadId } = await proposeViaCoordinator([task("a", "code")]);
      await finishJob(jobId, "succeeded");
      const res = await server.request("POST", `${base()}/plans/${planId}/reject`, { body: {}, cookie: owner });
      expect(Plan.parse(res.body).status).toBe("rejected");
      expect(await jobsList()).toHaveLength(1);
      expect((await threadOf(threadId)).some((message) => message.body.startsWith("Plan rejected"))).toBe(true);
    });
  });

  describe("Report back: results of request_job tasks go back to the coordinator", () => {
    /** `@koordinator` brainstorms: places two tasks without a plan and ends. Returns coordinator job, thread and task ids. */
    async function brainstorm(): Promise<{ coordinatorId: string; threadId: string; taskIds: string[] }> {
      const message = await postMessage(server, owner, workspaceId, projectId, "@koordinator I need 2 image proposals for the title screen");
      const coordinatorId = String(message.jobId);
      await runJob(coordinatorId);
      const taskIds: string[] = [];
      for (const index of [1, 2]) {
        const outcome = await outcomeOf(callTool(coordinatorId, { tool: "request_job", input: { target: "graphics", title: `Image proposal ${String(index)}`, instruction: `Draw proposal ${String(index)}.`, dependsOnCurrent: false } }));
        taskIds.push(outcome.ok && outcome.result.tool === "request_job" ? outcome.result.jobId : "");
      }
      return { coordinatorId, threadId: message.id, taskIds };
    }

    async function coordinatorJobs(): Promise<Job[]> {
      return (await jobsList()).filter((job) => job.agentHandle === "koordinator");
    }

    it("continues the coordinator in the same thread once all tasks have ended, once", async () => {
      const { coordinatorId, threadId, taskIds } = await brainstorm();
      await finishJob(coordinatorId, "succeeded");
      const [first, second] = taskIds;
      if (first === undefined || second === undefined) {
        throw new Error("tasks missing");
      }
      await runJob(first);
      await finishJob(first, "succeeded");
      // One task is still open: no continuation yet.
      expect(await coordinatorJobs()).toHaveLength(1);
      await runJob(second);
      await finishJob(second, "succeeded");
      await expect.poll(async () => (await coordinatorJobs()).length, { timeout: 3000 }).toBe(2);
      const continuation = (await coordinatorJobs()).find((job) => job.id !== coordinatorId);
      const numbers = await Promise.all(taskIds.map(async (id) => (await jobOf(id)).number));
      const assignment = await assignedTo(String(continuation?.id));
      expect(assignment.prompt.instruction).toContain(`#${String(numbers[0])} @artist: Image proposal 1 (succeeded)`);
      expect(assignment.prompt.instruction).toContain("mcp__orca__ask_human");
      expect(assignment.prompt.instruction).toContain("I need 2 image proposals");
      const root = (await threadOf(threadId)).find((message) => message.body.startsWith("Results of"));
      expect(root?.body).toBe(`Results of #${String(numbers[0])}, #${String(numbers[1])} are back; @koordinator continues as #${String(continuation?.number)}.`);
      expect(root?.threadId).toBe(threadId);
      // A human reply in the thread continues from the report-back run.
      await finishJob(String(continuation?.id), "succeeded");
      expect(await coordinatorJobs()).toHaveLength(2);
    });

    it("waits for the coordinator itself if the tasks end first", async () => {
      const { coordinatorId, taskIds } = await brainstorm();
      for (const id of taskIds) {
        await server.sql`UPDATE jobs SET status = 'succeeded', finished_at = now() WHERE id = ${id}`;
      }
      expect(await coordinatorJobs()).toHaveLength(1);
      await finishJob(coordinatorId, "succeeded");
      await expect.poll(async () => (await coordinatorJobs()).length, { timeout: 3000 }).toBe(2);
    });

    it("a coordinator that placed no tasks is not continued", async () => {
      const message = await postMessage(server, owner, workspaceId, projectId, "@koordinator ideas for the logo?");
      const coordinatorId = String(message.jobId);
      await runJob(coordinatorId);
      await finishJob(coordinatorId, "succeeded");
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(await coordinatorJobs()).toHaveLength(1);
    });
  });

  describe("request_job (FR-MCP-04)", () => {
    async function runningJob(text = "@code-reviewer check the module"): Promise<string> {
      const message = await postMessage(server, owner, workspaceId, projectId, text);
      const jobId = String(message.jobId);
      await runJob(jobId);
      return jobId;
    }

    it("creates a task for the target, attributed to the requester, and waits for the current job", async () => {
      const origin = await runningJob();
      const requestId = callTool(origin, { tool: "request_job", input: { target: "graphics", instruction: "A sprite", dependsOnCurrent: true } });
      const outcome = await outcomeOf(requestId);
      expect(outcome.ok && outcome.result.tool === "request_job").toBe(true);
      const jobId = outcome.ok && outcome.result.tool === "request_job" ? outcome.result.jobId : "";
      const requested = await jobOf(jobId);
      const originJob = await jobOf(origin);
      expect(requested).toMatchObject({ agentHandle: "artist", createdByName: "Ada Admin", requestedByJobId: origin, status: "queued" });
      expect(requested.queueReason).toBe(`Waiting for #${String(originJob.number)}`);
      // The task is a sub-task in the requester's thread.
      const root = (await threadOf(originJob.threadRootMessageId)).find((message) => message.body.startsWith("Task from @code-reviewer"));
      expect(root).toMatchObject({ kind: "agent", body: "Task from @code-reviewer: A sprite", threadId: originJob.threadRootMessageId });
      expect(requested).toMatchObject({ workJobId: origin, workThreadId: originJob.threadRootMessageId });

      // The requester ends successfully: the task starts.
      await finishJob(origin, "succeeded");
      // The job gets the branch of the successful predecessor as its base.
      const assigned = await assignedTo(jobId);
      expect(assigned.baseBranches).toEqual([originJob.branch]);
    });

    it("without dependsOnCurrent the task starts by the queue logic, not after the requester", async () => {
      const origin = await runningJob();
      const outcome = await outcomeOf(callTool(origin, { tool: "request_job", input: { dependsOnCurrent: false, target: "graphics", instruction: "Immediately" } }));
      const jobId = outcome.ok && outcome.result.tool === "request_job" ? outcome.result.jobId : "";
      const requested = await jobOf(jobId);
      expect(requested.queueReason).not.toContain("Waiting for");
    });

    it("at most 10 tasks per job", async () => {
      const origin = await runningJob();
      for (let index = 0; index < 10; index += 1) {
        const outcome = await outcomeOf(callTool(origin, { tool: "request_job", input: { dependsOnCurrent: false, target: "graphics", instruction: `Task ${String(index)}` } }));
        expect(outcome.ok).toBe(true);
      }
      const eleventh = await outcomeOf(callTool(origin, { tool: "request_job", input: { dependsOnCurrent: false, target: "graphics", instruction: "too many" } }));
      expect(eleventh).toEqual({ ok: false, error: "This job has already placed 10 tasks; more are not allowed." });
    });

    it("at most three levels: a task of depth 3 may not place another", async () => {
      const origin = await runningJob();
      await server.sql`UPDATE jobs SET request_depth = 3 WHERE id = ${origin}`;
      const outcome = await outcomeOf(callTool(origin, { tool: "request_job", input: { dependsOnCurrent: false, target: "graphics", instruction: "Deep" } }));
      expect(outcome.ok).toBe(false);
      expect(outcome.ok ? "" : outcome.error).toContain("too deep");
    });

    it("reports unknown targets and repositories", async () => {
      const origin = await runningJob();
      expect(await outcomeOf(callTool(origin, { tool: "request_job", input: { dependsOnCurrent: false, target: "nobody", instruction: "x" } }))).toMatchObject({ ok: false });
      expect(await outcomeOf(callTool(origin, { tool: "request_job", input: { dependsOnCurrent: false, target: "graphics", instruction: "x", repositories: ["missing"] } }))).toMatchObject({ ok: false });
    });
  });

  describe("Reassigning waiting jobs (FR-KOOR-04)", () => {
    it("a waiting job can be assigned to another agent by its creator", async () => {
      await postMessage(server, owner, workspaceId, projectId, "@code-reviewer first task");
      const waiting = await postMessage(server, owner, workspaceId, projectId, "@code-reviewer second task");
      const jobId = String(waiting.jobId);
      expect(await jobOf(jobId)).toMatchObject({ status: "queued" });
      const res = await server.request("POST", `${base()}/jobs/${jobId}/retarget`, { body: { target: "graphics" }, cookie: owner });
      expect(res.status).toBe(200);
      expect(Job.parse(res.body)).toMatchObject({ agentHandle: "artist", teamName: "Graphics" });
    });

    it("members without rights may not reassign; running jobs cannot be reassigned", async () => {
      const running = await postMessage(server, owner, workspaceId, projectId, "@code-reviewer running");
      await runJob(String(running.jobId));
      const waiting = await postMessage(server, owner, workspaceId, projectId, "@code-reviewer waiting");
      const mia = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
      const denied = await server.request("POST", `${base()}/jobs/${String(waiting.jobId)}/retarget`, { body: { target: "graphics" }, cookie: mia.cookie });
      expect(denied.status).toBe(403);
      const conflict = await server.request("POST", `${base()}/jobs/${String(running.jobId)}/retarget`, { body: { target: "graphics" }, cookie: owner });
      expect(conflict.status).toBe(409);
      const unknown = await server.request("POST", `${base()}/jobs/${String(waiting.jobId)}/retarget`, { body: { target: "nobody" }, cookie: owner });
      expect(unknown.status).toBe(400);
    });
  });
});
