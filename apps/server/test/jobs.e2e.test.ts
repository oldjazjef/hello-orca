import { type AssignJobMessage, type ChatMessage, Job, JobListResponse, ProjectTeamListResponse, Runner, SidebarJobListResponse } from "@orca/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { connectHost, enrollHost, helloFor, TestHostSocket, type EnrolledHost } from "./host-client.js";
import { databaseUrl, registerMember, setupAdmin, startServer, type TestServer } from "./helpers.js";
import { agentBody, createProject, createTemplate, idOf, instantiate, listMessages, postMessage, runnersOf, startRunningRunner, teamBody } from "./work-helpers.js";

process.env["ORCA_LOGIN_RATE_LIMIT"] = "1000";

describe.skipIf(databaseUrl === undefined)("Jobs und Scheduling (mit Postgres)", () => {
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
    // Die Tests gehen von einem Job pro Runner aus; die Parallelität prüfen eigene Tests.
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
      throw new Error(`Job ${String(number)} fehlt`);
    }
    return job;
  }

  async function threadStatuses(rootId: string): Promise<string[]> {
    const list = await listMessages(server, owner, workspaceId, projectId, `?threadId=${rootId}`);
    return list.messages.filter((message) => message.kind === "job_status").map((message) => message.body);
  }

  const assignments = (socket: TestHostSocket): AssignJobMessage[] => socket.messages.filter((message): message is AssignJobMessage => message.type === "assignJob");

  /** Ein Host mit einem Runner; liefert Host, Socket und Runner-ID. */
  async function hostWithRunner(name = "Laptop") {
    const host = await enrollHost(server, owner, workspaceId, name);
    const socket = await connected(host);
    const runnerId = await startRunningRunner(server, owner, workspaceId, projectId, host.hostId, socket);
    return { host, socket, runnerId };
  }

  describe("Anlegen aus Erwähnungen (FR-CHAT-03, FR-JOB-01/02)", () => {
    it("legt einen Job mit Nummer und Branch an; ohne Runner bleibt er in der Queue und der Chat nennt den Grund", async () => {
      const message: ChatMessage = await postMessage(server, owner, workspaceId, projectId, "@code-reviewer prüfe das Modul");
      expect(message.jobId).not.toBeNull();

      const job = await jobByNumber(1);
      expect(job).toMatchObject({
        id: message.jobId,
        number: 1,
        status: "queued",
        branch: "orca/job-1",
        agentHandle: "code-reviewer",
        teamName: "Code",
        instruction: "@code-reviewer prüfe das Modul",
        createdByName: "Ada Admin",
        threadRootMessageId: message.id,
        queueReason: "Kein Runner mit Capability claude verfügbar.",
        usageLimitUntil: null,
        hostName: null,
        runnerId: null,
      });
      expect(await threadStatuses(message.id)).toEqual(["Job #1 wartet: Kein Runner mit Capability claude verfügbar."]);

      // Ein zweiter Auslöser ohne neuen Grund erzeugt keine weitere Chat-Nachricht.
      await server.request("GET", jobsPath(), { cookie: owner });
      expect(await threadStatuses(message.id)).toHaveLength(1);
    });

    it("erwähnt ein Team, startet der erste Agent des Teams den Job", async () => {
      const template = await createTemplate(server, owner, workspaceId, teamBody({ name: "Grafik", handle: "grafik", agents: [agentBody("sprite-maker", "claude"), agentBody("zweiter")] }));
      await instantiate(server, owner, workspaceId, projectId, template.id);
      await postMessage(server, owner, workspaceId, projectId, "@grafik ein Sprite");
      expect(await jobByNumber(1)).toMatchObject({ agentHandle: "sprite-maker", teamName: "Grafik" });
    });

    it("nummeriert Jobs pro Projekt fortlaufend", async () => {
      await postMessage(server, owner, workspaceId, projectId, "@code-reviewer eins");
      await postMessage(server, owner, workspaceId, projectId, "@code-reviewer zwei");
      expect((await jobsOf()).map((job) => job.number)).toEqual([2, 1]);
    });

    it("meldet den fehlenden Capability-Match, auch wenn ein Runner läuft", async () => {
      const host = await enrollHost(server, owner, workspaceId, "Codex-Maschine");
      const socket = await TestHostSocket.connect(server.baseUrl);
      sockets.push(socket);
      socket.send(helloFor(host, { capabilities: [{ name: "codex" }] }));
      await socket.waitFor("welcome");
      await startRunningRunner(server, owner, workspaceId, projectId, host.hostId, socket);

      const message = await postMessage(server, owner, workspaceId, projectId, "@code-reviewer bitte");
      expect((await jobByNumber(1)).queueReason).toBe("Kein Runner mit Capability claude verfügbar.");
      expect(assignments(socket)).toHaveLength(0);
      expect(await threadStatuses(message.id)).toEqual(["Job #1 wartet: Kein Runner mit Capability claude verfügbar."]);
    });
  });

  describe("Scheduling (FR-JOB-03/04)", () => {
    it("weist den Job einem laufenden Runner zu und sendet assignJob an den Host", async () => {
      const { socket, runnerId } = await hostWithRunner();
      const message = await postMessage(server, owner, workspaceId, projectId, "@code-reviewer prüfe das Modul");

      const sent = await socket.waitFor("assignJob");
      expect(sent).toMatchObject({
        jobNumber: 1,
        branch: "orca/job-1",
        projectId,
        runnerId,
        repositories: [{ alias: "hello", url: "https://github.com/octocat/Hello-World.git", defaultBranch: "master" }],
      });
      expect(sent.prompt.team).toContain("Team: Code");
      expect(sent.prompt.team).toContain("Aufgabe: Software bauen");
      expect(sent.prompt.agent).toBe("Rolle von code-reviewer");
      expect(sent.prompt.instruction).toBe("@code-reviewer prüfe das Modul");

      const job = await jobByNumber(1);
      expect(job).toMatchObject({ status: "assigned", runnerId, hostName: "Laptop", runnerOwnerName: "Ada Admin", queueReason: null });
      expect(await threadStatuses(message.id)).toContain("Job #1 dem Runner von Ada Admin auf Host Laptop zugewiesen.");
    });

    it("bleibt bei eigenem Runner (own_only) beim Besitzer; everyone öffnet den Runner für alle Mitglieder", async () => {
      const { socket, runnerId } = await hostWithRunner();
      const mia = await registerMember(server, owner, workspaceId, "member", "mia@example.com");

      const blocked = await postMessage(server, mia.cookie, workspaceId, projectId, "@code-reviewer von Mia");
      expect((await jobByNumber(1)).queueReason).toBe('Kein Runner mit Capability claude verfügbar, der dem Ersteller gehört (Policy „nur eigene Jobs“).');
      expect(await threadStatuses(blocked.id)).toHaveLength(1);
      expect(assignments(socket)).toHaveLength(0);

      const changed = await server.request("PATCH", `/api/workspaces/${workspaceId}/projects/${projectId}/runners/${runnerId}`, { body: { policy: "everyone" }, cookie: owner });
      expect(Runner.parse(changed.body).policy).toBe("everyone");
      await expect.poll(async () => (await jobByNumber(1)).status, { timeout: 2000 }).toBe("assigned");
      expect(assignments(socket).map((message) => message.jobNumber)).toEqual([1]);
    });

    it("hält höchstens einen aktiven Job pro Runner und nennt die Auslastung", async () => {
      await hostWithRunner();
      await postMessage(server, owner, workspaceId, projectId, "@code-reviewer eins");
      const second = await postMessage(server, owner, workspaceId, projectId, "@code-reviewer zwei");
      expect((await jobByNumber(1)).status).toBe("assigned");
      expect((await jobByNumber(2)).queueReason).toBe("Alle Runner mit Capability claude sind ausgelastet.");
      expect(await threadStatuses(second.id)).toEqual(["Job #2 wartet: Alle Runner mit Capability claude sind ausgelastet."]);
    });

    it("lässt pro Runner so viele Jobs parallel laufen, wie das Projekt erlaubt", async () => {
      await server.sql`UPDATE projects SET max_parallel_jobs = 2 WHERE id = ${projectId}`;
      await hostWithRunner();
      await postMessage(server, owner, workspaceId, projectId, "@code-reviewer eins");
      await postMessage(server, owner, workspaceId, projectId, "@code-reviewer zwei");
      await postMessage(server, owner, workspaceId, projectId, "@code-reviewer drei");
      expect((await jobByNumber(1)).status).toBe("assigned");
      expect((await jobByNumber(2)).status).toBe("assigned");
      expect((await jobByNumber(3)).status).toBe("queued");
    });

    it("gibt bei Freigabe-Policy (approval) noch keinen Runner frei, mit klarem Grund", async () => {
      const { runnerId } = await hostWithRunner();
      await server.request("PATCH", `/api/workspaces/${workspaceId}/projects/${projectId}/runners/${runnerId}`, { body: { policy: "approval" }, cookie: owner });
      await postMessage(server, owner, workspaceId, projectId, "@code-reviewer freigabe nötig");
      expect((await jobByNumber(1)).queueReason).toBe("Freigabe durch Besitzer nötig (noch nicht unterstützt).");
      expect((await jobByNumber(1)).status).toBe("queued");
    });

    it("sendet beim Wiederverbinden des Hosts die Zuweisung erneut", async () => {
      const host = await enrollHost(server, owner, workspaceId, "Laptop");
      const first = await connected(host);
      const runnerId = await startRunningRunner(server, owner, workspaceId, projectId, host.hostId, first);
      await postMessage(server, owner, workspaceId, projectId, "@code-reviewer nach dem Neustart");
      await first.waitFor("assignJob");
      first.close();
      await first.waitForClose();

      const second = await TestHostSocket.connect(server.baseUrl);
      sockets.push(second);
      second.send(helloFor(host, { runners: [{ runnerId, state: "running" }] }));
      await second.waitFor("welcome");
      expect((await second.waitFor("assignJob")).jobNumber).toBe(1);
    });

    it("stellt Jobs eines gestoppten Runners wieder in die Queue", async () => {
      const { runnerId, socket } = await hostWithRunner();
      const message = await postMessage(server, owner, workspaceId, projectId, "@code-reviewer wird unterbrochen");
      await socket.waitFor("assignJob");

      const stopped = await server.request("POST", `/api/workspaces/${workspaceId}/projects/${projectId}/runners/${runnerId}/stop`, { body: {}, cookie: owner });
      expect(stopped.status).toBe(200);
      expect(await socket.waitFor("stopRunner")).toEqual({ type: "stopRunner", runnerId });
      await expect.poll(async () => (await jobByNumber(1)).status, { timeout: 2000 }).toBe("queued");
      expect(await threadStatuses(message.id)).toContain("Runner nicht mehr verfügbar (Runner gestoppt): Job #1 wird neu eingeplant.");
      expect((await jobByNumber(1)).queueReason).toBe("Kein Runner mit Capability claude verfügbar.");
      expect((await runnersOf(server, owner, workspaceId, projectId))[0]?.state).toBe("stopped");
    });
  });

  describe("Statusmeldungen des Hosts (FR-JOB-07)", () => {
    it("übernimmt running und succeeded, startet danach den wartenden Job und ignoriert unzulässige Übergänge", async () => {
      const { socket } = await hostWithRunner();
      await postMessage(server, owner, workspaceId, projectId, "@code-reviewer eins");
      await postMessage(server, owner, workspaceId, projectId, "@code-reviewer zwei");
      const first = await jobByNumber(1);
      expect(first.status).toBe("assigned");

      // Ein Job, der noch nicht läuft, kann nicht „wartet auf Eingabe“ sein.
      socket.send({ type: "jobStatus", jobId: first.id, status: "waiting_for_input" });
      socket.send({ type: "jobStatus", jobId: first.id, status: "running" });
      await expect.poll(async () => (await jobByNumber(1)).status, { timeout: 2000 }).toBe("running");
      expect((await jobByNumber(1)).startedAt).not.toBeNull();

      socket.send({ type: "jobStatus", jobId: first.id, status: "succeeded" });
      await expect.poll(async () => (await jobByNumber(1)).status, { timeout: 2000 }).toBe("succeeded");
      expect((await jobByNumber(1)).finishedAt).not.toBeNull();

      // Mit dem Abschluss wird der wartende Job dem frei gewordenen Runner zugewiesen.
      await expect.poll(() => assignments(socket).map((message) => message.jobNumber), { timeout: 2000 }).toEqual([1, 2]);
      expect(await threadStatuses(first.threadRootMessageId)).toEqual([
        "Job #1 dem Runner von Ada Admin auf Host Laptop zugewiesen.",
        "Job #1 läuft.",
        "Job #1 ist erfolgreich abgeschlossen.",
      ]);
      expect((await jobByNumber(2)).status).toBe("assigned");

      // Ein Statusbericht zu einem fremden (unbekannten) Job wird ignoriert.
      socket.send({ type: "jobStatus", jobId: "00000000-0000-4000-8000-000000000000", status: "failed", error: "egal" });
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect((await jobByNumber(2)).status).toBe("assigned");
    });

    it("meldet Fehler mit Begründung im Chat", async () => {
      const { socket } = await hostWithRunner();
      const message = await postMessage(server, owner, workspaceId, projectId, "@code-reviewer scheitert");
      const job = await jobByNumber(1);
      socket.send({ type: "jobStatus", jobId: job.id, status: "running" });
      socket.send({ type: "jobStatus", jobId: job.id, status: "failed", error: "CLI beendet mit Code 1" });
      await expect.poll(async () => (await jobByNumber(1)).status, { timeout: 2000 }).toBe("failed");
      expect((await jobByNumber(1)).error).toBe("CLI beendet mit Code 1");
      expect(await threadStatuses(message.id)).toContain("Job #1 ist fehlgeschlagen: CLI beendet mit Code 1");
    });
  });

  describe("Abläufe archivieren (nur Darstellung)", () => {
    it("setzt flowArchivedAt der genannten Jobs und holt sie zurück; Status und Queue bleiben unverändert", async () => {
      await postMessage(server, owner, workspaceId, projectId, "@code-reviewer erster");
      await postMessage(server, owner, workspaceId, projectId, "@code-reviewer zweiter");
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

      // Fremde Job-IDs und leere Listen lehnt der Server ab.
      expect((await server.request("POST", archivePath, { body: { jobIds: ["00000000-0000-4000-8000-000000000000"], archived: true }, cookie: owner })).status).toBe(404);
      expect((await server.request("POST", archivePath, { body: { jobIds: [], archived: true }, cookie: owner })).status).toBe(400);
    });
  });

  describe("Jobs des Workspaces (Seitenleiste «Läufe»)", () => {
    it("listet offene und kürzlich beendete Jobs aller Projekte, je Nummer den neuesten Versuch, mit PRs; nur für Mitglieder", async () => {
      const second = await createProject(server, owner, workspaceId, "zweites");
      const template = await createTemplate(server, owner, workspaceId, teamBody({ name: "Zweites Team", handle: "zweites", agents: [agentBody("writer")] }));
      await instantiate(server, owner, workspaceId, second, template.id);
      await postMessage(server, owner, workspaceId, projectId, "@code-reviewer erster");
      await postMessage(server, owner, workspaceId, second, "@writer im zweiten Projekt");
      await postMessage(server, owner, workspaceId, projectId, "@code-reviewer wird abgebrochen und neu gestartet");
      await postMessage(server, owner, workspaceId, projectId, "@code-reviewer längst erledigt");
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

      // Ein Mitglied eines anderen Workspaces sieht die Jobs nicht; die Liste des anderen Workspaces ist leer.
      const other = await server.request("POST", "/api/workspaces", { body: { name: "Anderer" }, cookie: owner });
      const otherId = Job.pick({ id: true }).parse(other.body).id;
      const guest = await registerMember(server, owner, otherId, "member", "gast@example.com");
      expect((await server.request("GET", path, { cookie: guest.cookie })).status).toBe(404);
      const otherList = await server.request("GET", `/api/workspaces/${otherId}/sidebar-jobs`, { cookie: owner });
      expect(SidebarJobListResponse.parse(otherList.body).jobs).toEqual([]);
    });
  });

  describe("Abbruch (FR-JOB-08)", () => {
    it("erlaubt dem Ersteller, dem Runner-Besitzer und Admins; schickt cancelJob an den Host", async () => {
      const { socket, runnerId } = await hostWithRunner();
      const mia = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
      const bob = await registerMember(server, owner, workspaceId, "member", "bob@example.com");
      await server.request("PATCH", `/api/workspaces/${workspaceId}/projects/${projectId}/runners/${runnerId}`, { body: { policy: "everyone" }, cookie: owner });
      await postMessage(server, mia.cookie, workspaceId, projectId, "@code-reviewer von Mia");
      await postMessage(server, mia.cookie, workspaceId, projectId, "@code-reviewer zweiter");
      const first = await jobByNumber(1);
      expect(first.status).toBe("assigned");
      expect((await jobByNumber(2)).status).toBe("queued");

      const cancelPath = (jobId: string) => `${jobsPath()}/${jobId}/cancel`;
      const cancelJobs = () => socket.messages.filter((message) => message.type === "cancelJob").map((message) => message.jobId);
      expect((await server.request("POST", cancelPath(first.id), { body: {}, cookie: bob.cookie })).status).toBe(403);

      // Der Ersteller bricht ab; der wartende Job rückt auf den frei gewordenen Runner nach.
      const cancelled = await server.request("POST", cancelPath(first.id), { body: {}, cookie: mia.cookie });
      expect(cancelled.status).toBe(200);
      expect(Job.parse(cancelled.body).status).toBe("cancelled");
      expect(await socket.waitFor("cancelJob")).toEqual({ type: "cancelJob", jobId: first.id, runnerId });
      await expect.poll(() => assignments(socket).map((message) => message.jobNumber), { timeout: 2000 }).toEqual([1, 2]);
      expect((await server.request("POST", cancelPath(first.id), { body: {}, cookie: mia.cookie })).status).toBe(409);

      // Ein Job in der Queue lässt sich ohne cancelJob abbrechen; der Runner-Besitzer darf das.
      await postMessage(server, mia.cookie, workspaceId, projectId, "@code-reviewer dritter");
      const queued = await jobByNumber(3);
      expect(queued.status).toBe("queued");
      expect(Job.parse((await server.request("POST", cancelPath(queued.id), { body: {}, cookie: owner })).body).status).toBe("cancelled");

      // Ein zugewiesener Job (Job 2) wird vom Admin abgebrochen.
      const second = await jobByNumber(2);
      expect(Job.parse((await server.request("POST", cancelPath(second.id), { body: {}, cookie: owner })).body).status).toBe("cancelled");
      await expect.poll(() => cancelJobs(), { timeout: 2000 }).toEqual([first.id, second.id]);

      const audit = await server.sql`SELECT count(*)::int AS n FROM audit_log WHERE action = 'job.cancelled'`;
      expect(audit).toEqual([{ n: 3 }]);
    });

    it("lässt einen Job nach dem Abbruch nicht mehr auf dem Host laufen; Statusmeldungen zu ihm sind wirkungslos", async () => {
      const { socket } = await hostWithRunner();
      await postMessage(server, owner, workspaceId, projectId, "@code-reviewer abbrechen");
      const job = await jobByNumber(1);
      await server.request("POST", `${jobsPath()}/${job.id}/cancel`, { body: {}, cookie: owner });
      socket.send({ type: "jobStatus", jobId: job.id, status: "running" });
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect((await jobByNumber(1)).status).toBe("cancelled");
    });
  });

  describe("Abfrage", () => {
    it("zeigt Runner, Host und Besitzer eines Jobs und verbirgt Jobs vor Fremden", async () => {
      await hostWithRunner("Werkstatt");
      const message = await postMessage(server, owner, workspaceId, projectId, "@code-reviewer zeig mich");
      const jobId = String(message.jobId);
      const detail = await server.request("GET", `${jobsPath()}/${jobId}`, { cookie: owner });
      expect(Job.parse(detail.body)).toMatchObject({ status: "assigned", hostName: "Werkstatt", runnerOwnerName: "Ada Admin", createdByName: "Ada Admin" });

      const other = await server.request("POST", "/api/workspaces", { body: { name: "Anderer" }, cookie: owner });
      const stranger = await registerMember(server, owner, idOf(other.body), "member", "fremd@example.com");
      expect((await server.request("GET", jobsPath(), { cookie: stranger.cookie })).status).toBe(404);
      expect((await server.request("GET", `${jobsPath()}/${jobId}`, { cookie: stranger.cookie })).status).toBe(404);
      const mia = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
      expect((await server.request("GET", `${jobsPath()}/${jobId}`, { cookie: mia.cookie })).status).toBe(200);
      expect((await server.request("GET", `${jobsPath()}/00000000-0000-4000-8000-000000000000`, { cookie: owner })).status).toBe(404);
    });
  });

  describe("Berechtigungen und CLI-Wahl (Schritt 7a)", () => {
    it("schickt capability und Berechtigungen des Agents mit assignJob", async () => {
      const template = await createTemplate(
        server,
        owner,
        workspaceId,
        teamBody({ name: "Pflege", handle: "pflege", agents: [agentBody("pfleger", "claude", { permissions: { mode: "edit_and_run", allowedCommands: ["pnpm test"] } })] }),
      );
      await instantiate(server, owner, workspaceId, projectId, template.id);
      const { socket } = await hostWithRunner();
      await postMessage(server, owner, workspaceId, projectId, "@pfleger aufräumen");

      const sent = await socket.waitFor("assignJob");
      expect(sent).toMatchObject({ capability: "claude", permissions: { mode: "edit_and_run", allowedCommands: ["pnpm test"] } });
    });

    it("schickt das Modell des Agents mit assignJob und zeigt es am Job; ohne Modell fehlt das Feld", async () => {
      const template = await createTemplate(
        server,
        owner,
        workspaceId,
        teamBody({ name: "Modelle", handle: "modelle", agents: [agentBody("schnell", "claude", { model: " haiku " })] }),
      );
      expect(template.agents[0]?.model).toBe("haiku");
      await instantiate(server, owner, workspaceId, projectId, template.id);
      const { socket } = await hostWithRunner();
      await postMessage(server, owner, workspaceId, projectId, "@schnell kurz prüfen");

      const sent = await socket.waitFor("assignJob");
      expect(sent.model).toBe("haiku");
      const listed = JobListResponse.parse((await server.request("GET", `/api/workspaces/${workspaceId}/projects/${projectId}/jobs`, { cookie: owner })).body);
      expect(listed.jobs.find((job) => job.id === sent.jobId)?.model).toBe("haiku");

      socket.send({ type: "jobStatus", jobId: sent.jobId, status: "running" });
      socket.send({ type: "jobStatus", jobId: sent.jobId, status: "succeeded" });
      await postMessage(server, owner, workspaceId, projectId, "@code-reviewer ohne Modell");
      await expect.poll(() => assignments(socket).length, { timeout: 2000 }).toBe(2);
      expect(assignments(socket)[1]).not.toHaveProperty("model");
    });

    it("legt den Modus des Agents zum Zeitpunkt des Auftrags am Job fest; spätere Änderungen wirken nicht", async () => {
      const { socket } = await hostWithRunner();
      await postMessage(server, owner, workspaceId, projectId, "@code-reviewer erste Runde");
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

      // Der Runner hat nur einen Platz: der erste Job muss erst abgeschlossen sein, bevor der zweite zugewiesen wird.
      const firstJobId = assignments(socket)[0]?.jobId ?? "";
      socket.send({ type: "jobStatus", jobId: firstJobId, status: "running" });
      socket.send({ type: "jobStatus", jobId: firstJobId, status: "succeeded" });
      await postMessage(server, owner, workspaceId, projectId, "@code-reviewer zweite Runde");
      await expect.poll(() => assignments(socket).length, { timeout: 2000 }).toBe(2);
      expect(assignments(socket).map((message) => message.permissions.mode)).toEqual(["edit", "read_only"]);
    });

    it("schickt einen Codex-Agent nur an Hosts mit Capability codex; sonst bleibt er mit Grund in der Queue", async () => {
      const template = await createTemplate(server, owner, workspaceId, teamBody({ name: "Grafik", handle: "grafik", agents: [agentBody("sprite", "codex")] }));
      await instantiate(server, owner, workspaceId, projectId, template.id);
      const { socket: claudeSocket } = await hostWithRunner();
      const message = await postMessage(server, owner, workspaceId, projectId, "@sprite ein Sprite");

      expect((await jobByNumber(1)).queueReason).toBe("Kein Runner mit Capability codex verfügbar.");
      expect(assignments(claudeSocket)).toHaveLength(0);
      expect(await threadStatuses(message.id)).toEqual(["Job #1 wartet: Kein Runner mit Capability codex verfügbar."]);

      const host = await enrollHost(server, owner, workspaceId, "Codex-Maschine");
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
