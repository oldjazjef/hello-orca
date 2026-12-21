import { randomUUID } from "node:crypto";
import { type AssignJobMessage, Job } from "@orca/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { connectHost, enrollHost, TestHostSocket, type EnrolledHost } from "./host-client.js";
import { databaseUrl, setupAdmin, startServer, type TestServer } from "./helpers.js";
import { agentBody, createProject, createTemplate, instantiate, postMessage, startRunningRunner, teamBody } from "./work-helpers.js";

// Short check interval and no grace period; the time limit itself stays at the protocol minimum (one hour default).
process.env["ORCA_LOGIN_RATE_LIMIT"] = "1000";
process.env["ORCA_JOB_WATCHDOG_INTERVAL_MS"] = "50";
process.env["ORCA_JOB_WATCHDOG_GRACE_MS"] = "0";
process.env["ORCA_JOB_MAX_TURNS"] = "7";

describe.skipIf(databaseUrl === undefined)("Time and round limit (FR-JOB-09, with Postgres)", () => {
  let server: TestServer;
  let owner: string;
  let workspaceId: string;
  let projectId: string;
  let host: EnrolledHost;
  let socket: TestHostSocket | undefined;

  /** The test host of the running test cases; without a connection an error happened in the setup. */
  function current(): TestHostSocket {
    if (socket === undefined) {
      throw new Error("No test host connected.");
    }
    return socket;
  }

  beforeAll(async () => {
    server = await startServer();
  });

  afterAll(async () => {
    socket?.close();
    await server.close();
  });

  beforeEach(async () => {
    socket?.close();
    await server.truncate();
    ({ cookie: owner, workspaceId } = await setupAdmin(server));
    projectId = await createProject(server, owner, workspaceId);
    const template = await createTemplate(server, owner, workspaceId, teamBody({ agents: [agentBody("code-reviewer")] }));
    await instantiate(server, owner, workspaceId, projectId, template.id);
    host = await enrollHost(server, owner, workspaceId, "Laptop");
    const connected = await connectHost(server, host);
    socket = connected;
    await startRunningRunner(server, owner, workspaceId, projectId, host.hostId, connected);
  });

  it("sends the server's limits to the host (round limit from the configuration)", async () => {
    await postMessage(server, owner, workspaceId, projectId, "@code-reviewer Limits");
    const assigned: AssignJobMessage = await current().waitFor("assignJob");
    expect(assigned.limits).toEqual({ timeoutMs: 3_600_000, maxTurns: 7 });
  });

  it("marks a job without a result after the time limit as failed and stops it on the host", async () => {
    const message = await postMessage(server, owner, workspaceId, projectId, "@code-reviewer hangs");
    const assigned = await current().waitFor("assignJob");
    current().send({ type: "jobStatus", jobId: assigned.jobId, status: "running" });
    await expect.poll(async () => (await server.request("GET", `/api/workspaces/${workspaceId}/projects/${projectId}/jobs/${assigned.jobId}`, { cookie: owner })).status, { timeout: 2000 }).toBe(200);

    // The assignment time is far in the past: the limit is exceeded.
    await server.sql`UPDATE jobs SET assigned_at = now() - interval '2 hours' WHERE id = ${assigned.jobId}`;

    await expect
      .poll(
        async () => {
          const res = await server.request("GET", `/api/workspaces/${workspaceId}/projects/${projectId}/jobs/${assigned.jobId}`, { cookie: owner });
          return Job.parse(res.body).status;
        },
        { timeout: 3000 },
      )
      .toBe("failed");
    const failed = Job.parse((await server.request("GET", `/api/workspaces/${workspaceId}/projects/${projectId}/jobs/${assigned.jobId}`, { cookie: owner })).body);
    expect(failed.error).toBe("Time limit of 3600 seconds exceeded; the host reported no result.");
    const cancel = await current().waitFor("cancelJob");
    expect(cancel).toMatchObject({ type: "cancelJob", jobId: assigned.jobId });
    const thread = await server.request("GET", `/api/workspaces/${workspaceId}/projects/${projectId}/messages?threadId=${message.id}`, { cookie: owner });
    expect(JSON.stringify(thread.body)).toContain("Time limit of 3600 seconds exceeded");
  });

  it("leaves a job without elapsed time and a job with a result untouched", async () => {
    await postMessage(server, owner, workspaceId, projectId, "@code-reviewer runs");
    const running = await current().waitFor("assignJob");
    current().send({ type: "jobStatus", jobId: running.jobId, status: "running" });
    await new Promise((resolve) => setTimeout(resolve, 200));
    const stillRunning = Job.parse((await server.request("GET", `/api/workspaces/${workspaceId}/projects/${projectId}/jobs/${running.jobId}`, { cookie: owner })).body);
    expect(stillRunning.status).toBe("running");

    current().send({ type: "jobResult", jobId: running.jobId, status: "succeeded", repositories: [] });
    await expect.poll(async () => Job.parse((await server.request("GET", `/api/workspaces/${workspaceId}/projects/${projectId}/jobs/${running.jobId}`, { cookie: owner })).body).status, { timeout: 2000 }).toBe("succeeded");
    await server.sql`UPDATE jobs SET assigned_at = now() - interval '2 hours' WHERE id = ${running.jobId}`;
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(Job.parse((await server.request("GET", `/api/workspaces/${workspaceId}/projects/${projectId}/jobs/${running.jobId}`, { cookie: owner })).body).status).toBe("succeeded");
  });

  it("does not count the time the job waited for a human (question or review)", async () => {
    await postMessage(server, owner, workspaceId, projectId, "@code-reviewer asks");
    const assigned = await current().waitFor("assignJob");
    current().send({ type: "jobStatus", jobId: assigned.jobId, status: "running" });
    current().send({ type: "agentRequest", jobId: assigned.jobId, requestId: randomUUID(), call: { tool: "ask_human", input: { question: "Which colour?" } } });
    await expect.poll(async () => Job.parse((await server.request("GET", `/api/workspaces/${workspaceId}/projects/${projectId}/jobs/${assigned.jobId}`, { cookie: owner })).body).status, { timeout: 2000 }).toBe("waiting_for_input");

    // Assigned 2 hours ago, but 90 minutes of it the question was open: 30 minutes of work, below the limit.
    await server.sql`UPDATE jobs SET assigned_at = now() - interval '2 hours' WHERE id = ${assigned.jobId}`;
    await server.sql`UPDATE agent_questions SET created_at = now() - interval '90 minutes' WHERE job_id = ${assigned.jobId}`;
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(Job.parse((await server.request("GET", `/api/workspaces/${workspaceId}/projects/${projectId}/jobs/${assigned.jobId}`, { cookie: owner })).body).status).toBe("waiting_for_input");

    // The question was only open for 30 minutes: 90 minutes of work, over the limit.
    await server.sql`UPDATE agent_questions SET created_at = now() - interval '30 minutes' WHERE job_id = ${assigned.jobId}`;
    await expect.poll(async () => Job.parse((await server.request("GET", `/api/workspaces/${workspaceId}/projects/${projectId}/jobs/${assigned.jobId}`, { cookie: owner })).body).status, { timeout: 3000 }).toBe("failed");
  });
});
