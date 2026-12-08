import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { type AgentOutcome, type AgentRequestMessage, type AgentResponseMessage, type AgentToolCall, type AssignJobMessage, BoardOpsResponse, ChatMessage, ChatMessageListResponse, CoordinatorSettings, Job, JobListResponse, Plan, ProjectTeamListResponse } from "@orca/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { connectHost, enrollHost, type EnrolledHost, TestHostSocket } from "./host-client.js";
import { databaseUrl, registerMember, setupAdmin, startServer, type TestServer } from "./helpers.js";
import { agentBody, createProject, createTemplate, instantiate, listMessages, postMessage, startRunningRunner, teamBody } from "./work-helpers.js";

process.env["ORCA_LOGIN_RATE_LIMIT"] = "1000";

const MIGRATION_FILE = new URL("../drizzle/0009_coordinator_plans.sql", import.meta.url);
const MIGRATION_FILE_0010 = new URL("../drizzle/0010_coordinator_team_handles.sql", import.meta.url);
/**
 * Ein Fehlschlag, für den hello-orca keine Fehleranalyse startet (der Fehler nennt ein Kontolimit, das kein neuer Versuch
 * behebt). Kein «Nutzungslimit erreicht» vom Host: Das wäre kein Fehlschlag, der Job würde auf neues Volumen warten.
 */
const ACCOUNT_LIMIT_ERROR = "Konto gesperrt: Nutzungslimit des Kontos überschritten";

/** Eine Teilaufgabe für Pläne in den Tests. */
function task(key: string, target: string, dependsOn: string[] = [], instruction = `Auftrag ${key}`) {
  return { key, target, instruction, repositories: [], dependsOn };
}

