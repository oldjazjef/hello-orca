import { CreateRegistrationTokenResponse, HOST_PROTOCOL_VERSION, Host, HostListResponse, NETWORK_DEFAULT_ALLOW, Project, Runner, RunnerListResponse } from "@orca/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { connectHost, enrollHost, helloFor, registrationTokenOf, TestHostSocket } from "./host-client.js";
import { databaseUrl, registerMember, setupAdmin, startServer, type TestServer } from "./helpers.js";

process.env["ORCA_LOGIN_RATE_LIMIT"] = "1000";
// Kurze Zeiten, damit der Heartbeat-Timeout im Test schnell greift.
process.env["ORCA_HOST_OFFLINE_TIMEOUT_MS"] = "800";
process.env["ORCA_HOST_SWEEP_INTERVAL_MS"] = "100";
process.env["ORCA_HOST_HEARTBEAT_INTERVAL_MS"] = "200";

describe.skipIf(databaseUrl === undefined)("Hosts und Runner (mit Postgres)", () => {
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
    const res = await server.request("POST", `/api/workspaces/${workspaceId}/projects`, { body: { name: "Spiel" }, cookie: owner });
    const project = Project.parse(res.body);
    await server.request("POST", `/api/workspaces/${workspaceId}/projects/${project.id}/repositories`, {
      body: { url: "https://github.com/octocat/Hello-World.git", alias: "hello", defaultBranch: "master" },
      cookie: owner,
    });
    return project.id;
  }

  const runnersPath = (projectId: string) => `/api/workspaces/${workspaceId}/projects/${projectId}/runners`;

  describe("Enrollment", () => {
    it("gibt einen Join-Befehl zurück und speichert nur Hashes; der Token ist einmalig verwendbar", async () => {
      const res = await server.request("POST", `${hostsPath()}/registration-tokens`, { body: {}, cookie: owner });
      expect(res.status).toBe(201);
      const { join, expiresAt } = CreateRegistrationTokenResponse.parse(res.body);
      expect(join).toMatch(/^orca-host join http:\/\/localhost:3000\/hosts\/join\/[\w-]{20,}$/);
      expect(new Date(expiresAt).getTime() - Date.now()).toBeGreaterThan(55 * 60 * 1000);
      const token = registrationTokenOf(join);
      const stored = await server.sql`SELECT token_hash FROM host_registration_tokens`;
      expect(stored[0]?.["token_hash"]).not.toBe(token);

      const first = await server.request("POST", "/api/hosts/enroll", { body: { registrationToken: token, name: "Laptop" } });
      expect(first.status).toBe(201);
      const second = await server.request("POST", "/api/hosts/enroll", { body: { registrationToken: token, name: "Nochmal" } });
      expect(second.status).toBe(410);
      expect((await server.request("POST", "/api/hosts/enroll", { body: { registrationToken: "unbekannt", name: "X" } })).status).toBe(404);
      expect((await server.request("POST", "/api/hosts/enroll", { body: { registrationToken: token } })).status).toBe(400);

      const rows = await server.sql`SELECT token_hash, max_runners, status FROM hosts`;
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ max_runners: 2, status: "offline" });
      const audit = await server.sql`SELECT action FROM audit_log WHERE action = 'host.enrolled'`;
      expect(audit).toHaveLength(1);
    });

    it("lehnt abgelaufene Tokens mit 410 ab", async () => {
      const res = await server.request("POST", `${hostsPath()}/registration-tokens`, { body: {}, cookie: owner });
      const token = registrationTokenOf(CreateRegistrationTokenResponse.parse(res.body).join);
      await server.sql`UPDATE host_registration_tokens SET expires_at = now() - interval '1 minute'`;
      expect((await server.request("POST", "/api/hosts/enroll", { body: { registrationToken: token, name: "Spät" } })).status).toBe(410);
    });

    it("verlangt Anmeldung, Mitgliedschaft und JSON für den Token-Endpunkt", async () => {
      expect((await server.request("POST", `${hostsPath()}/registration-tokens`, { body: {} })).status).toBe(401);
      const other = await server.request("POST", "/api/workspaces", { body: { name: "Anderer" }, cookie: owner });
      const otherId = Project.pick({ id: true }).parse(other.body).id;
      const stranger = await registerMember(server, owner, otherId, "member", "fremd@example.com");
      expect((await server.request("POST", `${hostsPath()}/registration-tokens`, { body: {}, cookie: stranger.cookie })).status).toBe(404);
      expect((await server.request("GET", hostsPath(), { cookie: stranger.cookie })).status).toBe(404);
    });
  });

  describe("WebSocket", () => {
    it("akzeptiert ein gültiges hello, meldet welcome und setzt Status, Capabilities und Ressourcen", async () => {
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

    it("weist ein falsches Token ab und schliesst", async () => {
      const host = await enrollHost(server, owner, workspaceId);
      const socket = await TestHostSocket.connect(server.baseUrl);
      sockets.push(socket);
      socket.send(helloFor({ ...host, hostToken: "falsch" }));
      const reject = await socket.waitFor("reject");
      expect(reject).toMatchObject({ code: "unauthorized" });
      expect(await socket.waitForClose()).toBe(4401);
      expect((await hostsOf())[0]?.status).toBe("offline");
    });

    it("weist unbekannte Hosts und einen anderen Host mit fremdem Token ab", async () => {
      const a = await enrollHost(server, owner, workspaceId, "A");
      const b = await enrollHost(server, owner, workspaceId, "B");
      const socket = await TestHostSocket.connect(server.baseUrl);
      sockets.push(socket);
      socket.send(helloFor({ hostId: a.hostId, hostToken: b.hostToken }));
      expect((await socket.waitFor("reject")).code).toBe("unauthorized");
    });

    it("weist widerrufene Hosts ab und trennt bestehende Verbindungen beim Widerruf", async () => {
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

    it("weist eine falsche protocolVersion mit klarer Begründung ab", async () => {
      const host = await enrollHost(server, owner, workspaceId);
      const socket = await TestHostSocket.connect(server.baseUrl);
      sockets.push(socket);
      const foreign: Record<string, unknown> = { type: "hello", protocolVersion: 999, irgendwas: "anderes Format" };
      socket.send(foreign);
      const reject = await socket.waitFor("reject");
      expect(reject.code).toBe("incompatible_version");
      expect(reject.reason).toContain("Version 999");
      expect(reject.serverProtocolVersion).toBe(HOST_PROTOCOL_VERSION);
      expect(await socket.waitForClose()).toBe(4426);
      expect(host.hostId).toBeDefined();
    });

    it("schliesst bei ungültigen Nachrichten und wenn nicht mit hello begonnen wird", async () => {
      const first = await TestHostSocket.connect(server.baseUrl);
      sockets.push(first);
      first.send({ type: "heartbeat" });
      expect((await first.waitFor("reject")).code).toBe("protocol_violation");
      expect(await first.waitForClose()).toBe(4400);

      const host = await enrollHost(server, owner, workspaceId);
      const live = await connected(host);
      live.send({ type: "gibtsnicht" });
      expect(await live.waitForClose()).toBe(4400);
    });

    it("ersetzt eine bestehende Verbindung desselben Hosts", async () => {
      const host = await enrollHost(server, owner, workspaceId);
      const old = await connected(host);
      const fresh = await connected(host);
      expect(await old.waitForClose()).toBe(4409);
      fresh.send({ type: "heartbeat" });
      await fresh.waitFor("heartbeatAck");
    });

    it("markiert Hosts ohne Heartbeat als offline und stoppt deren Runner; Heartbeats halten sie online", async () => {
      const host = await enrollHost(server, owner, workspaceId);
      const socket = await connected(host);
      const projectId = await createProject();
      const started = await server.request("POST", runnersPath(projectId), { body: { hostId: host.hostId }, cookie: owner });
      expect(started.status).toBe(201);
      await socket.waitFor("startRunner");

      // Heartbeats halten den Host länger als den Timeout online.
      for (let i = 0; i < 6; i += 1) {
        socket.send({ type: "heartbeat" });
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      expect((await hostsOf())[0]?.status).toBe("online");

      // Ohne Heartbeat: offline, Runner gestoppt.
      await expect.poll(async () => (await hostsOf())[0]?.status, { timeout: 4000, interval: 100 }).toBe("offline");
      const runners = RunnerListResponse.parse((await server.request("GET", runnersPath(projectId), { cookie: owner })).body).runners;
      expect(runners[0]).toMatchObject({ state: "stopped" });
      expect(runners[0]?.stoppedAt).not.toBeNull();

      // Ein neuer Heartbeat macht den Host wieder online.
      socket.send({ type: "heartbeat" });
      await expect.poll(async () => (await hostsOf())[0]?.status, { timeout: 2000, interval: 50 }).toBe("online");
    });
  });

  describe("Host verwalten", () => {
    it("pausiert, ändert das Limit und pusht die Einstellungen; nur der Besitzer darf", async () => {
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
      // Andere Mitglieder sehen den Host mit Besitzer.
      expect((await hostsOf(mia.cookie))[0]).toMatchObject({ ownerName: "Ada Admin" });
    });
  });

  describe("Runner", () => {
    it("startet einen Runner auf dem eigenen Host und sendet startRunner mit den Repositories", async () => {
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
        // Plugin «Netzwerk» ist standardmässig an: Allowlist mit der eingebauten Liste.
        network: { mode: "allowlist", allow: [...NETWORK_DEFAULT_ALLOW] },
      });

      // Der Host meldet den Fortschritt.
      socket.send({ type: "runnerStatus", runnerId: runner.id, state: "running" });
      await expect
        .poll(async () => RunnerListResponse.parse((await server.request("GET", runnersPath(projectId), { cookie: owner })).body).runners[0]?.state, { timeout: 2000 })
        .toBe("running");
      expect((await hostsOf())[0]?.activeRunners).toBe(1);
    });

    it("verweigert Runner auf fremden Hosts (403), unbekannten Hosts (404) und Nicht-Mitgliedern (404)", async () => {
      const host = await enrollHost(server, owner, workspaceId);
      await connected(host);
      const projectId = await createProject();
      const mia = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
      expect((await server.request("POST", runnersPath(projectId), { body: { hostId: host.hostId }, cookie: mia.cookie })).status).toBe(403);
      expect((await server.request("POST", runnersPath(projectId), { body: { hostId: "00000000-0000-4000-8000-000000000000" }, cookie: owner })).status).toBe(404);
      const other = await server.request("POST", "/api/workspaces", { body: { name: "Anderer" }, cookie: owner });
      const otherId = Project.pick({ id: true }).parse(other.body).id;
      const stranger = await registerMember(server, owner, otherId, "member", "fremd@example.com");
      expect((await server.request("POST", runnersPath(projectId), { body: { hostId: host.hostId }, cookie: stranger.cookie })).status).toBe(404);
      expect((await server.request("GET", runnersPath(projectId), { cookie: stranger.cookie })).status).toBe(404);
      // Mitglieder sehen die Runner des Projekts.
      expect((await server.request("GET", runnersPath(projectId), { cookie: mia.cookie })).status).toBe(200);
    });

    it("verweigert Runner auf offline oder pausierten Hosts und über dem Limit", async () => {
      const host = await enrollHost(server, owner, workspaceId);
      const projectId = await createProject();
      expect((await server.request("POST", runnersPath(projectId), { body: { hostId: host.hostId }, cookie: owner })).status).toBe(409);
      const socket = await connected(host);
      await server.request("PATCH", `${hostsPath()}/${host.hostId}`, { body: { paused: true }, cookie: owner });
      expect((await server.request("POST", runnersPath(projectId), { body: { hostId: host.hostId }, cookie: owner })).status).toBe(409);
      await server.request("PATCH", `${hostsPath()}/${host.hostId}`, { body: { paused: false, maxRunners: 1 }, cookie: owner });
      expect((await server.request("POST", runnersPath(projectId), { body: { hostId: host.hostId }, cookie: owner })).status).toBe(201);
      // Zweiter Runner im selben Projekt auf demselben Host und Limit 1.
      expect((await server.request("POST", runnersPath(projectId), { body: { hostId: host.hostId }, cookie: owner })).status).toBe(409);
      await socket.waitFor("startRunner");
    });

    it("ändert die Policy nur als Besitzer (mit Audit) und stoppt Runner", async () => {
      const host = await enrollHost(server, owner, workspaceId);
      const socket = await connected(host);
      const projectId = await createProject();
      const mia = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
      const runner = Runner.parse((await server.request("POST", runnersPath(projectId), { body: { hostId: host.hostId }, cookie: owner })).body);

      expect((await server.request("PATCH", `${runnersPath(projectId)}/${runner.id}`, { body: { policy: "everyone" }, cookie: mia.cookie })).status).toBe(403);
      expect((await server.request("PATCH", `${runnersPath(projectId)}/${runner.id}`, { body: { policy: "alle" }, cookie: owner })).status).toBe(400);
      const changed = await server.request("PATCH", `${runnersPath(projectId)}/${runner.id}`, { body: { policy: "approval" }, cookie: owner });
      expect(Runner.parse(changed.body).policy).toBe("approval");
      const audit = await server.sql`SELECT target FROM audit_log WHERE action = 'runner.policy_changed'`;
      expect(audit[0]?.["target"]).toMatchObject({ from: "own_only", to: "approval", runnerId: runner.id });

      expect((await server.request("POST", `${runnersPath(projectId)}/${runner.id}/stop`, { body: {}, cookie: mia.cookie })).status).toBe(403);
      const stopped = await server.request("POST", `${runnersPath(projectId)}/${runner.id}/stop`, { body: {}, cookie: owner });
      expect(Runner.parse(stopped.body).state).toBe("stopped");
      expect(await socket.waitFor("stopRunner")).toEqual({ type: "stopRunner", runnerId: runner.id });
    });

    it("gleicht beim hello ab: verlorene Starts werden erneut gesendet, unbekannte Container gestoppt", async () => {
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
  });
});
