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

describe.skipIf(databaseUrl === undefined)("Ausgabe, Ergebnis und Change Set (mit Postgres)", () => {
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

  /** Legt einen Job an und wartet auf seine Zuweisung an den Host. */
  async function assignedJob(body = "@code-reviewer prüfe das Modul"): Promise<{ jobId: string; threadId: string; number: number }> {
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

  describe("Ausgabe (FR-JOB-06, FR-SRV-09)", () => {
    it("speichert Blöcke je seq, ignoriert Duplikate und liefert sie seitenweise", async () => {
      const { jobId, threadId } = await assignedJob();
      socket.send({ type: "jobStatus", jobId, status: "running" });
      socket.send({ type: "jobOutput", jobId, seq: 1, chunks: [{ kind: "status", text: "Lauf gestartet." }] });
      socket.send({ type: "jobOutput", jobId, seq: 2, chunks: [{ kind: "text", text: "Ich prüfe" }, { kind: "tool", text: "Read src/a.ts" }] });
      // Nach einem Reconnect kommt seq 2 erneut: der Server darf den Inhalt nicht überschreiben oder verdoppeln.
      socket.send({ type: "jobOutput", jobId, seq: 2, chunks: [{ kind: "text", text: "ANDERS" }] });
      socket.send({ type: "jobOutput", jobId, seq: 3, chunks: [{ kind: "text", text: "Fertig." }] });

      await expect.poll(async () => (await outputPage(jobId)).entries.length, { timeout: 2000 }).toBe(3);
      const all = await outputPage(jobId);
      expect(all.entries.map((entry) => entry.seq)).toEqual([1, 2, 3]);
      expect(all.entries[1]?.chunks).toEqual([
        { kind: "text", text: "Ich prüfe" },
        { kind: "tool", text: "Read src/a.ts" },
      ]);
      expect(all.nextAfterSeq).toBeNull();

      const first = await outputPage(jobId, "?afterSeq=0&limit=2");
      expect(first.entries.map((entry) => entry.seq)).toEqual([1, 2]);
      expect(first.nextAfterSeq).toBe(2);
      const rest = await outputPage(jobId, `?afterSeq=${String(first.nextAfterSeq ?? 0)}&limit=2`);
      expect(rest.entries.map((entry) => entry.seq)).toEqual([3]);
      expect(rest.nextAfterSeq).toBeNull();

      // Die Ausgabe landet nicht als Chat-Nachricht im Thread (nur der Auftrag und die Statusmeldungen).
      const thread = await listMessages(server, owner, workspaceId, projectId, `?threadId=${threadId}`);
      expect(thread.messages.some((message) => message.body.includes("Ich prüfe"))).toBe(false);
      expect(JobOutputQuery.parse({})).toEqual({ afterSeq: 0, limit: 100 });
    });

    it("zeigt am Job, woran er gerade arbeitet, und meldet nur Änderungen", async () => {
      const { jobId } = await assignedJob();
      socket.send({ type: "jobStatus", jobId, status: "running" });
      expect((await jobDetail(jobId)).activity).toBeNull();
      socket.send({ type: "jobOutput", jobId, seq: 1, chunks: [{ kind: "text", text: "Ich prüfe" }, { kind: "tool", text: 'Read {"file_path":"/work/hello/src/a.ts"}' }] });
      await expect.poll(async () => (await jobDetail(jobId)).activity, { timeout: 2000 }).toBe("Liest a.ts");
      socket.send({ type: "jobOutput", jobId, seq: 2, chunks: [{ kind: "tool", text: 'Bash {"command":"pnpm test","description":"Führt die Tests aus"}' }] });
      await expect.poll(async () => (await jobDetail(jobId)).activity, { timeout: 2000 }).toBe("Führt die Tests aus");
      // Ein Block ohne Tätigkeit (nur Laufende) lässt die letzte stehen.
      socket.send({ type: "jobOutput", jobId, seq: 3, chunks: [{ kind: "status", text: "Lauf beendet." }] });
      await expect.poll(async () => (await outputPage(jobId)).entries.length, { timeout: 2000 }).toBe(3);
      expect((await jobDetail(jobId)).activity).toBe("Führt die Tests aus");
    });

    it("liefert jobOutput-Ereignisse nur einmal je seq über den Browser-Stream", async () => {
      const received = await openStream();
      const { jobId } = await assignedJob();
      socket.send({ type: "jobOutput", jobId, seq: 1, chunks: [{ kind: "text", text: "eins" }] });
      socket.send({ type: "jobOutput", jobId, seq: 1, chunks: [{ kind: "text", text: "eins" }] });
      socket.send({ type: "jobOutput", jobId, seq: 2, chunks: [{ kind: "text", text: "zwei" }] });

      await expect.poll(() => received.filter((message) => message.type === "jobOutput").length, { timeout: 2000 }).toBe(2);
      const events = received.filter((message) => message.type === "jobOutput");
      expect(events).toEqual([
        { type: "jobOutput", projectId, jobId, seq: 1 },
        { type: "jobOutput", projectId, jobId, seq: 2 },
      ]);
    });
  });

  describe("Ergebnis und Change Set (FR-MERGE-01/02, FR-CHAT-04)", () => {
    it("speichert die Repositories, schreibt Zusammenfassung und Stand je Repository in den Thread", async () => {
      const { jobId, threadId } = await assignedJob();
      socket.send({ type: "jobOutput", jobId, seq: 1, chunks: [{ kind: "text", text: "Zwischenstand" }] });
      socket.send({
        type: "jobResult",
        jobId,
        status: "succeeded",
        summary: "Modul geprüft, ein Fehler behoben.",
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
      expect(detail.summaryLength).toBe("Modul geprüft, ein Fehler behoben.".length);
      // Ohne Änderungen kein PR und keine Freigabe; der PR-Stand kommt erst nach der Abfrage des Hosts.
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

      const thread = await listMessages(server, owner, workspaceId, projectId, `?threadId=${threadId}`);
      const agentMessages = thread.messages.filter((message) => message.kind === "agent");
      expect(agentMessages.map((message) => message.body)).toEqual(["Modul geprüft, ein Fehler behoben."]);
      const status = thread.messages.filter((message) => message.kind === "job_status").at(-1);
      expect(status?.body).toContain("Job #1 ist erfolgreich abgeschlossen.");
      expect(status?.body).toContain("- hello: PR: https://github.com/octocat/Hello-World/pull/7");
      expect(status?.body).toContain("- docs: keine Änderungen");

    });

    it("nimmt ohne Zusammenfassung den letzten Text der Ausgabe als Agent-Nachricht", async () => {
      const { jobId, threadId } = await assignedJob();
      socket.send({ type: "jobOutput", jobId, seq: 1, chunks: [{ kind: "text", text: "Erste Notiz" }, { kind: "tool", text: "Bash ls" }] });
      socket.send({ type: "jobOutput", jobId, seq: 2, chunks: [{ kind: "text", text: "Letzter Stand" }, { kind: "status", text: "Lauf beendet." }] });
      socket.send({ type: "jobResult", jobId, status: "succeeded", repositories: [] });

      await expect.poll(async () => (await jobDetail(jobId)).status, { timeout: 2000 }).toBe("succeeded");
      const thread = await listMessages(server, owner, workspaceId, projectId, `?threadId=${threadId}`);
      expect(thread.messages.filter((message) => message.kind === "agent").map((message) => message.body)).toEqual(["Letzter Stand"]);
      const detail = await jobDetail(jobId);
      expect(detail.summaryLength).toBeNull();
      // Die Antwort steht auch an der Job-Karte im Hauptkanal.
      expect(detail.latestReply?.body).toBe("Letzter Stand");
      expect(detail.latestReply?.messageId).toBe(thread.messages.find((message) => message.kind === "agent")?.id);
    });

    it("ignoriert ein Ergebnis zu einem abgebrochenen Job", async () => {
      const { jobId } = await assignedJob();
      const cancelled = await server.request("POST", `${jobsPath()}/${jobId}/cancel`, { body: {}, cookie: owner });
      expect(Job.parse(cancelled.body).status).toBe("cancelled");

      socket.send({
        type: "jobResult",
        jobId,
        status: "succeeded",
        summary: "Zu spät",
        repositories: [{ alias: "hello", branch: "orca/job-1", pushed: true, commitCount: 1, pullRequestUrl: "https://github.com/octocat/Hello-World/pull/9" }],
      });
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect((await jobDetail(jobId)).status).toBe("cancelled");
      expect(z.array(RepositoryRow).parse(await server.sql`SELECT alias, pushed, commit_count, pull_request_url, compare_url, error FROM job_repositories WHERE job_id = ${jobId}`)).toEqual([]);
    });

    it("stellt den Job bei einem Nutzungslimit zurück in die Queue und lässt weitere Jobs der Capability warten (FR-RUN-09)", async () => {
      const { jobId, threadId, number } = await assignedJob();
      const resetsAt = new Date(Date.now() + 2 * 3_600_000);
      socket.send({
        type: "jobResult",
        jobId,
        status: "failed",
        error: "Nutzungslimit erreicht: Die CLI hat ihr Nutzungslimit erreicht.",
        usageLimit: { resetsAt: resetsAt.toISOString() },
        repositories: [{ alias: "hello", branch: "orca/job-1", pushed: false, commitCount: 1, error: "Push fehlgeschlagen" }],
      });

      await expect.poll(async () => (await jobDetail(jobId)).status, { timeout: 2000 }).toBe("queued");
      const detail = await jobDetail(jobId);
      expect(detail).toMatchObject({ number, error: null, runnerId: null, activity: null, startedAt: null, finishedAt: null });
      expect(detail.queueReason).toMatch(/^Wartet auf Nutzungsvolumen \(Claude\) bis ca\. .* UTC$/);
      // Zeitpunkt der Rücksetzung plus eine Minute Nachfrist.
      expect(new Date(detail.usageLimitUntil ?? "").getTime()).toBe(resetsAt.getTime() + 60_000);

      const thread = await listMessages(server, owner, workspaceId, projectId, `?threadId=${threadId}`);
      expect(thread.messages.filter((message) => message.kind === "job_status").some((message) => message.body.startsWith(`Nutzungsvolumen von Claude aufgebraucht. Job #${String(number)} wartet`))).toBe(true);
      expect(thread.messages.some((message) => message.body.includes("- hello:"))).toBe(false);
      expect(await server.sql`SELECT 1 FROM job_repositories WHERE job_id = ${jobId}`).toHaveLength(0);

      // Ein zweiter Job derselben Capability startet nicht und löst keine zweite Systemnachricht aus.
      const second = await postMessage(server, owner, workspaceId, projectId, "@code-reviewer noch ein Job");
      const secondId = String(second.jobId);
      await expect.poll(async () => (await jobDetail(secondId)).queueReason, { timeout: 2000 }).toMatch(/^Wartet auf Nutzungsvolumen \(Claude\)/);
      expect((await jobDetail(secondId)).status).toBe("queued");
      expect((await jobDetail(secondId)).usageLimitUntil).toBe(detail.usageLimitUntil);
      expect(socket.messages.filter((message) => message.type === "assignJob")).toHaveLength(1);

      const main = await listMessages(server, owner, workspaceId, projectId);
      const notices = main.messages.filter((message) => message.kind === "system" && message.body.includes("hat das Nutzungsvolumen aufgebraucht"));
      expect(notices).toHaveLength(1);
      expect(notices[0]?.body).toBe("Claude hat das Nutzungsvolumen aufgebraucht. Betroffene Jobs warten und laufen automatisch weiter, sobald es wieder verfügbar ist; die Uhrzeit steht an den Jobs.");

      // Läuft das Limit ab, gibt der Zeitwächter die Jobs wieder frei: Beide laufen mit derselben Nummer erneut an.
      await server.sql`UPDATE usage_limits SET resets_at = now() - interval '1 second'`;
      // Der Host-Gateway baut die Zuweisungen parallel; die Reihenfolge der beiden neuen ist nicht festgelegt.
      await expect
        .poll(() => socket.messages.filter((message) => message.type === "assignJob").map((message) => message.jobNumber).sort((a, b) => a - b), { timeout: 5000 })
        .toEqual([number, number, number + 1]);
      expect(await jobDetail(jobId)).toMatchObject({ status: "assigned", usageLimitUntil: null, queueReason: null });
      expect(await server.sql`SELECT 1 FROM usage_limits`).toHaveLength(0);
    });

    it("behandelt die Meldung älterer Hosts (nur Fehlertext, ohne usageLimit) ebenso", async () => {
      const { jobId } = await assignedJob();
      socket.send({ type: "jobResult", jobId, status: "failed", error: "Nutzungslimit erreicht: Bitte später erneut versuchen.", repositories: [] });
      await expect.poll(async () => (await jobDetail(jobId)).status, { timeout: 2000 }).toBe("queued");
      // Ohne Zeitangabe gilt die Wartezeit aus der Konfiguration (30 Minuten) plus Nachfrist.
      const until = new Date((await jobDetail(jobId)).usageLimitUntil ?? "").getTime();
      expect(until - Date.now()).toBeGreaterThan(30 * 60_000);
      expect(until - Date.now()).toBeLessThanOrEqual(31 * 60_000 + 1000);
    });
  });

  describe("Erneuter Versuch (FR-JOB-10)", () => {
    it("startet einen fehlgeschlagenen Job neu: dieselbe Nummer als Versuch 2, derselbe Branch, Verweis auf den Ursprung, Zuweisung", async () => {
      const { jobId, threadId, number } = await assignedJob();
      socket.send({ type: "jobResult", jobId, status: "failed", error: "CLI beendet mit Code 1", repositories: [] });
      await expect.poll(async () => (await jobDetail(jobId)).status, { timeout: 2000 }).toBe("failed");

      const res = await server.request("POST", `${jobsPath()}/${jobId}/retry`, { body: {}, cookie: owner });
      expect(res.status).toBe(201);
      const retried = Job.parse(res.body);
      expect(retried).toMatchObject({ number, attempt: 2, branch: `orca/job-${String(number)}`, retryOfJobId: jobId, agentHandle: "code-reviewer", instruction: "@code-reviewer prüfe das Modul" });
      expect(retried.threadRootMessageId).not.toBe(threadId);

      await expect
        .poll(() => socket.messages.filter((message) => message.type === "assignJob").map((message) => message.jobNumber), { timeout: 2000 })
        .toEqual([number, number]);

      const origin = await listMessages(server, owner, workspaceId, projectId, `?threadId=${threadId}`);
      expect(origin.messages.some((message) => message.kind === "system" && message.body === `Neuer Versuch gestartet: #${String(number)}, Versuch 2.`)).toBe(true);
      const main = await listMessages(server, owner, workspaceId, projectId);
      expect(main.messages.some((message) => message.id === retried.threadRootMessageId && message.kind === "system")).toBe(true);
    });

    it("erlaubt den Neustart abgebrochener Jobs, aber nicht laufender; Unberechtigte bekommen 403", async () => {
      const { jobId } = await assignedJob();
      const mia = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
      // Der Job läuft (noch nicht fehlgeschlagen): kein erneuter Versuch.
      expect((await server.request("POST", `${jobsPath()}/${jobId}/retry`, { body: {}, cookie: owner })).status).toBe(409);
      // Mia ist weder Ersteller noch Runner-Besitzer und kein Admin.
      expect((await server.request("POST", `${jobsPath()}/${jobId}/cancel`, { body: {}, cookie: mia.cookie })).status).toBe(403);

      await server.request("POST", `${jobsPath()}/${jobId}/cancel`, { body: {}, cookie: owner });
      const again = await server.request("POST", `${jobsPath()}/${jobId}/retry`, { body: {}, cookie: owner });
      expect(again.status).toBe(201);
      expect(idOf(again.body)).not.toBe(jobId);
    });
  });
});

describe.skipIf(databaseUrl === undefined)("Nutzungslimit je Capability (FR-RUN-09, mit Postgres)", () => {
  let server: TestServer;
  let socket: TestHostSocket | undefined;

  beforeAll(async () => {
    server = await startServer();
  });

  afterAll(async () => {
    socket?.close();
    await server.close();
  });

  it("hält nur Jobs der erschöpften Capability an; Jobs der anderen Capability laufen weiter", async () => {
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

    const first = await postMessage(server, owner, workspaceId, projectId, "@coder baue es");
    const assigned = await connected.waitFor("assignJob", 3000);
    expect(assigned.jobId).toBe(String(first.jobId));
    connected.send({ type: "jobResult", jobId: assigned.jobId, status: "failed", error: "Nutzungslimit erreicht: Bitte später erneut versuchen.", usageLimit: { resetsAt: null }, repositories: [] });
    await expect.poll(async () => (await detailOf(assigned.jobId)).queueReason, { timeout: 2000 }).toMatch(/^Wartet auf Nutzungsvolumen \(Codex\)/);

    const codex = await postMessage(server, owner, workspaceId, projectId, "@coder noch einer");
    const claude = await postMessage(server, owner, workspaceId, projectId, "@code-reviewer prüfe");
    await expect.poll(async () => (await detailOf(String(claude.jobId))).status, { timeout: 3000 }).toBe("assigned");
    await expect.poll(async () => (await detailOf(String(codex.jobId))).queueReason, { timeout: 3000 }).toMatch(/^Wartet auf Nutzungsvolumen \(Codex\)/);
    expect((await detailOf(String(codex.jobId))).status).toBe("queued");
  });
});