describe.skipIf(databaseUrl === undefined)("Koordinator, Pläne, Abhängigkeiten und request_job (mit Postgres)", () => {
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
    // Die Tests gehen von einem Job pro Runner aus; die Parallelität prüfen eigene Tests.
    await server.sql`UPDATE projects SET max_parallel_jobs = 1 WHERE id = ${projectId}`;
    await instantiate(server, owner, workspaceId, projectId, (await createTemplate(server, owner, workspaceId, teamBody({ agents: [agentBody("code-reviewer")] }))).id);
    await instantiate(server, owner, workspaceId, projectId, (await createTemplate(server, owner, workspaceId, teamBody({ name: "Grafik", handle: "grafik", agents: [agentBody("grafiker")] }))).id);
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

  /** Wartet, bis der Host den Job zugewiesen bekommt, und liefert die Zuweisung. */
  async function assignedTo(jobId: string, target: TestHostSocket = socket): Promise<AssignJobMessage> {
    const isAssign = (message: unknown): message is AssignJobMessage =>
      typeof message === "object" && message !== null && "type" in message && message.type === "assignJob" && "jobId" in message && message.jobId === jobId;
    await expect.poll(() => target.messages.some(isAssign), { timeout: 3000 }).toBe(true);
    const found = target.messages.find(isAssign);
    if (found === undefined) {
      throw new Error("unerreichbar");
    }
    return found;
  }

  /** Startet einen Job wie der Host: zugewiesen, dann laufend. */
  async function runJob(jobId: string): Promise<void> {
    await assignedTo(jobId);
    socket.send({ type: "jobStatus", jobId, status: "running" });
    await expect.poll(async () => (await jobOf(jobId)).status, { timeout: 2000 }).toBe("running");
  }

  async function finishJob(jobId: string, status: "succeeded" | "failed", error?: string): Promise<void> {
    socket.send(status === "succeeded" ? { type: "jobResult", jobId, status, repositories: [], summary: "Fertig." } : { type: "jobResult", jobId, status, repositories: [], error: error ?? "Fehler" });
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
      throw new Error("unerreichbar");
    }
    return found.outcome;
  }

  async function planOf(planId: string, cookie = owner): Promise<Plan> {
    const res = await server.request("GET", `${base()}/plans/${planId}`, { cookie });
    expect(res.status).toBe(200);
    return Plan.parse(res.body);
  }

  async function threadOf(threadId: string): Promise<ChatMessage[]> {
    const res = await server.request("GET", `/api/workspaces/${workspaceId}/projects/${projectId}/messages?threadId=${threadId}`, { cookie: owner });
    expect(res.status).toBe(200);
    return ChatMessageListResponse.parse(res.body).messages;
  }

  /** `@koordinator` im Hauptkanal; der Koordinator-Job läuft und schlägt den Plan vor. Liefert Plan, Job und Nachricht. */
  async function proposeViaCoordinator(tasks: ReturnType<typeof task>[], summary = "Das Menü bauen"): Promise<{ planId: string; jobId: string; threadId: string }> {
    const message = await postMessage(server, owner, workspaceId, projectId, "@koordinator Baue ein Menü");
    const jobId = String(message.jobId);
    await runJob(jobId);
    const requestId = callTool(jobId, { tool: "propose_plan", input: { summary, tasks } });
    const outcome = await outcomeOf(requestId);
    if (!outcome.ok || outcome.result.tool !== "propose_plan") {
      throw new Error(`Plan abgelehnt: ${outcome.ok ? "falsches Ergebnis" : outcome.error}`);
    }
    return { planId: outcome.result.planId, jobId, threadId: message.id };
  }

  /** Die Fehleranalyse des Koordinators für einen fehlgeschlagenen Job (wartet, bis sie angelegt ist). */
  async function recoveryOf(failedJobId: string): Promise<string> {
    const find = async (): Promise<string | undefined> => {
      const rows = await server.sql<{ id: string }[]>`SELECT id FROM jobs WHERE recovers_job_id = ${failedJobId}`;
      return rows[0]?.id;
    };
    await expect.poll(find, { timeout: 3000 }).toBeDefined();
    return String(await find());
  }

  async function setApprovalRequired(required: boolean): Promise<void> {
    const res = await server.request("PUT", `${base()}/coordinator`, { body: { planApprovalRequired: required, maxParallelJobs: 3, prompt: "Koordinator-Prompt" }, cookie: owner });
    expect(res.status).toBe(200);
  }

  describe("Koordinator pro Projekt (FR-KOOR-01)", () => {
    it("legt beim Anlegen des Projekts ein Koordinator-Team mit Agent an", async () => {
      const teams = ProjectTeamListResponse.parse((await server.request("GET", `${base()}/teams`, { cookie: owner })).body).teams;
      const coordinator = teams.flatMap((team) => team.agents).find((agent) => agent.handle === "koordinator");
      expect(coordinator).toMatchObject({ capability: "claude", permissions: { mode: "read_only", allowedCommands: [] } });
      const settings = CoordinatorSettings.parse((await server.request("GET", `${base()}/coordinator`, { cookie: owner })).body);
      expect(settings).toMatchObject({ planApprovalRequired: true, maxParallelJobs: 1, handle: "koordinator" });
      expect(settings.prompt).toContain("propose_plan");
    });

    it("ergänzt den Koordinator für bestehende Projekte mit dem Datenschritt der Migration", async () => {
      await server.sql`DELETE FROM project_teams WHERE project_id = ${projectId} AND handle = 'koordination'`;
      const before = await server.sql`SELECT count(*)::int AS count FROM project_agents WHERE project_id = ${projectId} AND coordinator`;
      expect(before[0]?.["count"]).toBe(0);
      const migration = readFileSync(MIGRATION_FILE, "utf8");
      const step = migration.slice(migration.indexOf("WITH targets AS ("));
      await server.sql.unsafe(step);
      // Der Schritt von 0009 legt Team und Agent beide mit `koordinator` an; 0010 gibt dem Team sein eigenes Handle.
      await server.sql.unsafe(readFileSync(MIGRATION_FILE_0010, "utf8"));
      const after = await server.sql`SELECT t.handle AS team_handle, a.handle, a.capability, a.permission_mode FROM project_agents a JOIN project_teams t ON t.id = a.team_id WHERE a.project_id = ${projectId} AND a.coordinator`;
      expect(after).toHaveLength(1);
      expect(after[0]).toMatchObject({ team_handle: "koordination", handle: "koordinator", capability: "claude", permission_mode: "read_only" });
    });

    it("schützt das Koordinator-Team vor Löschen und Ändern über die Teams-Verwaltung", async () => {
      const teams = ProjectTeamListResponse.parse((await server.request("GET", `${base()}/teams`, { cookie: owner })).body).teams;
      const coordinatorTeam = teams.find((team) => team.handle === "koordination");
      expect(coordinatorTeam).toBeDefined();
      const id = coordinatorTeam?.id ?? "";
      expect((await server.request("DELETE", `${base()}/teams/${id}`, { body: {}, cookie: owner })).status).toBe(409);
      expect((await server.request("PUT", `${base()}/teams/${id}`, { body: teamBody({ handle: "koordination", agents: [] }), cookie: owner })).status).toBe(409);
    });

    it("ändert die Koordinator-Einstellungen nur für Owner und Admins", async () => {
      const mia = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
      const denied = await server.request("PUT", `${base()}/coordinator`, { body: { planApprovalRequired: false, maxParallelJobs: 3, prompt: "x" }, cookie: mia.cookie });
      expect(denied.status).toBe(403);
      const allowed = await server.request("PUT", `${base()}/coordinator`, { body: { planApprovalRequired: false, maxParallelJobs: 5, prompt: "Neuer Prompt" }, cookie: owner });
      expect(CoordinatorSettings.parse(allowed.body)).toMatchObject({ planApprovalRequired: false, maxParallelJobs: 5, prompt: "Neuer Prompt" });
    });
  });

  describe("@koordinator und propose_plan (FR-KOOR-02/03)", () => {
    it("legt bei @koordinator einen Koordinator-Job an, dessen Prompt die Teams und das Werkzeug nennt", async () => {
      const message = await postMessage(server, owner, workspaceId, projectId, "@koordinator Baue ein Menü");
      const jobId = String(message.jobId);
      const assigned = await assignedTo(jobId);
      expect(assigned.prompt.team).toContain("@code-reviewer");
      expect(assigned.prompt.team).toContain("@grafiker");
      expect(assigned.prompt.team).toContain("@grafik");
      expect(assigned.prompt.team).toContain("propose_plan");
      expect(assigned.prompt.instruction).toBe("@koordinator Baue ein Menü");
      expect(assigned.permissions.mode).toBe("read_only");
      const job = (await jobsList()).find((row) => row.id === jobId);
      expect(job).toMatchObject({ agentHandle: "koordinator", createdByName: "Ada Admin" });
    });

    it("startet einen Auftrag vom Board aus: der Koordinator bekommt die Auswahl als Kontext, der Chat einen Hinweis", async () => {
      const boardUrl = `/api/workspaces/${workspaceId}/projects/${projectId}/board/ops`;
      const created = await server.request("POST", boardUrl, {
        cookie: owner,
        body: {
          ops: [
            { op: "create", element: { kind: "note", x: 0, y: 0, w: 200, h: 160, text: "Dunkles Menü\nmit Icons", color: "#fde68a" } },
            { op: "create", element: { kind: "comment", x: 10, y: 10, text: "Auch fürs Handy?" } },
          ],
        },
      });
      expect(created.status).toBe(200);
      const ids = BoardOpsResponse.parse(created.body).elements.map((element) => element.id);
      const res = await server.request("POST", `/api/workspaces/${workspaceId}/projects/${projectId}/messages`, { cookie: owner, body: { body: "Mach daraus einen Plan", boardElementIds: ids } });
      expect(res.status).toBe(201);
      const message = ChatMessage.parse(res.body);
      expect(message.body).toBe("Mach daraus einen Plan\n\nKontext vom Board: 1 Notiz, 1 Kommentar");
      const assigned = await assignedTo(String(message.jobId));
      expect(assigned.prompt.instruction).toContain("Mach daraus einen Plan\n\nKontext vom Board (2 ausgewählte Elemente):");
      expect(assigned.prompt.instruction).toContain(`- Notiz \`${String(ids[0])}\`: «Dunkles Menü mit Icons»`);
      expect(assigned.prompt.instruction).toContain(`- Kommentar \`${String(ids[1])}\`: «Auch fürs Handy?»`);
      expect(assigned.prompt.instruction).toContain("mcp__orca__board_view");

      const unknown = await server.request("POST", `/api/workspaces/${workspaceId}/projects/${projectId}/messages`, { cookie: owner, body: { body: "Los", boardElementIds: [randomUUID()] } });
      expect(unknown.status).toBe(400);
    });

    it("gibt eine Nachricht im Hauptkanal ohne Erwähnung dem Koordinator, der auch ohne Plan antworten darf", async () => {
      const message = await postMessage(server, owner, workspaceId, projectId, "Was könnten wir als nächstes angehen?");
      expect(message.jobId).not.toBeNull();
      const assigned = await assignedTo(String(message.jobId));
      expect(assigned.prompt.instruction).toBe("Was könnten wir als nächstes angehen?");
      expect(assigned.prompt.team).toContain("schlage keinen Plan vor");
      const job = (await jobsList()).find((row) => row.id === message.jobId);
      expect(job).toMatchObject({ agentHandle: "koordinator" });
    });

    it("gibt dem Koordinator den aktuellen Projektstand mit und startet ihn auch, wenn alle Plätze belegt sind", async () => {
      const conflicted = String((await postMessage(server, owner, workspaceId, projectId, "@code-reviewer Prüfe das Login")).jobId);
      await runJob(conflicted);
      await finishJob(conflicted, "succeeded");
      await server.sql`INSERT INTO change_sets (job_id, status, error) VALUES (${conflicted}, 'conflict', 'web: Konflikt in login.ts')`;
      const failed = String((await postMessage(server, owner, workspaceId, projectId, "@grafiker Male ein Logo")).jobId);
      await runJob(failed);
      await finishJob(failed, "failed", "Build kaputt");
      const retriedOrigin = String((await postMessage(server, owner, workspaceId, projectId, "@grafiker Male ein Icon")).jobId);
      await runJob(retriedOrigin);
      await finishJob(retriedOrigin, "failed", "Zeitlimit");
      const retry = await server.request("POST", `${base()}/jobs/${retriedOrigin}/retry`, { cookie: owner });
      expect(retry.status).toBe(201);
      const retried = Job.parse(retry.body).id;
      await runJob(retried);
      await finishJob(retried, "succeeded");
      const running = String((await postMessage(server, owner, workspaceId, projectId, "@code-reviewer Prüfe die Tests")).jobId);
      await runJob(running);

      // max_parallel_jobs = 1 und ein Job läuft: Der Koordinator bekommt trotzdem einen eigenen Platz.
      const question = await postMessage(server, owner, workspaceId, projectId, "ok sind alle jobs durch?");
      const assigned = await assignedTo(String(question.jobId));
      const team = assigned.prompt.team;
      const numbers = new Map((await jobsList()).map((job) => [job.id, job.number]));
      const n = (id: string): string => `#${String(numbers.get(id))}`;
      expect(team).toContain("Aktueller Projektstand");
      expect(team).toContain(`${n(running)} @code-reviewer: läuft`);
      expect(team).toContain(`${n(failed)} @grafiker: fehlgeschlagen`);
      expect(team).toContain("Fehler: Build kaputt");
      expect(team).toContain(`${n(conflicted)} @code-reviewer: Konflikt`);
      expect(team).toContain("Change Set: Merge-Konflikt (web: Konflikt in login.ts)");
      expect(team).toContain(`${n(retriedOrigin)} @grafiker: fehlgeschlagen, erneut versucht als ${n(retried)}`);
      expect(team).toContain(`Offen sind noch ${n(running)}, ${n(failed)}, ${n(conflicted)}.`);
      expect(team).not.toContain(`${n(String(question.jobId))} @koordinator`);
    });

    it("legt keinen Job an, wenn eine Nachricht im Hauptkanal nur Menschen erwähnt", async () => {
      const message = await postMessage(server, owner, workspaceId, projectId, "@ada-admin schau mal");
      expect(message.jobId).toBeNull();
    });

    it("lehnt propose_plan von einem gewöhnlichen Agent ab", async () => {
      const message = await postMessage(server, owner, workspaceId, projectId, "@code-reviewer prüfe das Modul");
      const jobId = String(message.jobId);
      await runJob(jobId);
      const requestId = callTool(jobId, { tool: "propose_plan", input: { summary: "x", tasks: [task("a", "code")] } });
      expect(await outcomeOf(requestId)).toEqual({ ok: false, error: "Nur der Koordinator kann einen Plan vorschlagen." });
    });

    it("zeigt den Plan im Thread des Koordinators und wartet auf Freigabe; Freigabe legt die Jobs mit Abhängigkeiten an", async () => {
      const { planId, jobId, threadId } = await proposeViaCoordinator([task("sprite", "grafik"), task("code", "code", ["sprite"])]);
      await finishJob(jobId, "succeeded");
      const plan = await planOf(planId);
      expect(plan).toMatchObject({ status: "proposed", canApprove: true, canEdit: true, requestedByName: "Ada Admin" });
      expect(plan.tasks.every((row) => row.jobId === null)).toBe(true);
      const thread = await threadOf(threadId);
      expect(thread.some((message) => message.planId === planId)).toBe(true);
      expect(await jobsList()).toHaveLength(1);
      // Der Hinweis im Hauptkanal zeigt dieselbe Plan-Karte: Freigabe ohne Umweg über den Thread.
      const pointer = (await listMessages(server, owner, workspaceId, projectId)).messages.find((message) => message.body.startsWith("Plan von #"));
      expect(pointer).toMatchObject({ threadId: null, kind: "system", planId });

      const res = await server.request("POST", `${base()}/plans/${planId}/approve`, { body: {}, cookie: owner });
      expect(res.status).toBe(200);
      const approved = Plan.parse(res.body);
      expect(approved).toMatchObject({ status: "executing", approvedByName: "Ada Admin" });
      const sprite = approved.tasks.find((row) => row.key === "sprite");
      const code = approved.tasks.find((row) => row.key === "code");
      expect(sprite?.jobId).toBeTruthy();
      expect(code?.jobId).toBeTruthy();
      // Ein Plan, ein Branch: beide Aufträge veröffentlichen auf den Branch des Plans (ein Pull Request).
      const coordinator = await jobOf(jobId);
      expect((await jobOf(String(sprite?.jobId))).branch).toBe(`orca/plan-${String(coordinator.number)}`);
      expect((await jobOf(String(code?.jobId))).branch).toBe(`orca/plan-${String(coordinator.number)}`);
      // Für den Ablauf-Graphen: der Plan hängt am Koordinator, der Code-Job am Sprite-Job.
      const listed = await jobsList();
      expect(listed.find((row) => row.id === sprite?.jobId)).toMatchObject({ dependsOnJobIds: [], plannedByJobId: jobId });
      expect(listed.find((row) => row.id === code?.jobId)).toMatchObject({ dependsOnJobIds: [sprite?.jobId], plannedByJobId: jobId });
      expect(listed.find((row) => row.id === jobId)).toMatchObject({ dependsOnJobIds: [], plannedByJobId: null });

      // Der Sprite-Job bekommt den Runner; der Code-Job wartet auf ihn (FR-JOB-12).
      await assignedTo(String(sprite?.jobId));
      const waiting = await jobOf(String(code?.jobId));
      expect(waiting).toMatchObject({ status: "queued", queueReason: `Wartet auf #${String(sprite?.jobNumber)}`, createdByName: "Ada Admin" });
      expect(socket.messages.some((message) => message.type === "assignJob" && message.jobId === code?.jobId)).toBe(false);
    });

    it("startet den nächsten Schritt nach dem Erfolg des Vorgängers und meldet den Abschluss im Koordinator-Thread", async () => {
      const { planId, jobId, threadId } = await proposeViaCoordinator([task("sprite", "grafik"), task("code", "code", ["sprite"])]);
      await finishJob(jobId, "succeeded");
      const approved = Plan.parse((await server.request("POST", `${base()}/plans/${planId}/approve`, { body: {}, cookie: owner })).body);
      const sprite = String(approved.tasks.find((row) => row.key === "sprite")?.jobId);
      const code = String(approved.tasks.find((row) => row.key === "code")?.jobId);
      await runJob(sprite);
      await finishJob(sprite, "succeeded");
      await runJob(code);
      await finishJob(code, "succeeded");

      await expect.poll(async () => (await planOf(planId)).status, { timeout: 3000 }).toBe("done");
      const summary = (await threadOf(threadId)).find((message) => message.body.startsWith("Plan abgeschlossen"));
      expect(summary?.body).toContain("alle Teilaufgaben sind erfolgreich");
      expect(summary?.body).toContain("- sprite (@grafik)");
    });

    it("hält den Nachfolger nach einem fehlgeschlagenen Vorgänger mit einem klaren Grund; der Plan endet als fehlgeschlagen", async () => {
      const { planId, jobId, threadId } = await proposeViaCoordinator([task("sprite", "grafik"), task("code", "code", ["sprite"])]);
      await finishJob(jobId, "succeeded");
      const approved = Plan.parse((await server.request("POST", `${base()}/plans/${planId}/approve`, { body: {}, cookie: owner })).body);
      const sprite = String(approved.tasks.find((row) => row.key === "sprite")?.jobId);
      const code = String(approved.tasks.find((row) => row.key === "code")?.jobId);
      await runJob(sprite);
      await finishJob(sprite, "failed", "Grafik-Tool kaputt");

      const failedNumber = String(approved.tasks[0]?.jobNumber);
      await expect.poll(async () => (await jobOf(code)).queueReason, { timeout: 2000 }).toBe(`Wartet auf #${failedNumber} (fehlgeschlagen)`);
      expect(await jobOf(code)).toMatchObject({ status: "queued" });
      expect(socket.messages.some((message) => message.type === "assignJob" && message.jobId === code)).toBe(false);

      // Der Koordinator schaut sich den Fehler an; solange bleibt der Plan offen. Startet er nichts neu, endet der Plan.
      const recovery = await recoveryOf(sprite);
      expect((await planOf(planId)).status).toBe("executing");
      await runJob(recovery);
      await finishJob(recovery, "succeeded");
      await expect.poll(async () => (await planOf(planId)).status, { timeout: 3000 }).toBe("failed");
      const summary = (await threadOf(threadId)).find((message) => message.body.startsWith("Plan abgeschlossen"));
      expect(summary?.body).toContain("nicht alle Teilaufgaben sind erfolgreich");
      expect(summary?.body).toContain("nicht gestartet");
    });

    it("close_plan schliesst einen fehlgeschlagenen Plan samt wartender Teilaufgabe, ohne etwas neu zu starten", async () => {
      const { planId, jobId } = await proposeViaCoordinator([task("sprite", "grafik"), task("code", "code", ["sprite"])]);
      await finishJob(jobId, "succeeded");
      const approved = Plan.parse((await server.request("POST", `${base()}/plans/${planId}/approve`, { body: {}, cookie: owner })).body);
      const sprite = String(approved.tasks.find((row) => row.key === "sprite")?.jobId);
      const code = String(approved.tasks.find((row) => row.key === "code")?.jobId);
      await runJob(sprite);
      await finishJob(sprite, "failed", "Grafik-Tool kaputt");
      const recovery = await recoveryOf(sprite);
      await runJob(recovery);
      await finishJob(recovery, "succeeded");
      await expect.poll(async () => (await planOf(planId)).status, { timeout: 3000 }).toBe("failed");

      const planNumber = (await jobOf(jobId)).number;
      const coordinator = String((await postMessage(server, owner, workspaceId, projectId, "@koordinator räum auf")).jobId);
      await runJob(coordinator);
      const outcome = await outcomeOf(callTool(coordinator, { tool: "close_plan", input: { plan: planNumber, reason: "Sprites kamen mit einem anderen Job." } }));
      expect(outcome).toEqual({ ok: true, result: { tool: "close_plan", plan: planNumber, closedJobs: [(await jobOf(sprite)).number, (await jobOf(code)).number].sort((a, b) => a - b) } });
      expect(await planOf(planId)).toMatchObject({ status: "done", closeReason: "Sprites kamen mit einem anderen Job." });
      expect(await jobOf(sprite)).toMatchObject({ status: "failed", closeReason: "Plan geschlossen: Sprites kamen mit einem anderen Job." });
      await expect.poll(async () => (await jobOf(code)).status, { timeout: 2000 }).toBe("cancelled");
      expect(socket.messages.some((message) => message.type === "assignJob" && message.jobId === code)).toBe(false);
      expect(await outcomeOf(callTool(coordinator, { tool: "close_plan", input: { plan: planNumber, reason: "Nochmal." } }))).toMatchObject({ ok: false });
      expect(await outcomeOf(callTool(coordinator, { tool: "close_plan", input: { plan: 999, reason: "Gibt es nicht." } }))).toMatchObject({ ok: false });
      await finishJob(coordinator, "succeeded");
    });

    it("startet ohne Freigabepflicht sofort und legt die Jobs direkt an", async () => {
      await setApprovalRequired(false);
      const { planId, jobId } = await proposeViaCoordinator([task("sprite", "grafik"), task("code", "code", ["sprite"])]);
      await finishJob(jobId, "succeeded");
      const plan = await planOf(planId);
      expect(plan).toMatchObject({ status: "executing", canApprove: false, canEdit: false });
      expect(plan.tasks.every((row) => row.jobId !== null)).toBe(true);
      expect(await jobsList()).toHaveLength(3);
    });

    it("erlaubt nur einen Plan je Koordinator-Lauf", async () => {
      const { jobId } = await proposeViaCoordinator([task("a", "code")]);
      const requestId = callTool(jobId, { tool: "propose_plan", input: { summary: "zweiter", tasks: [task("b", "code")] } });
      const outcome = await outcomeOf(requestId);
      expect(outcome.ok).toBe(false);
    });

    it("lehnt unbekannte Ziele und Repositories im Plan ab und legt nichts an", async () => {
      const message = await postMessage(server, owner, workspaceId, projectId, "@koordinator Plan bitte");
      const jobId = String(message.jobId);
      await runJob(jobId);
      const unknownTarget = callTool(jobId, { tool: "propose_plan", input: { summary: "x", tasks: [task("a", "niemand")] } });
      expect(await outcomeOf(unknownTarget)).toMatchObject({ ok: false });
      const unknownRepo = callTool(jobId, { tool: "propose_plan", input: { summary: "x", tasks: [{ ...task("a", "code"), repositories: ["gibt-es-nicht"] }] } });
      const repoOutcome = await outcomeOf(unknownRepo);
      expect(repoOutcome.ok).toBe(false);
      expect(repoOutcome.ok ? "" : repoOutcome.error).toContain("gibt-es-nicht");
      expect(await jobsList()).toHaveLength(1);
    });
  });

  describe("Fehlerbehandlung durch den Koordinator", () => {
    /** Plan sprite → code, freigegeben; sprite läuft und schlägt fehl. */
    async function failedPlan(error = "Test schlägt fehl: sprite.png fehlt"): Promise<{ planId: string; sprite: string; code: string; spriteNumber: number }> {
      const { planId, jobId } = await proposeViaCoordinator([task("sprite", "grafik"), task("code", "code", ["sprite"])]);
      await finishJob(jobId, "succeeded");
      const approved = Plan.parse((await server.request("POST", `${base()}/plans/${planId}/approve`, { body: {}, cookie: owner })).body);
      const sprite = String(approved.tasks.find((row) => row.key === "sprite")?.jobId);
      const code = String(approved.tasks.find((row) => row.key === "code")?.jobId);
      await runJob(sprite);
      await finishJob(sprite, "failed", error);
      return { planId, sprite, code, spriteNumber: (await jobOf(sprite)).number };
    }

    it("startet bei einem Fehlschlag eine Fehleranalyse mit Fehler, Auftrag und wartenden Jobs und kündigt sie im Hauptchat an", async () => {
      const { planId, sprite, spriteNumber } = await failedPlan();
      const recovery = await recoveryOf(sprite);
      const assign = await assignedTo(recovery);
      expect(assign.prompt.instruction).toContain(`Job #${String(spriteNumber)} (@grafiker, Plan-Schritt sprite) ist fehlgeschlagen`);
      expect(assign.prompt.instruction).toContain("Test schlägt fehl: sprite.png fehlt");
      expect(assign.prompt.instruction).toContain("Auftrag sprite");
      expect(assign.prompt.instruction).toContain("Reparaturversuch 1 von höchstens 2");
      expect(assign.prompt.team).toContain("mcp__orca__retry_job");
      expect(assign.permissions.mode).toBe("read_only");
      const main = await listMessages(server, owner, workspaceId, projectId);
      expect(main.messages.some((message) => message.body.startsWith(`Job #${String(spriteNumber)} (@grafiker, Plan-Schritt sprite) ist fehlgeschlagen. Ich schaue mir die Ursache an`))).toBe(true);
      const plan = await planOf(planId);
      expect(plan.status).toBe("executing");
    });

    it("retry_job mit angepasstem Auftrag: der Nachfolger wartet auf den neuen Versuch, läuft danach und der Plan wird fertig", async () => {
      const { planId, sprite, code } = await failedPlan();
      const recovery = await recoveryOf(sprite);
      await runJob(recovery);
      const spriteNumber = (await jobOf(sprite)).number;
      const requestId = callTool(recovery, { tool: "retry_job", input: { job: spriteNumber, instruction: "Auftrag sprite. Lege zuerst sprite.png an." } });
      const outcome = await outcomeOf(requestId);
      if (!outcome.ok || outcome.result.tool !== "retry_job") {
        throw new Error(`retry_job abgelehnt: ${outcome.ok ? "falsches Ergebnis" : outcome.error}`);
      }
      const retry = outcome.result.jobId;
      expect(await jobOf(retry)).toMatchObject({ retryOfJobId: sprite, agentHandle: "grafiker" });
      // Ein zweiter Aufruf derselben Fehleranalyse wird abgelehnt.
      const again = await outcomeOf(callTool(recovery, { tool: "retry_job", input: { job: spriteNumber } }));
      expect(again.ok).toBe(false);
      await finishJob(recovery, "succeeded");
      expect((await planOf(planId)).status).toBe("executing");

      const assign = await assignedTo(retry);
      expect(assign.prompt.instruction).toBe("Auftrag sprite. Lege zuerst sprite.png an.");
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

    it("nach zwei erfolglosen neuen Versuchen fragt hello-orca im Hauptchat einen Menschen statt weiter zu reparieren", async () => {
      const { planId, sprite } = await failedPlan();
      let failed = sprite;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const recovery = await recoveryOf(failed);
        await runJob(recovery);
        const outcome = await outcomeOf(callTool(recovery, { tool: "retry_job", input: { job: (await jobOf(failed)).number } }));
        if (!outcome.ok || outcome.result.tool !== "retry_job") {
          throw new Error("retry_job abgelehnt");
        }
        await finishJob(recovery, "succeeded");
        failed = outcome.result.jobId;
        await runJob(failed);
        await finishJob(failed, "failed", "Immer noch kaputt");
      }
      const number = (await jobOf(failed)).number;
      await expect
        .poll(async () => (await listMessages(server, owner, workspaceId, projectId)).messages.some((message) => message.body.startsWith(`Job #${String(number)} (@grafiker) ist auch nach 2 automatischen Reparaturversuchen fehlgeschlagen`)), { timeout: 3000 })
        .toBe(true);
      const rows = await server.sql<{ id: string }[]>`SELECT id FROM jobs WHERE recovers_job_id = ${failed}`;
      expect(rows).toHaveLength(0);
      await expect.poll(async () => (await planOf(planId)).status, { timeout: 3000 }).toBe("failed");
    });

    it("startet keine Fehleranalyse bei einem Nutzungslimit (der Job wartet), bei Jobs ohne Wartende und lehnt retry_job von gewöhnlichen Agents ab", async () => {
      const { planId, jobId } = await proposeViaCoordinator([task("sprite", "grafik"), task("code", "code", ["sprite"])]);
      await finishJob(jobId, "succeeded");
      const approved = Plan.parse((await server.request("POST", `${base()}/plans/${planId}/approve`, { body: {}, cookie: owner })).body);
      const sprite = String(approved.tasks.find((row) => row.key === "sprite")?.jobId);
      await runJob(sprite);
      socket.send({ type: "jobResult", jobId: sprite, status: "failed", repositories: [], error: "Nutzungslimit erreicht", usageLimit: { resetsAt: null } });
      // Ein Nutzungslimit ist kein Fehlschlag: Der Job geht zurück in die Queue und wartet auf neues Volumen.
      await expect.poll(async () => (await jobOf(sprite)).usageLimitUntil, { timeout: 2000 }).not.toBeNull();
      expect((await jobOf(sprite)).status).toBe("queued");
      // Das Limit sperrt den Host für alle Claude-Jobs; für den Rest des Tests wird es aufgehoben und der wartende Job
      // weggeräumt, damit er den einzigen Platz nicht belegt.
      await server.sql`UPDATE jobs SET status = 'cancelled' WHERE id = ${sprite}`;
      await server.sql`DELETE FROM usage_limits`;
      const lone = await postMessage(server, owner, workspaceId, projectId, "@code-reviewer prüfe das Modul");
      const loneId = String(lone.jobId);
      await runJob(loneId);
      const refused = await outcomeOf(callTool(loneId, { tool: "retry_job", input: { job: (await jobOf(sprite)).number } }));
      expect(refused).toMatchObject({ ok: false });
      await finishJob(loneId, "failed", "kaputt");
      await new Promise((resolve) => setTimeout(resolve, 300));
      const rows = await server.sql<{ id: string }[]>`SELECT id FROM jobs WHERE recovers_job_id IN (${sprite}, ${loneId})`;
      expect(rows).toHaveLength(0);
    });

    it("«Erneut versuchen» durch einen Menschen hängt den wartenden Nachfolger auf den neuen Versuch um", async () => {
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

  describe("Hänger lösen: release_job und Nachrichten im Thread wartender Jobs", () => {
    /** #A schlägt fehl, #B wartet per request_job (dependsOnCurrent) auf #A; #C ist ein anderer, erfolgreicher Job. */
    async function stuckChain(): Promise<{ failed: Job; waiting: Job; fix: Job }> {
      const origin = await postMessage(server, owner, workspaceId, projectId, "@code-reviewer baue das Modul");
      const failedId = String(origin.jobId);
      await runJob(failedId);
      const outcome = await outcomeOf(callTool(failedId, { tool: "request_job", input: { target: "grafik", instruction: "Bilder dazu", dependsOnCurrent: true } }));
      if (!outcome.ok || outcome.result.tool !== "request_job") {
        throw new Error("request_job abgelehnt");
      }
      await finishJob(failedId, "failed", ACCOUNT_LIMIT_ERROR);
      const fixMessage = await postMessage(server, owner, workspaceId, projectId, "@code-reviewer baue das Modul, diesmal richtig");
      const fixId = String(fixMessage.jobId);
      await runJob(fixId);
      await finishJob(fixId, "succeeded");
      return { failed: await jobOf(failedId), waiting: await jobOf(outcome.result.jobId), fix: await jobOf(fixId) };
    }

    it("eine Nachricht im Thread des wartenden Jobs geht an den Koordinator; release_job stellt ihn auf die Reparatur um und er läuft", async () => {
      const { failed, waiting, fix } = await stuckChain();
      await expect.poll(async () => (await jobOf(waiting.id)).queueReason, { timeout: 2000 }).toBe(`Wartet auf #${String(failed.number)} (fehlgeschlagen)`);

      await postMessage(server, owner, workspaceId, projectId, `Wo stehen wir hier? #${String(failed.number)} wurde durch #${String(fix.number)} behoben`, waiting.threadRootMessageId);
      const latestCoordinator = async (): Promise<string | undefined> =>
        (await server.sql<{ id: string }[]>`SELECT id FROM jobs WHERE coordinator AND recovers_job_id IS NULL ORDER BY number DESC LIMIT 1`)[0]?.id;
      await expect.poll(latestCoordinator, { timeout: 3000 }).toBeDefined();
      const coordinatorId = String(await latestCoordinator());
      const assign = await assignedTo(coordinatorId);
      expect(assign.prompt.instruction).toContain(`Ein Mensch schreibt im Thread von Job #${String(waiting.number)}`);
      expect(assign.prompt.instruction).toContain(`Vorgänger: #${String(failed.number)} (failed).`);
      expect(assign.prompt.team).toContain("mcp__orca__release_job");
      socket.send({ type: "jobStatus", jobId: coordinatorId, status: "running" });
      await expect.poll(async () => (await jobOf(coordinatorId)).status, { timeout: 2000 }).toBe("running");

      const released = await outcomeOf(callTool(coordinatorId, { tool: "release_job", input: { job: waiting.number, from: failed.number, replaceWith: fix.number } }));
      expect(released).toEqual({ ok: true, result: { tool: "release_job", jobNumber: waiting.number, waitingFor: [] } });
      // Die Antwort des Koordinators steht im Thread des wartenden Jobs.
      callTool(coordinatorId, { tool: "post_message", input: { text: "Erledigt: wartet jetzt auf die Reparatur." } });
      await finishJob(coordinatorId, "succeeded");
      const thread = await listMessages(server, owner, workspaceId, projectId, `?threadId=${waiting.threadRootMessageId}`);
      expect(thread.messages.some((message) => message.body === `Job #${String(waiting.number)} wartet nicht mehr auf #${String(failed.number)} und baut auf #${String(fix.number)} auf (vom Koordinator umgestellt).`)).toBe(true);
      await expect.poll(async () => (await listMessages(server, owner, workspaceId, projectId, `?threadId=${waiting.threadRootMessageId}`)).messages.some((message) => message.body === "Erledigt: wartet jetzt auf die Reparatur."), { timeout: 2000 }).toBe(true);

      const next = await assignedTo(waiting.id);
      expect(next.baseBranches).toEqual([fix.branch]);
    });

    it("release_job nur für den Koordinator und nur für wartende Jobs", async () => {
      const { failed, waiting } = await stuckChain();
      const agentJob = String((await postMessage(server, owner, workspaceId, projectId, "@code-reviewer noch was")).jobId);
      await runJob(agentJob);
      expect(await outcomeOf(callTool(agentJob, { tool: "release_job", input: { job: waiting.number } }))).toMatchObject({ ok: false });
      await finishJob(agentJob, "succeeded");
      const coordinator = String((await postMessage(server, owner, workspaceId, projectId, "@koordinator räum auf")).jobId);
      await runJob(coordinator);
      expect(await outcomeOf(callTool(coordinator, { tool: "release_job", input: { job: failed.number } }))).toMatchObject({ ok: false });
      expect(await outcomeOf(callTool(coordinator, { tool: "release_job", input: { job: waiting.number } }))).toMatchObject({ ok: true, result: { waitingFor: [] } });
      await finishJob(coordinator, "succeeded");
    });

    it("close_job schliesst einen überholten Fehlschlag ohne Neustart und bricht den wartenden Job ab", async () => {
      const { failed, waiting } = await stuckChain();
      const agentJob = String((await postMessage(server, owner, workspaceId, projectId, "@code-reviewer noch was")).jobId);
      await runJob(agentJob);
      expect(await outcomeOf(callTool(agentJob, { tool: "close_job", input: { job: failed.number, reason: "Erledigt." } }))).toMatchObject({ ok: false });
      await finishJob(agentJob, "succeeded");

      const coordinator = String((await postMessage(server, owner, workspaceId, projectId, "@koordinator schliess die alten Jobs")).jobId);
      const assign = await assignedTo(coordinator);
      expect(assign.prompt.team).toContain("mcp__orca__close_job");
      expect(assign.prompt.team).toContain("mcp__orca__close_plan");
      socket.send({ type: "jobStatus", jobId: coordinator, status: "running" });
      await expect.poll(async () => (await jobOf(coordinator)).status, { timeout: 2000 }).toBe("running");
      const before = (await jobsList()).length;

      const closedFailed = await outcomeOf(callTool(coordinator, { tool: "close_job", input: { job: failed.number, reason: "Durch den zweiten Anlauf ersetzt." } }));
      expect(closedFailed).toEqual({ ok: true, result: { tool: "close_job", jobNumber: failed.number, cancelled: false, blockedJobs: [waiting.number] } });
      expect(await jobOf(failed.id)).toMatchObject({ status: "failed", closeReason: "Durch den zweiten Anlauf ersetzt." });
      expect((await jobOf(failed.id)).closedAt).not.toBeNull();
      expect(await outcomeOf(callTool(coordinator, { tool: "close_job", input: { job: failed.number, reason: "Nochmal." } }))).toMatchObject({ ok: false, error: `Job #${String(failed.number)} ist schon geschlossen.` });
      expect(await outcomeOf(callTool(coordinator, { tool: "close_job", input: { job: (await jobOf(coordinator)).number, reason: "Ich." } }))).toMatchObject({ ok: false });

      const closedWaiting = await outcomeOf(callTool(coordinator, { tool: "close_job", input: { job: waiting.number, reason: "Bilder kamen anders." } }));
      expect(closedWaiting).toEqual({ ok: true, result: { tool: "close_job", jobNumber: waiting.number, cancelled: true, blockedJobs: [] } });
      await expect.poll(async () => (await jobOf(waiting.id)).status, { timeout: 2000 }).toBe("cancelled");
      expect((await jobOf(waiting.id)).closedAt).not.toBeNull();
      // Nichts wurde neu gestartet.
      expect((await jobsList()).length).toBe(before);
      const thread = await threadOf(waiting.threadRootMessageId);
      expect(thread.some((message) => message.body.includes(`Job #${String(waiting.number)} wurde vom Koordinator`) && message.body.includes("abgebrochen und geschlossen: Bilder kamen anders."))).toBe(true);
      await finishJob(coordinator, "succeeded");
    });
  });

  describe("Plan bearbeiten, freigeben und ablehnen (FR-KOOR-04)", () => {
    it("entfernt Teilaufgaben und ändert Ziel und Auftrag vor der Freigabe; Unbekanntes wird abgewiesen", async () => {
      const { planId, jobId, threadId } = await proposeViaCoordinator([task("sprite", "grafik"), task("code", "code", ["sprite"]), task("test", "code", ["code"])]);
      await finishJob(jobId, "succeeded");
      const bad = await server.request("PUT", `${base()}/plans/${planId}/tasks`, { body: { tasks: [task("sprite", "niemand")] }, cookie: owner });
      expect(bad.status).toBe(400);
      const dangling = await server.request("PUT", `${base()}/plans/${planId}/tasks`, { body: { tasks: [task("code", "code", ["sprite"])] }, cookie: owner });
      expect(dangling.status).toBe(400);

      const res = await server.request("PUT", `${base()}/plans/${planId}/tasks`, {
        body: { tasks: [task("sprite", "code", [], "Neuer Auftrag"), task("code", "code", ["sprite"])] },
        cookie: owner,
      });
      expect(res.status).toBe(200);
      const edited = Plan.parse(res.body);
      expect(edited.tasks.map((row) => row.key)).toEqual(["sprite", "code"]);
      expect(edited.tasks[0]).toMatchObject({ target: "code", instruction: "Neuer Auftrag" });
      const thread = await threadOf(threadId);
      expect(thread.some((message) => message.body.includes("Neuer Auftrag"))).toBe(true);
    });

    it("erlaubt das Bearbeiten nur Owner, Admins und dem Auftraggeber", async () => {
      const { planId, jobId } = await proposeViaCoordinator([task("a", "code")]);
      await finishJob(jobId, "succeeded");
      const mia = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
      const res = await server.request("PUT", `${base()}/plans/${planId}/tasks`, { body: { tasks: [task("a", "grafik")] }, cookie: mia.cookie });
      expect(res.status).toBe(409);
      expect((await planOf(planId, mia.cookie)).canEdit).toBe(false);
    });

    it("lässt keine Änderung nach der Freigabe zu", async () => {
      const { planId, jobId } = await proposeViaCoordinator([task("a", "code")]);
      await finishJob(jobId, "succeeded");
      await server.request("POST", `${base()}/plans/${planId}/approve`, { body: {}, cookie: owner });
      const res = await server.request("PUT", `${base()}/plans/${planId}/tasks`, { body: { tasks: [task("a", "grafik")] }, cookie: owner });
      expect(res.status).toBe(409);
      const again = await server.request("POST", `${base()}/plans/${planId}/approve`, { body: {}, cookie: owner });
      expect(again.status).toBe(409);
    });

    it("Ablehnen beendet den Plan ohne Jobs und hinterlässt einen Hinweis im Thread", async () => {
      const { planId, jobId, threadId } = await proposeViaCoordinator([task("a", "code")]);
      await finishJob(jobId, "succeeded");
      const res = await server.request("POST", `${base()}/plans/${planId}/reject`, { body: {}, cookie: owner });
      expect(Plan.parse(res.body).status).toBe("rejected");
      expect(await jobsList()).toHaveLength(1);
      expect((await threadOf(threadId)).some((message) => message.body.startsWith("Plan abgelehnt"))).toBe(true);
    });
  });

  describe("request_job (FR-MCP-04)", () => {
    async function runningJob(text = "@code-reviewer prüfe das Modul"): Promise<string> {
      const message = await postMessage(server, owner, workspaceId, projectId, text);
      const jobId = String(message.jobId);
      await runJob(jobId);
      return jobId;
    }

    it("legt einen Auftrag für das Ziel an, dem Auftraggeber zugerechnet, und wartet auf den aktuellen Job", async () => {
      const origin = await runningJob();
      const requestId = callTool(origin, { tool: "request_job", input: { target: "grafik", instruction: "Ein Sprite", dependsOnCurrent: true } });
      const outcome = await outcomeOf(requestId);
      expect(outcome.ok && outcome.result.tool === "request_job").toBe(true);
      const jobId = outcome.ok && outcome.result.tool === "request_job" ? outcome.result.jobId : "";
      const requested = await jobOf(jobId);
      const originJob = await jobOf(origin);
      expect(requested).toMatchObject({ agentHandle: "grafiker", createdByName: "Ada Admin", requestedByJobId: origin, status: "queued" });
      expect(requested.queueReason).toBe(`Wartet auf #${String(originJob.number)}`);
      const root = (await listMessages(server, owner, workspaceId, projectId)).messages.find((message) => message.body.startsWith("Auftrag von @code-reviewer"));
      expect(root).toMatchObject({ kind: "agent", body: "Auftrag von @code-reviewer: Ein Sprite", threadId: null });

      // Der Auftraggeber endet erfolgreich: der Auftrag startet.
      await finishJob(origin, "succeeded");
      // Der Job bekommt den Branch des erfolgreichen Vorgängers als Basis mit.
      const assigned = await assignedTo(jobId);
      expect(assigned.baseBranches).toEqual([originJob.branch]);
    });

    it("ohne dependsOnCurrent startet der Auftrag nach der Queue-Logik, nicht nach dem Auftraggeber", async () => {
      const origin = await runningJob();
      const outcome = await outcomeOf(callTool(origin, { tool: "request_job", input: { dependsOnCurrent: false, target: "grafik", instruction: "Sofort" } }));
      const jobId = outcome.ok && outcome.result.tool === "request_job" ? outcome.result.jobId : "";
      const requested = await jobOf(jobId);
      expect(requested.queueReason).not.toContain("Wartet auf");
    });

    it("höchstens 10 Aufträge je Job", async () => {
      const origin = await runningJob();
      for (let index = 0; index < 10; index += 1) {
        const outcome = await outcomeOf(callTool(origin, { tool: "request_job", input: { dependsOnCurrent: false, target: "grafik", instruction: `Auftrag ${String(index)}` } }));
        expect(outcome.ok).toBe(true);
      }
      const eleventh = await outcomeOf(callTool(origin, { tool: "request_job", input: { dependsOnCurrent: false, target: "grafik", instruction: "zu viel" } }));
      expect(eleventh).toEqual({ ok: false, error: "Dieser Job hat schon 10 Aufträge gestellt; mehr sind nicht erlaubt." });
    });

    it("höchstens drei Stufen: ein Auftrag der Tiefe 3 darf keinen weiteren stellen", async () => {
      const origin = await runningJob();
      await server.sql`UPDATE jobs SET request_depth = 3 WHERE id = ${origin}`;
      const outcome = await outcomeOf(callTool(origin, { tool: "request_job", input: { dependsOnCurrent: false, target: "grafik", instruction: "Tief" } }));
      expect(outcome.ok).toBe(false);
      expect(outcome.ok ? "" : outcome.error).toContain("zu tief");
    });

    it("meldet unbekannte Ziele und Repositories", async () => {
      const origin = await runningJob();
      expect(await outcomeOf(callTool(origin, { tool: "request_job", input: { dependsOnCurrent: false, target: "niemand", instruction: "x" } }))).toMatchObject({ ok: false });
      expect(await outcomeOf(callTool(origin, { tool: "request_job", input: { dependsOnCurrent: false, target: "grafik", instruction: "x", repositories: ["fehlt"] } }))).toMatchObject({ ok: false });
    });
  });

  describe("Umverteilen wartender Jobs (FR-KOOR-04)", () => {
    it("ein wartender Job kann vom Ersteller einem anderen Agent zugewiesen werden", async () => {
      await postMessage(server, owner, workspaceId, projectId, "@code-reviewer erster Auftrag");
      const waiting = await postMessage(server, owner, workspaceId, projectId, "@code-reviewer zweiter Auftrag");
      const jobId = String(waiting.jobId);
      expect(await jobOf(jobId)).toMatchObject({ status: "queued" });
      const res = await server.request("POST", `${base()}/jobs/${jobId}/retarget`, { body: { target: "grafik" }, cookie: owner });
      expect(res.status).toBe(200);
      expect(Job.parse(res.body)).toMatchObject({ agentHandle: "grafiker", teamName: "Grafik" });
    });

    it("Mitglieder ohne Rechte dürfen nicht umverteilen; laufende Jobs lassen sich nicht umverteilen", async () => {
      const running = await postMessage(server, owner, workspaceId, projectId, "@code-reviewer läuft");
      await runJob(String(running.jobId));
      const waiting = await postMessage(server, owner, workspaceId, projectId, "@code-reviewer wartet");
      const mia = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
      const denied = await server.request("POST", `${base()}/jobs/${String(waiting.jobId)}/retarget`, { body: { target: "grafik" }, cookie: mia.cookie });
      expect(denied.status).toBe(403);
      const conflict = await server.request("POST", `${base()}/jobs/${String(running.jobId)}/retarget`, { body: { target: "grafik" }, cookie: owner });
      expect(conflict.status).toBe(409);
      const unknown = await server.request("POST", `${base()}/jobs/${String(waiting.jobId)}/retarget`, { body: { target: "niemand" }, cookie: owner });
      expect(unknown.status).toBe(400);
    });
  });
});
