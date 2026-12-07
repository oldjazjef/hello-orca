import { type AssignJobMessage, ChangeSet, type ChatMessage, JobDetail, type MergeChangeSetMessage, MergeSettings, type RefreshChangeSetMessage, type ServerToHostMessage } from "@orca/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { connectHost, enrollHost, TestHostSocket, type EnrolledHost } from "./host-client.js";
import { databaseUrl, registerMember, setupAdmin, startServer, type TestServer } from "./helpers.js";
import { agentBody, createProject, createTemplate, idOf, instantiate, listMessages, postMessage, startRunningRunner, teamBody } from "./work-helpers.js";

process.env["ORCA_LOGIN_RATE_LIMIT"] = "1000";

const AuditRow = z.object({ entries: z.array(z.object({ action: z.string(), target: z.record(z.string(), z.union([z.string(), z.number(), z.null()])) })) });
const sha = "b".repeat(40);

describe.skipIf(databaseUrl === undefined)("Change Sets: Freigabe, Merge und PR-Stand (FR-MERGE-01..05, mit Postgres)", () => {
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
    // Zweites Repository: die Merge-Reihenfolge hat dann zwei Glieder.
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

  /** Legt einen Job an, wartet auf die Zuweisung und liefert Job-ID und Thread-Wurzel. */
  async function assignedJob(cookie = owner, body = "@code-reviewer baue die Funktion"): Promise<{ jobId: string; threadId: string }> {
    const message: ChatMessage = await postMessage(server, cookie, workspaceId, projectId, body);
    const assigned = await socket.waitFor("assignJob", 3000);
    expect(assigned.jobId).toBe(String(message.jobId));
    return { jobId: assigned.jobId, threadId: message.id };
  }

  /** Meldet einen erfolgreichen Job mit PRs in `hello` und `assets` (Change Set). */
  function reportResult(jobId: string): void {
    socket.send({
      type: "jobResult",
      jobId,
      status: "succeeded",
      summary: "Fertig.",
      repositories: [
        { alias: "hello", branch: "orca/job-1", pushed: true, commitCount: 1, pullRequestUrl: "https://github.com/octocat/Hello-World/pull/7" },
        { alias: "assets", branch: "orca/job-1", pushed: true, commitCount: 2, pullRequestUrl: "https://github.com/octocat/Spoon-Knife/pull/8" },
      ],
    });
  }

  /** Alle bisher empfangenen Nachrichten eines Typs. */
  function messagesOf<T extends ServerToHostMessage["type"]>(type: T): Extract<ServerToHostMessage, { type: T }>[] {
    return socket.messages.filter((message): message is Extract<ServerToHostMessage, { type: T }> => message.type === type);
  }

  /** Wartet auf eine Nachricht des Typs, die nach den ersten `before` eingetroffen ist (für wiederholte Anfragen). */
  async function nextOf<T extends ServerToHostMessage["type"]>(type: T, before: number): Promise<Extract<ServerToHostMessage, { type: T }>> {
    await expect.poll(() => messagesOf(type).length, { timeout: 3000 }).toBeGreaterThan(before);
    const message = messagesOf(type)[before];
    if (message === undefined) {
      throw new Error(`Keine Nachricht ${type}.`);
    }
    return message;
  }

  /** Der Host antwortet auf `refreshChangeSet` mit dem gewünschten PR-Stand. */
  async function answerRefresh(jobId: string, changeSetId: string, states: { alias: string; prState: "open" | "conflict"; mergeable: boolean }[]): Promise<void> {
    const refresh = await socket.waitFor("refreshChangeSet", 3000);
    expect(refresh.jobId).toBe(jobId);
    socket.send({ type: "prStatus", jobId, changeSetId: refresh.changeSetId, repositories: states });
  }

  async function detailOf(jobId: string): Promise<JobDetail> {
    const res = await server.request("GET", `${projectPath()}/jobs/${jobId}`, { cookie: owner });
    expect(res.status).toBe(200);
    return JobDetail.parse(res.body);
  }

  /** Ein Job mit Change Set, dessen PRs der Host als offen und mergebar gemeldet hat. */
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

  /** Die ID des Change Sets; wartet, bis der Server es nach dem Ergebnis angelegt hat. */
  async function changeSetIdOf(jobId: string): Promise<string> {
    const found = async (): Promise<string | undefined> => z.array(z.object({ id: z.uuid() })).parse(await server.sql`SELECT id FROM change_sets WHERE job_id = ${jobId}`)[0]?.id;
    let id: string | undefined;
    await expect.poll(async () => {
      id = await found();
      return id !== undefined;
    }, { timeout: 3000 }).toBe(true);
    if (id === undefined) {
      throw new Error("Kein Change Set.");
    }
    return id;
  }

  async function approve(jobId: string, cookie = owner): Promise<{ status: number; body: unknown }> {
    return server.request("POST", `${projectPath()}/jobs/${jobId}/change-set/approve-and-merge`, { cookie, body: {} });
  }

  describe("Anlegen und PR-Stand (FR-MERGE-01/02, FR-CHAT-06)", () => {
    it("legt das Change Set aus dem Ergebnis an, fragt den PR-Stand ab und benachrichtigt den Ersteller", async () => {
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

      // Der Stand ist „bereit zur Freigabe“: Mitteilung im Hauptkanal mit Erwähnung des Erstellers.
      await expect
        .poll(async () => (await listMessages(server, owner, workspaceId, projectId)).messages.some((message) => message.body.includes("ist bereit zur Freigabe")), { timeout: 2000 })
        .toBe(true);
      const main = await listMessages(server, owner, workspaceId, projectId);
      const ready = main.messages.find((message) => message.body.includes("ist bereit zur Freigabe"));
      expect(ready?.body).toContain("Change Set #1 ist bereit zur Freigabe");
      expect(ready?.kind).toBe("system");
      expect(ready?.mentions.map((mention) => mention.kind)).toEqual(["user"]);
      expect(ready?.body.startsWith("@ada-admin")).toBe(true);
      expect(threadId).not.toBe(ready?.id);
    });

    it("ersetzt das offene Change Set eines früheren Jobs, der auf denselben PR gepusht hat", async () => {
      const first = await assignedJob();
      reportResult(first.jobId);
      await changeSetIdOf(first.jobId);
      const message = await postMessage(server, owner, workspaceId, projectId, "@code-reviewer prüfe nochmal");
      const assigned = await nextOf("assignJob", 1);
      const second = { jobId: assigned.jobId };
      expect(second.jobId).toBe(String(message.jobId));
      reportResult(second.jobId);
      await changeSetIdOf(second.jobId);
      await expect.poll(async () => (await detailOf(first.jobId)).changeSet, { timeout: 2000 }).toBeNull();
      expect((await detailOf(second.jobId)).changeSet?.status).toBe("open");
    });

    it("meldet einen Job ohne PR nicht als Change Set", async () => {
      const { jobId } = await assignedJob();
      socket.send({ type: "jobResult", jobId, status: "succeeded", repositories: [{ alias: "hello", branch: "orca/job-1", pushed: false, commitCount: 0 }] });
      await expect.poll(async () => (await detailOf(jobId)).status, { timeout: 2000 }).toBe("succeeded");
      expect((await detailOf(jobId)).changeSet).toBeNull();
    });
  });

  describe("Freigabe und Merge (FR-MERGE-03/04)", () => {
    it("lässt ein Mitglied ohne members_may_merge nicht freigeben, mit der Einstellung aber den eigenen Job", async () => {
      const member = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
      // Der Runner des Owners nimmt standardmässig nur dessen Jobs (Policy „own_only“); für ein Mitglied öffnen wir ihn.
      const runnerRows = await server.sql<{ id: string }[]>`SELECT id FROM runners WHERE project_id = ${projectId}`;
      const runnerId = runnerRows[0]?.id;
      await server.request("PATCH", `${projectPath()}/runners/${String(runnerId)}`, { cookie: owner, body: { policy: "everyone" } });
      const { jobId } = await assignedJob(member.cookie, "@code-reviewer prüfe das");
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
        body: { mergeOrder: [], mergeMethod: "squash", membersMayMerge: true },
      });
      expect(MergeSettings.parse(settings.body).membersMayMerge).toBe(true);

      const allowed = await approve(jobId, member.cookie);
      expect(allowed.status).toBe(200);
      expect(ChangeSet.parse(allowed.body).status).toBe("merging");
      await socket.waitFor("mergeChangeSet", 3000);
    });

    it("verweigert Mitgliedern die Freigabe fremder Jobs, auch mit members_may_merge", async () => {
      const member = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
      await server.request("PUT", `${projectPath()}/merge-settings`, { cookie: owner, body: { mergeOrder: [], mergeMethod: "squash", membersMayMerge: true } });
      const { jobId } = await readyChangeSet();
      expect((await approve(jobId, member.cookie)).status).toBe(403);
    });

    it("antwortet mit 409 und dem Namen des Runner-Besitzers, wenn der Host offline ist", async () => {
      const { jobId } = await readyChangeSet();
      await server.sql`UPDATE hosts SET status = 'offline' WHERE id = ${host.hostId}`;
      const res = await approve(jobId);
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ message: "Runner von Ada Admin ist offline." });
    });

    it("schickt mergeChangeSet in der Merge-Reihenfolge des Projekts und speichert die Position", async () => {
      await server.request("PUT", `${projectPath()}/merge-settings`, {
        cookie: owner,
        body: { mergeOrder: ["assets", "hello"], mergeMethod: "rebase", membersMayMerge: false },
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

    it("verarbeitet mergeResult „gemergt“: Zeilen, Thread, Audit und Status", async () => {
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

      const thread = await listMessages(server, owner, workspaceId, projectId, `?threadId=${threadId}`);
      expect(thread.messages.some((message) => message.body.includes("Merge «hello»: gemergt"))).toBe(true);
      expect(thread.messages.some((message) => message.body === "Change Set #1: vollständig gemergt.")).toBe(true);

      const audit = AuditRow.parse((await server.request("GET", `/api/workspaces/${workspaceId}/audit`, { cookie: owner })).body);
      expect(audit.entries.map((entry) => entry.action)).toEqual(expect.arrayContaining(["change_set.approved", "change_set.merged"]));
      const merged = audit.entries.find((entry) => entry.action === "change_set.merged");
      expect(merged?.target).toMatchObject({ jobId, number: 1 });
    });

    it("meldet partially_merged mit Details und protokolliert den Fehler als Merge-Fehlschlag", async () => {
      const { jobId, threadId } = await readyChangeSet();
      expect((await approve(jobId)).status).toBe(200);
      await socket.waitFor("mergeChangeSet", 3000);
      socket.send({
        type: "mergeResult",
        jobId,
        changeSetId: await changeSetIdOf(jobId),
        status: "partially_merged",
        error: "Merge von «hello» fehlgeschlagen: Branch protection",
        repositories: [
          { alias: "assets", prState: "merged", mergeable: null, mergeCommitSha: sha },
          { alias: "hello", prState: "open", mergeable: true, error: "Merge von «hello» fehlgeschlagen: Branch protection" },
        ],
      });
      await expect.poll(async () => (await detailOf(jobId)).changeSet?.status, { timeout: 2000 }).toBe("partially_merged");
      const detail = await detailOf(jobId);
      expect(detail.changeSet?.error).toContain("Branch protection");
      expect(detail.repositories.find((row) => row.alias === "hello")?.mergeError).toContain("Branch protection");

      const thread = await listMessages(server, owner, workspaceId, projectId, `?threadId=${threadId}`);
      expect(thread.messages.some((message) => message.body.includes("teilweise gemergt"))).toBe(true);
      const audit = AuditRow.parse((await server.request("GET", `/api/workspaces/${workspaceId}/audit`, { cookie: owner })).body);
      expect(audit.entries.some((entry) => entry.action === "change_set.merge_failed")).toBe(true);
    });

    it("lässt keinen zweiten Merge zu, solange einer läuft", async () => {
      const { jobId } = await readyChangeSet();
      expect((await approve(jobId)).status).toBe(200);
      const again = await approve(jobId);
      expect(again.status).toBe(409);
    });
  });

  describe("Aktualisieren und Konfliktjob (FR-CHAT-06, FR-MERGE-05)", () => {
    it("aktualisiert den Stand auf Anforderung und setzt den Zustand Konflikt", async () => {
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

    it("startet einen Konfliktjob auf dem bestehenden Branch des Jobs", async () => {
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

    it("verlangt für den Konfliktjob einen Konflikt", async () => {
      const { jobId } = await readyChangeSet();
      const res = await server.request("POST", `${projectPath()}/jobs/${jobId}/change-set/conflict-job`, { cookie: owner, body: {} });
      expect(res.status).toBe(409);
    });
  });

  describe("Merge-Einstellungen (FR-MERGE-04)", () => {
    it("liest die Einstellungen für alle Mitglieder, ändert sie nur für Owner und Admins und prüft Aliasse", async () => {
      const member = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
      const read = await server.request("GET", `${projectPath()}/merge-settings`, { cookie: member.cookie });
      expect(MergeSettings.parse(read.body)).toEqual({ mergeOrder: [], mergeMethod: "squash", membersMayMerge: false });
      const denied = await server.request("PUT", `${projectPath()}/merge-settings`, { cookie: member.cookie, body: { mergeOrder: [], mergeMethod: "squash", membersMayMerge: true } });
      expect(denied.status).toBe(403);
      const unknown = await server.request("PUT", `${projectPath()}/merge-settings`, { cookie: owner, body: { mergeOrder: ["gibt-es-nicht"], mergeMethod: "squash", membersMayMerge: false } });
      expect(unknown.status).toBe(400);
    });
  });
});
