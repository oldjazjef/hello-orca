import { CreateRegistrationTokenResponse, HOST_PROTOCOL_VERSION, Host, HostListResponse, NETWORK_DEFAULT_ALLOW, Project, Runner, RunnerListResponse } from "@orca/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { connectHost, enrollHost, helloFor, registrationTokenOf, TestHostSocket } from "./host-client.js";
import { databaseUrl, registerMember, setupAdmin, startServer, type TestServer } from "./helpers.js";

process.env["ORCA_LOGIN_RATE_LIMIT"] = "1000";
// Short times so that the heartbeat timeout takes effect quickly in the test.
process.env["ORCA_HOST_OFFLINE_TIMEOUT_MS"] = "800";
process.env["ORCA_HOST_RELEASE_TIMEOUT_MS"] = "3000";
process.env["ORCA_HOST_SWEEP_INTERVAL_MS"] = "100";
process.env["ORCA_HOST_HEARTBEAT_INTERVAL_MS"] = "200";

describe.skipIf(databaseUrl === undefined)("Hosts and runners (with Postgres)", () => {
  let server: TestServer;
  let owner: string;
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
    ({ cookie: owner, workspaceId } = await setupAdmin(server));
  });

  const hostsPath = () => `/api/workspaces/${workspaceId}/hosts`;

  async function connected(host: Awaited<ReturnType<typeof enrollHost>>): Promise<TestHostSocket> {
    const socket = await connectHost(server, host);
    sockets.push(socket);
    return socket;
  }

  async function hostsOf(cookie = owner): Promise<Host[]> {
    return HostListResponse.parse((await server.request("GET", hostsPath(), { cookie })).body).hosts;
  }

  async function createProject(): Promise<string> {
    const res = await server.request("POST", `/api/workspaces/${workspaceId}/projects`, { body: { name: "Game" }, cookie: owner });
    const project = Project.parse(res.body);
    await server.request("POST", `/api/workspaces/${workspaceId}/projects/${project.id}/repositories`, {
      body: { url: "https://github.com/octocat/Hello-World.git", alias: "hello", defaultBranch: "master" },
      cookie: owner,
    });
    return project.id;
  }

  const runnersPath = (projectId: string) => `/api/workspaces/${workspaceId}/projects/${projectId}/runners`;

  describe("Enrollment", () => {
    it("returns a join command and stores only hashes; the token can be used once", async () => {
      const res = await server.request("POST", `${hostsPath()}/registration-tokens`, { body: {}, cookie: owner });
      expect(res.status).toBe(201);
      const { join, expiresAt } = CreateRegistrationTokenResponse.parse(res.body);
      expect(join).toMatch(/^orca-host join http:\/\/localhost:3000\/hosts\/join\/[\w-]{20,}$/);
      const { setup } = CreateRegistrationTokenResponse.parse(res.body);
      const link = join.replace(/^orca-host join /, "");
      // The test server runs as version "dev": script from main, images tagged latest.
      expect(setup.unix).toBe(`curl -fsSL https://raw.githubusercontent.com/oldjazjef/hello-orca/main/docker/orca-host.sh | bash -s -- setup '${link}' --version latest`);
      expect(setup.windows).toBe(
        `& ([scriptblock]::Create((irm https://raw.githubusercontent.com/oldjazjef/hello-orca/main/docker/orca-host.ps1))) setup '${link}' -Version latest`,
      );
      expect(new Date(expiresAt).getTime() - Date.now()).toBeGreaterThan(55 * 60 * 1000);
      const token = registrationTokenOf(join);
      const stored = await server.sql`SELECT token_hash FROM host_registration_tokens`;
      expect(stored[0]?.["token_hash"]).not.toBe(token);

      const first = await server.request("POST", "/api/hosts/enroll", { body: { registrationToken: token, name: "Laptop" } });
      expect(first.status).toBe(201);
      const second = await server.request("POST", "/api/hosts/enroll", { body: { registrationToken: token, name: "Again" } });
      expect(second.status).toBe(410);
      expect((await server.request("POST", "/api/hosts/enroll", { body: { registrationToken: "unknown", name: "X" } })).status).toBe(404);
      expect((await server.request("POST", "/api/hosts/enroll", { body: { registrationToken: token } })).status).toBe(400);

      const rows = await server.sql`SELECT token_hash, max_runners, status FROM hosts`;
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ max_runners: 2, status: "offline" });
      const audit = await server.sql`SELECT action FROM audit_log WHERE action = 'host.enrolled'`;
      expect(audit).toHaveLength(1);
    });

    it("rejects expired tokens with 410", async () => {
      const res = await server.request("POST", `${hostsPath()}/registration-tokens`, { body: {}, cookie: owner });
      const token = registrationTokenOf(CreateRegistrationTokenResponse.parse(res.body).join);
      await server.sql`UPDATE host_registration_tokens SET expires_at = now() - interval '1 minute'`;
      expect((await server.request("POST", "/api/hosts/enroll", { body: { registrationToken: token, name: "Late" } })).status).toBe(410);
    });

    it("requires sign-in, membership and JSON for the token endpoint", async () => {
      expect((await server.request("POST", `${hostsPath()}/registration-tokens`, { body: {} })).status).toBe(401);
      const other = await server.request("POST", "/api/workspaces", { body: { name: "Other" }, cookie: owner });
      const otherId = Project.pick({ id: true }).parse(other.body).id;
      const stranger = await registerMember(server, owner, otherId, "member", "stranger@example.com");
      expect((await server.request("POST", `${hostsPath()}/registration-tokens`, { body: {}, cookie: stranger.cookie })).status).toBe(404);
      expect((await server.request("GET", hostsPath(), { cookie: stranger.cookie })).status).toBe(404);
    });
  });

  describe("WebSocket", () => {
    it("accepts a valid hello, reports welcome and sets status, capabilities and resources", async () => {
      const host = await enrollHost(server, owner, workspaceId, "Laptop");
      const socket = await connected(host);
      const welcome = await socket.waitFor("welcome");
      expect(welcome.settings).toEqual({ maxRunners: 2, paused: false });
      expect(welcome.heartbeatIntervalMs).toBe(200);
      const [listed] = await hostsOf();
      expect(listed).toMatchObject({
        name: "Laptop",
        status: "online",
        ownerName: "Ada Admin",
        capabilities: [{ name: "claude", version: "2.0.0" }],
        resources: { cpus: 4, memoryMb: 8192 },
        version: "0.0.0-test",
        activeRunners: 0,
      });
    });

    it("rejects a wrong token and closes", async () => {
      const host = await enrollHost(server, owner, workspaceId);
      const socket = await TestHostSocket.connect(server.baseUrl);
      sockets.push(socket);
      socket.send(helloFor({ ...host, hostToken: "wrong" }));
      const reject = await socket.waitFor("reject");
      expect(reject).toMatchObject({ code: "unauthorized" });
      expect(await socket.waitForClose()).toBe(4401);
      expect((await hostsOf())[0]?.status).toBe("offline");
    });

    it("rejects unknown hosts and another host with a foreign token", async () => {
      const a = await enrollHost(server, owner, workspaceId, "A");
      const b = await enrollHost(server, owner, workspaceId, "B");
      const socket = await TestHostSocket.connect(server.baseUrl);
      sockets.push(socket);
      socket.send(helloFor({ hostId: a.hostId, hostToken: b.hostToken }));
      expect((await socket.waitFor("reject")).code).toBe("unauthorized");
    });

    it("rejects revoked hosts and closes existing connections on revocation", async () => {
      const host = await enrollHost(server, owner, workspaceId);
      const live = await connected(host);
      const removed = await server.request("DELETE", `${hostsPath()}/${host.hostId}`, { body: {}, cookie: owner });
      expect(removed.status).toBe(200);
      expect(await live.waitForClose()).toBe(4403);
      expect(await hostsOf()).toHaveLength(0);

      const again = await TestHostSocket.connect(server.baseUrl);
      sockets.push(again);
      again.send(helloFor(host));
      expect((await again.waitFor("reject")).code).toBe("revoked");
      expect(await again.waitForClose()).toBe(4403);
      const audit = await server.sql`SELECT action FROM audit_log WHERE action = 'host.revoked'`;
      expect(audit).toHaveLength(1);
    });

    it("rejects a wrong protocolVersion with a clear reason", async () => {
      const host = await enrollHost(server, owner, workspaceId);
      const socket = await TestHostSocket.connect(server.baseUrl);
      sockets.push(socket);
      const foreign: Record<string, unknown> = { type: "hello", protocolVersion: 999, anything: "other format" };
      socket.send(foreign);
      const reject = await socket.waitFor("reject");
      expect(reject.code).toBe("incompatible_version");
      expect(reject.reason).toContain("version 999");
      expect(reject.serverProtocolVersion).toBe(HOST_PROTOCOL_VERSION);
      expect(await socket.waitForClose()).toBe(4426);
      expect(host.hostId).toBeDefined();
    });

    it("closes on invalid messages and if it does not start with hello", async () => {
      const first = await TestHostSocket.connect(server.baseUrl);
      sockets.push(first);
      first.send({ type: "heartbeat" });
      expect((await first.waitFor("reject")).code).toBe("protocol_violation");
      expect(await first.waitForClose()).toBe(4400);

      const host = await enrollHost(server, owner, workspaceId);
      const live = await connected(host);
      live.send({ type: "doesnotexist" });
      expect(await live.waitForClose()).toBe(4400);
    });

    it("replaces an existing connection of the same host", async () => {
      const host = await enrollHost(server, owner, workspaceId);
      const old = await connected(host);
      const fresh = await connected(host);
      expect(await old.waitForClose()).toBe(4409);
      fresh.send({ type: "heartbeat" });
      await fresh.waitFor("heartbeatAck");
    });

    it("marks hosts without a heartbeat as offline and stops their runners after a longer silence; heartbeats keep them online", async () => {
      const host = await enrollHost(server, owner, workspaceId);
      const socket = await connected(host);
      const projectId = await createProject();
      const started = await server.request("POST", runnersPath(projectId), { body: { hostId: host.hostId }, cookie: owner });
      expect(started.status).toBe(201);
      await socket.waitFor("startRunner");

      // Heartbeats keep the host online longer than the timeout.
      for (let i = 0; i < 6; i += 1) {
        socket.send({ type: "heartbeat" });
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      expect((await hostsOf())[0]?.status).toBe("online");

      const runnerOf = async () => RunnerListResponse.parse((await server.request("GET", runnersPath(projectId), { cookie: owner })).body).runners[0];
      // Without a heartbeat: offline, but the runner is kept, because the host may only be unreachable for a moment.
      await expect.poll(async () => (await hostsOf())[0]?.status, { timeout: 4000, interval: 100 }).toBe("offline");
      expect((await runnerOf())?.state).toBe("starting");

      // Only after the longer silence is the runner given up.
      await expect.poll(async () => (await runnerOf())?.state, { timeout: 6000, interval: 100 }).toBe("stopped");
      expect((await runnerOf())?.stoppedAt).not.toBeNull();

      // A new heartbeat makes the host online again.
      socket.send({ type: "heartbeat" });
      await expect.poll(async () => (await hostsOf())[0]?.status, { timeout: 2000, interval: 50 }).toBe("online");
    });

    it("does not stop the running container of a host that reports again after a short outage", async () => {
      const host = await enrollHost(server, owner, workspaceId);
      const socket = await connected(host);
      const projectId = await createProject();
      const started = await server.request("POST", runnersPath(projectId), { body: { hostId: host.hostId }, cookie: owner });
      const runnerId = Runner.parse(started.body).id;
      await socket.waitFor("startRunner");
      socket.send({ type: "heartbeat", runners: [{ runnerId, state: "running" }] });
      await socket.waitFor("heartbeatAck");

      await expect.poll(async () => (await hostsOf())[0]?.status, { timeout: 4000, interval: 100 }).toBe("offline");
      const back = await TestHostSocket.connect(server.baseUrl);
      sockets.push(back);
      back.send(helloFor(host, { runners: [{ runnerId, state: "running" }] }));
      await back.waitFor("welcome");
      back.send({ type: "heartbeat", runners: [{ runnerId, state: "running" }] });
      await back.waitFor("heartbeatAck");

      expect((await hostsOf())[0]?.status).toBe("online");
      const runners = RunnerListResponse.parse((await server.request("GET", runnersPath(projectId), { cookie: owner })).body).runners;
      expect(runners[0]).toMatchObject({ id: runnerId, state: "running" });
      expect(back.messages.some((message) => message.type === "stopRunner")).toBe(false);
    });

    it("keeps hosts and runners when the server itself stood still, for example with the computer asleep", async () => {
      const host = await enrollHost(server, owner, workspaceId);
      const socket = await connected(host);
      const projectId = await createProject();
      await server.request("POST", runnersPath(projectId), { body: { hostId: host.hostId }, cookie: owner });
      await socket.waitFor("startRunner");

      // Blocks the whole process longer than the offline timeout: the offline check is due before any heartbeat arrives.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1200);
      await new Promise((resolve) => setTimeout(resolve, 300));
      socket.send({ type: "heartbeat" });
      await new Promise((resolve) => setTimeout(resolve, 300));

      expect((await hostsOf())[0]?.status).toBe("online");
      const runners = RunnerListResponse.parse((await server.request("GET", runnersPath(projectId), { cookie: owner })).body).runners;
      expect(runners[0]?.state).not.toBe("stopped");

      // A host that stays silent afterwards still goes offline.
      await expect.poll(async () => (await hostsOf())[0]?.status, { timeout: 5000, interval: 100 }).toBe("offline");
    });
  });

  describe("Runner list", () => {
    it("shows only the latest ended runner per host, and none next to an active one or on removed hosts", async () => {
      const a = await enrollHost(server, owner, workspaceId, "A");
      const b = await enrollHost(server, owner, workspaceId, "B");
      const projectId = await createProject();
      const otherProjectId = await createProject();
      const insert = async (host: Awaited<ReturnType<typeof enrollHost>>, project: string, state: string, minutesAgo: number): Promise<string> => {
        const [row] = await server.sql`
          INSERT INTO runners (project_id, host_id, owner_user_id, state, error, created_at)
          SELECT ${project}, id, owner_user_id, ${state}::runner_state, ${state === "running" ? null : "The container no longer exists on the host."},
                 now() - ${minutesAgo} * interval '1 minute'
          FROM hosts WHERE id = ${host.hostId} RETURNING id`;
        return String(row?.["id"]);
      };
      const listed = async (project: string): Promise<string[]> =>
        RunnerListResponse.parse((await server.request("GET", runnersPath(project), { cookie: owner })).body).runners.map((runner) => runner.id);

      for (const minutesAgo of [60, 50, 40]) {
        await insert(a, projectId, "stopped", minutesAgo);
      }
      const latestA = await insert(a, projectId, "stopped", 30);
      await insert(b, projectId, "stopped", 20);
      const latestB = await insert(b, projectId, "failed", 10);
      const elsewhere = await insert(a, otherProjectId, "stopped", 90);
      expect(await listed(projectId)).toEqual([latestB, latestA]);
      expect(await listed(otherProjectId)).toEqual([elsewhere]);

      // A new runner replaces the ended one of its host.
      const active = await insert(a, projectId, "running", 5);
      expect(await listed(projectId)).toEqual([active, latestB]);

      await server.request("DELETE", `${hostsPath()}/${b.hostId}`, { body: {}, cookie: owner });
      expect(await listed(projectId)).toEqual([active]);
      // The rows stay, jobs refer to them.
      expect(await server.sql`SELECT id FROM runners`).toHaveLength(8);
    });
  });

  describe("Managing hosts", () => {
    it("pauses, changes the limit and pushes the settings; only the owner may", async () => {
      const host = await enrollHost(server, owner, workspaceId);
      const socket = await connected(host);
      const mia = await registerMember(server, owner, workspaceId, "member", "mia@example.com");

      const paused = await server.request("PATCH", `${hostsPath()}/${host.hostId}`, { body: { paused: true, maxRunners: 5 }, cookie: owner });
      expect(Host.parse(paused.body)).toMatchObject({ status: "paused", maxRunners: 5 });
      const settings = await socket.waitFor("settings");
      expect(settings).toMatchObject({ paused: true, maxRunners: 5 });

      const resumed = await server.request("PATCH", `${hostsPath()}/${host.hostId}`, { body: { paused: false }, cookie: owner });
      expect(Host.parse(resumed.body).status).toBe("online");

      expect((await server.request("PATCH", `${hostsPath()}/${host.hostId}`, { body: { paused: true }, cookie: mia.cookie })).status).toBe(403);
      expect((await server.request("DELETE", `${hostsPath()}/${host.hostId}`, { body: {}, cookie: mia.cookie })).status).toBe(403);
      expect((await server.request("PATCH", `${hostsPath()}/${host.hostId}`, { body: {}, cookie: owner })).status).toBe(400);
      expect((await server.request("PATCH", `${hostsPath()}/${host.hostId}`, { body: { maxRunners: 0 }, cookie: owner })).status).toBe(400);
      // Other members see the host with its owner.
      expect((await hostsOf(mia.cookie))[0]).toMatchObject({ ownerName: "Ada Admin" });
    });
  });

  describe("Runner", () => {
    it("starts a runner on its own host and sends startRunner with the repositories", async () => {
      const host = await enrollHost(server, owner, workspaceId);
      const socket = await connected(host);
      const projectId = await createProject();
      const res = await server.request("POST", runnersPath(projectId), { body: { hostId: host.hostId }, cookie: owner });
      expect(res.status).toBe(201);
      const runner = Runner.parse(res.body);
      expect(runner).toMatchObject({ state: "starting", policy: "own_only", hostName: "Test-Host", ownerName: "Ada Admin" });
      const message = await socket.waitFor("startRunner");
      expect(message).toEqual({
        type: "startRunner",
        runnerId: runner.id,
        projectId,
        repositories: [{ alias: "hello", url: "https://github.com/octocat/Hello-World.git", defaultBranch: "master" }],
        // The "Network" plugin is on by default: allowlist with the built-in list.
        network: { mode: "allowlist", allow: [...NETWORK_DEFAULT_ALLOW] },
      });

      // The host reports progress.
      socket.send({ type: "runnerStatus", runnerId: runner.id, state: "running" });
      await expect
        .poll(async () => RunnerListResponse.parse((await server.request("GET", runnersPath(projectId), { cookie: owner })).body).runners[0]?.state, { timeout: 2000 })
        .toBe("running");
      expect((await hostsOf())[0]?.activeRunners).toBe(1);
    });

    it("denies runners on foreign hosts (403), unknown hosts (404) and non-members (404)", async () => {
      const host = await enrollHost(server, owner, workspaceId);
      await connected(host);
      const projectId = await createProject();
      const mia = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
      expect((await server.request("POST", runnersPath(projectId), { body: { hostId: host.hostId }, cookie: mia.cookie })).status).toBe(403);
      expect((await server.request("POST", runnersPath(projectId), { body: { hostId: "00000000-0000-4000-8000-000000000000" }, cookie: owner })).status).toBe(404);
      const other = await server.request("POST", "/api/workspaces", { body: { name: "Other" }, cookie: owner });
      const otherId = Project.pick({ id: true }).parse(other.body).id;
      const stranger = await registerMember(server, owner, otherId, "member", "stranger@example.com");
      expect((await server.request("POST", runnersPath(projectId), { body: { hostId: host.hostId }, cookie: stranger.cookie })).status).toBe(404);
      expect((await server.request("GET", runnersPath(projectId), { cookie: stranger.cookie })).status).toBe(404);
      // Members see the project's runners.
      expect((await server.request("GET", runnersPath(projectId), { cookie: mia.cookie })).status).toBe(200);
    });

    it("denies runners on offline or paused hosts and above the limit", async () => {
      const host = await enrollHost(server, owner, workspaceId);
      const projectId = await createProject();
      expect((await server.request("POST", runnersPath(projectId), { body: { hostId: host.hostId }, cookie: owner })).status).toBe(409);
      const socket = await connected(host);
      await server.request("PATCH", `${hostsPath()}/${host.hostId}`, { body: { paused: true }, cookie: owner });
      expect((await server.request("POST", runnersPath(projectId), { body: { hostId: host.hostId }, cookie: owner })).status).toBe(409);
      await server.request("PATCH", `${hostsPath()}/${host.hostId}`, { body: { paused: false, maxRunners: 1 }, cookie: owner });
      expect((await server.request("POST", runnersPath(projectId), { body: { hostId: host.hostId }, cookie: owner })).status).toBe(201);
      // Second runner in the same project on the same host and limit 1.
      expect((await server.request("POST", runnersPath(projectId), { body: { hostId: host.hostId }, cookie: owner })).status).toBe(409);
      await socket.waitFor("startRunner");
    });

    it("changes the policy only as the owner (with audit) and stops runners", async () => {
      const host = await enrollHost(server, owner, workspaceId);
      const socket = await connected(host);
      const projectId = await createProject();
      const mia = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
      const runner = Runner.parse((await server.request("POST", runnersPath(projectId), { body: { hostId: host.hostId }, cookie: owner })).body);

      expect((await server.request("PATCH", `${runnersPath(projectId)}/${runner.id}`, { body: { policy: "everyone" }, cookie: mia.cookie })).status).toBe(403);
      expect((await server.request("PATCH", `${runnersPath(projectId)}/${runner.id}`, { body: { policy: "all" }, cookie: owner })).status).toBe(400);
      const changed = await server.request("PATCH", `${runnersPath(projectId)}/${runner.id}`, { body: { policy: "approval" }, cookie: owner });
      expect(Runner.parse(changed.body).policy).toBe("approval");
      const audit = await server.sql`SELECT target FROM audit_log WHERE action = 'runner.policy_changed'`;
      expect(audit[0]?.["target"]).toMatchObject({ from: "own_only", to: "approval", runnerId: runner.id });

      expect((await server.request("POST", `${runnersPath(projectId)}/${runner.id}/stop`, { body: {}, cookie: mia.cookie })).status).toBe(403);
      const stopped = await server.request("POST", `${runnersPath(projectId)}/${runner.id}/stop`, { body: {}, cookie: owner });
      expect(Runner.parse(stopped.body).state).toBe("stopped");
      expect(await socket.waitFor("stopRunner")).toEqual({ type: "stopRunner", runnerId: runner.id });
    });

    it("reconciles on hello: lost starts are sent again, unknown containers stopped", async () => {
      const host = await enrollHost(server, owner, workspaceId);
      const first = await connected(host);
      const projectId = await createProject();
      const runner = Runner.parse((await server.request("POST", runnersPath(projectId), { body: { hostId: host.hostId }, cookie: owner })).body);
      await first.waitFor("startRunner");
      first.close();
      await first.waitForClose();

      const second = await TestHostSocket.connect(server.baseUrl);
      sockets.push(second);
      const stray = "11111111-1111-4111-8111-111111111111";
      second.send(helloFor(host, { runners: [{ runnerId: stray, state: "running" }] }));
      expect((await second.waitFor("startRunner")).runnerId).toBe(runner.id);
      expect(await second.waitFor("stopRunner")).toEqual({ type: "stopRunner", runnerId: stray });
    });

    it("starts a runner again when its container is gone after a restart of the host", async () => {
      const host = await enrollHost(server, owner, workspaceId);
      const first = await connected(host);
      const projectId = await createProject();
      const runner = Runner.parse((await server.request("POST", runnersPath(projectId), { body: { hostId: host.hostId }, cookie: owner })).body);
      await first.waitFor("startRunner");
      first.send({ type: "heartbeat", runners: [{ runnerId: runner.id, state: "running" }] });
      await first.waitFor("heartbeatAck");
      first.close();
      await first.waitForClose();

      const second = await connected(host);
      expect((await second.waitFor("startRunner")).runnerId).toBe(runner.id);
      const list = RunnerListResponse.parse((await server.request("GET", runnersPath(projectId), { cookie: owner })).body).runners;
      expect(list).toMatchObject([{ id: runner.id, state: "starting", error: null, stoppedAt: null }]);
    });

    it("starts runners given up during a long outage again, but not the ones someone stopped", async () => {
      const host = await enrollHost(server, owner, workspaceId);
      const first = await connected(host);
      const lostProject = await createProject();
      const stoppedProject = await createProject();
      const start = async (projectId: string) =>
        Runner.parse((await server.request("POST", runnersPath(projectId), { body: { hostId: host.hostId }, cookie: owner })).body);
      const lost = await start(lostProject);
      const stopped = await start(stoppedProject);
      await server.request("POST", `${runnersPath(stoppedProject)}/${stopped.id}/stop`, { cookie: owner });
      const runnerOf = async (projectId: string) =>
        RunnerListResponse.parse((await server.request("GET", runnersPath(projectId), { cookie: owner })).body).runners[0];
      first.close();
      await first.waitForClose();
      await expect.poll(async () => (await runnerOf(lostProject))?.state, { timeout: 6000, interval: 100 }).toBe("stopped");

      const second = await connected(host);
      expect((await second.waitFor("startRunner")).runnerId).toBe(lost.id);
      expect(await runnerOf(lostProject)).toMatchObject({ id: lost.id, state: "starting", error: null, stoppedAt: null });
      expect((await runnerOf(stoppedProject))?.state).toBe("stopped");
      expect(second.messages.filter((message) => message.type === "startRunner")).toHaveLength(1);
    });
  });
});
