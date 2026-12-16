import { ServerStatus, ServerUpdateStatus } from "@orca/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { connectHost, enrollHost, type TestHostSocket } from "./host-client.js";
import { databaseUrl, registerMember, setupAdmin, startServer, type TestServer } from "./helpers.js";
import { agentBody, createProject, createTemplate, instantiate, postMessage, startRunningRunner, teamBody } from "./work-helpers.js";

process.env["ORCA_LOGIN_RATE_LIMIT"] = "1000";
process.env["ORCA_VERSION"] = "1.2.3-test";

describe.skipIf(databaseUrl === undefined)("GET /api/admin/status (with Postgres)", () => {
  let server: TestServer;
  let admin: string;
  let workspaceId: string;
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
    ({ cookie: admin, workspaceId } = await setupAdmin(server));
  });

  async function status(cookie: string): Promise<ServerStatus> {
    const res = await server.request("GET", "/api/admin/status", { cookie });
    expect(res.status).toBe(200);
    return ServerStatus.parse(res.body);
  }

  it("requires sign-in (401) and denies non-admins (403)", async () => {
    expect((await server.request("GET", "/api/admin/status")).status).toBe(401);
    const member = await registerMember(server, admin, workspaceId, "admin", "ben@example.com");
    // Even a workspace admin is not an instance admin.
    expect((await server.request("GET", "/api/admin/status", { cookie: member.cookie })).status).toBe(403);
  });

  it("returns info and counters of a fresh instance", async () => {
    const result = await status(admin);
    expect(result.info.version).toBe("1.2.3-test");
    expect(result.info.nodeVersion).toBe(process.version);
    expect(result.info.database.ok).toBe(true);
    expect(result.info.database.latencyMs).not.toBeNull();
    expect(result.info.database.sizeBytes).toBeGreaterThan(0);
    expect(result.counts).toMatchObject({
      users: 1,
      workspaces: 1,
      projects: 0,
      hosts: { online: 0, total: 0 },
      runners: { starting: 0, running: 0, stopped: 0, failed: 0 },
      jobsLast24h: { finished: 0, failed: 0 },
    });
    expect(result.counts.jobs.queued).toBe(0);
    expect(result.hosts).toEqual([]);
    expect(result.activeJobs).toEqual([]);
    expect(result.recentJobs).toEqual([]);
  });

  it("shows hosts with runners as well as active and recently finished jobs", async () => {
    const projectId = await createProject(server, admin, workspaceId, "Game");
    const template = await createTemplate(server, admin, workspaceId, teamBody({ agents: [agentBody("code-reviewer")] }));
    await instantiate(server, admin, workspaceId, projectId, template.id);
    const host = await enrollHost(server, admin, workspaceId, "Laptop");
    const socket = await connectHost(server, host);
    sockets.push(socket);
    const runnerId = await startRunningRunner(server, admin, workspaceId, projectId, host.hostId, socket);

    await postMessage(server, admin, workspaceId, projectId, "@code-reviewer one");
    await postMessage(server, admin, workspaceId, projectId, "@code-reviewer two");
    // Job 1 is assigned to the runner; we finish job 2 directly in the database (failure after 30 s).
    await server.sql`UPDATE jobs SET status = 'failed', started_at = now() - interval '30 seconds', finished_at = now() WHERE number = 2`;

    const result = await status(admin);
    expect(result.counts.hosts).toEqual({ online: 1, total: 1 });
    expect(result.counts.runners.running).toBe(1);
    expect(result.counts.projects).toBe(1);
    expect(result.counts.jobsLast24h).toEqual({ finished: 1, failed: 1 });
    expect(result.counts.jobs.failed).toBe(1);

    const [hostEntry] = result.hosts;
    expect(hostEntry).toMatchObject({ id: host.hostId, name: "Laptop", status: "online", workspaceId, workspaceName: "First workspace", ownerName: "Ada Admin" });
    expect(hostEntry?.runners).toHaveLength(1);
    expect(hostEntry?.runners[0]).toMatchObject({ id: runnerId, state: "running", policy: "own_only", projectId, projectName: "Game" });
    expect(hostEntry?.runners[0]?.currentJob).toMatchObject({ number: 1 });

    expect(result.activeJobs).toHaveLength(1);
    expect(result.activeJobs[0]).toMatchObject({
      number: 1,
      agentHandle: "code-reviewer",
      projectId,
      projectName: "Game",
      workspaceId,
      workspaceName: "First workspace",
      hostId: host.hostId,
      hostName: "Laptop",
      runnerId,
    });

    expect(result.recentJobs).toHaveLength(1);
    expect(result.recentJobs[0]).toMatchObject({ number: 2, status: "failed" });
    expect(result.recentJobs[0]?.finishedAt).not.toBeNull();
    expect(result.recentJobs[0]?.durationMs).toBeGreaterThanOrEqual(29_000);
  });

  it("limits the recently finished jobs to 20", async () => {
    const projectId = await createProject(server, admin, workspaceId, "Game");
    const template = await createTemplate(server, admin, workspaceId, teamBody({ agents: [agentBody("code-reviewer")] }));
    await instantiate(server, admin, workspaceId, projectId, template.id);
    for (let index = 0; index < 22; index += 1) {
      await postMessage(server, admin, workspaceId, projectId, `@code-reviewer Nr. ${String(index)}`);
    }
    await server.sql`UPDATE jobs SET status = 'succeeded', started_at = now() - interval '1 minute', finished_at = now() - make_interval(secs => number)`;
    const result = await status(admin);
    expect(result.recentJobs).toHaveLength(20);
    expect(result.recentJobs[0]?.number).toBe(1);
    expect(result.activeJobs).toEqual([]);
  });
  it("serves the update notice to instance admins only (check is off in tests)", async () => {
    expect((await server.request("GET", "/api/admin/update")).status).toBe(401);
    const member = await registerMember(server, admin, workspaceId, "admin", "ben@example.com");
    expect((await server.request("GET", "/api/admin/update", { cookie: member.cookie })).status).toBe(403);
    expect((await server.request("POST", "/api/admin/update/check", { cookie: member.cookie, body: {} })).status).toBe(403);
    const res = await server.request("GET", "/api/admin/update", { cookie: admin });
    expect(res.status).toBe(200);
    expect(ServerUpdateStatus.parse(res.body)).toMatchObject({ state: "disabled", currentVersion: "1.2.3-test", latestVersion: null });
    const checked = await server.request("POST", "/api/admin/update/check", { cookie: admin, body: {} });
    expect(checked.status).toBe(200);
    expect(ServerUpdateStatus.parse(checked.body).state).toBe("disabled");
  });
});
