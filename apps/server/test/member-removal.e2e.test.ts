import { HOST_ID_HEADER, Job, Runner } from "@orca/protocol";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { connectHost, enrollHost, helloFor, TestHostSocket } from "./host-client.js";
import { databaseUrl, registerMember, setupAdmin, startServer, type TestServer } from "./helpers.js";
import { agentBody, createProject, createTemplate, instantiate, postMessage, runnersOf, startRunningRunner, teamBody } from "./work-helpers.js";

process.env["ORCA_LOGIN_RATE_LIMIT"] = "1000";

describe.skipIf(databaseUrl === undefined)("Entfernte Mitglieder und ihre Hosts (mit Postgres)", () => {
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
    await server.truncate();
    ({ cookie: owner, workspaceId } = await setupAdmin(server));
    projectId = await createProject(server, owner, workspaceId);
  });

  afterEach(() => {
    for (const socket of sockets.splice(0)) {
      socket.close();
    }
  });

  const hostsPath = () => `/api/workspaces/${workspaceId}/hosts`;
  const runnersPath = () => `/api/workspaces/${workspaceId}/projects/${projectId}/runners`;

  async function connected(host: Awaited<ReturnType<typeof enrollHost>>): Promise<TestHostSocket> {
    const socket = await connectHost(server, host);
    sockets.push(socket);
    return socket;
  }

  function hostFetch(host: { hostId: string; hostToken: string }, jobId = "00000000-0000-4000-8000-000000000000"): Promise<Response> {
    return fetch(`${server.baseUrl}/api/host/jobs/${jobId}/files`, { headers: { [HOST_ID_HEADER]: host.hostId, authorization: `Bearer ${host.hostToken}` } });
  }

  it("widerruft beim Entfernen eines Mitglieds dessen Hosts: Token ungültig, Socket getrennt, Runner gestoppt, Job neu eingeplant", async () => {
    const member = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
    const host = await enrollHost(server, member.cookie, workspaceId, "Mias Laptop");
    const socket = await connected(host);
    const runnerId = await startRunningRunner(server, member.cookie, workspaceId, projectId, host.hostId, socket);
    await server.request("PATCH", `${runnersPath()}/${runnerId}`, { body: { policy: "everyone" }, cookie: member.cookie });
    const template = await createTemplate(server, owner, workspaceId, teamBody({ agents: [agentBody("code-reviewer")] }));
    await instantiate(server, owner, workspaceId, projectId, template.id);
    const posted = await postMessage(server, owner, workspaceId, projectId, "@code-reviewer bitte prüfen");
    await socket.waitFor("assignJob");
    expect((await hostFetch(host)).status).not.toBe(401);

    const removed = await server.request("DELETE", `/api/workspaces/${workspaceId}/members/${member.userId}`, { cookie: owner });
    expect(removed.status).toBe(200);

    expect(await socket.waitForClose()).toBe(4403);
    expect((await hostFetch(host)).status).toBe(401);
    const rows = await server.sql`SELECT revoked_at FROM hosts WHERE id = ${host.hostId}`;
    expect(rows[0]?.["revoked_at"]).not.toBeNull();
    const runner = (await runnersOf(server, owner, workspaceId, projectId)).find((row) => row.id === runnerId);
    expect(runner?.state).toBe("stopped");
    const job = Job.parse((await server.request("GET", `/api/workspaces/${workspaceId}/projects/${projectId}/jobs/${String(posted.jobId)}`, { cookie: owner })).body);
    expect(job.status).toBe("queued");
    const audit = await server.sql`SELECT action FROM audit_log WHERE action IN ('host.revoked', 'member.removed') `;
    expect(audit.map((row) => String(row["action"])).sort()).toEqual(["host.revoked", "member.removed"]);

    const again = await TestHostSocket.connect(server.baseUrl);
    sockets.push(again);
    again.send(helloFor(host));
    expect((await again.waitFor("reject")).code).toBe("revoked");
  });

  it("behandelt einen Host als widerrufen, dessen Besitzer nicht mehr Mitglied ist (Mitgliedschaft direkt gelöscht)", async () => {
    const member = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
    const host = await enrollHost(server, member.cookie, workspaceId, "Mias Laptop");
    await server.sql`DELETE FROM workspace_members WHERE user_id = ${member.userId}`;
    expect((await hostFetch(host)).status).toBe(401);
    const socket = await TestHostSocket.connect(server.baseUrl);
    sockets.push(socket);
    socket.send(helloFor(host));
    expect((await socket.waitFor("reject")).code).toBe("revoked");
  });

  it("lässt Admins und Owner Hosts und Runner anderer widerrufen bzw. stoppen, normale Mitglieder nicht", async () => {
    const mia = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
    const admin = await registerMember(server, owner, workspaceId, "admin", "admin2@example.com");
    const other = await registerMember(server, owner, workspaceId, "member", "otto@example.com");
    const host = await enrollHost(server, mia.cookie, workspaceId, "Mias Laptop");
    const socket = await connected(host);
    const runnerId = await startRunningRunner(server, mia.cookie, workspaceId, projectId, host.hostId, socket);

    expect((await server.request("POST", `${runnersPath()}/${runnerId}/stop`, { body: {}, cookie: other.cookie })).status).toBe(403);
    expect((await server.request("DELETE", `${hostsPath()}/${host.hostId}`, { cookie: other.cookie })).status).toBe(403);
    // Andere Änderungen bleiben dem Besitzer vorbehalten.
    expect((await server.request("PATCH", `${hostsPath()}/${host.hostId}`, { body: { paused: true }, cookie: admin.cookie })).status).toBe(403);
    expect((await server.request("PATCH", `${runnersPath()}/${runnerId}`, { body: { policy: "everyone" }, cookie: admin.cookie })).status).toBe(403);

    const stopped = await server.request("POST", `${runnersPath()}/${runnerId}/stop`, { body: {}, cookie: admin.cookie });
    expect(stopped.status).toBe(200);
    expect(Runner.parse(stopped.body).state).toBe("stopped");
    await socket.waitFor("stopRunner");

    const revoked = await server.request("DELETE", `${hostsPath()}/${host.hostId}`, { cookie: admin.cookie });
    expect(revoked.status).toBe(200);
    expect(await socket.waitForClose()).toBe(4403);
    expect((await hostFetch(host)).status).toBe(401);
  });

  it("lässt den Owner den Host eines Mitglieds widerrufen", async () => {
    const mia = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
    const host = await enrollHost(server, mia.cookie, workspaceId, "Mias Laptop");
    expect((await server.request("DELETE", `${hostsPath()}/${host.hostId}`, { cookie: owner })).status).toBe(200);
    expect((await server.request("DELETE", `${hostsPath()}/${host.hostId}`, { cookie: owner })).status).toBe(404);
  });
});
