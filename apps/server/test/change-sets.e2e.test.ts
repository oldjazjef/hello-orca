import { type AgentOutcome, type AgentRequestMessage, type AgentResponseMessage, type AgentToolCall, type AssignJobMessage, ChangeSet, type ChatMessage, JobDetail, type MergeChangeSetMessage, MergeSettings, type RefreshChangeSetMessage, type ServerToHostMessage } from "@orca/protocol";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { connectHost, enrollHost, TestHostSocket, type EnrolledHost } from "./host-client.js";
import { databaseUrl, registerMember, setupAdmin, startServer, type TestServer } from "./helpers.js";
import { agentBody, createProject, createTemplate, idOf, instantiate, listMessages, postMessage, startRunningRunner, teamBody } from "./work-helpers.js";

process.env["ORCA_LOGIN_RATE_LIMIT"] = "1000";
// Schneller Takt für den Auto-Merge-Wächter (Standard 30 s); er betrifft nur Projekte mit Auto-Merge.
process.env["ORCA_AUTO_MERGE_INTERVAL_MS"] = "200";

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
  async function answerRefresh(
    jobId: string,
    changeSetId: string,
    states: { alias: string; prState: "open" | "conflict"; mergeable: boolean; checks?: "none" | "pending" | "passing" | "failing" }[],
  ): Promise<void> {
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

      // Der Stand ist „bereit zur Freigabe“: Der Koordinator übernimmt (Freigabe-Lauf) und kündigt das im Hauptkanal mit
      // Erwähnung des Erstellers an; seine Empfehlung steht danach direkt darunter.
      await expect
        .poll(async () => (await listMessages(server, owner, workspaceId, projectId)).messages.some((message) => message.body.includes("ist bereit zur Freigabe")), { timeout: 2000 })
        .toBe(true);
      const main = await listMessages(server, owner, workspaceId, projectId);
      const ready = main.messages.find((message) => message.body.includes("ist bereit zur Freigabe"));
      expect(ready?.body).toContain("Change Set #1 von code-reviewer ist bereit zur Freigabe");
      expect(ready?.kind).toBe("agent");
      expect(ready?.mentions.map((mention) => mention.kind)).toEqual(["user"]);
      expect(ready?.body.startsWith("@ada-admin")).toBe(true);
      expect(threadId).not.toBe(ready?.id);
      const reviews = z
        .array(z.object({ number: z.number(), coordinator: z.boolean(), instruction: z.string() }))
        .parse(await server.sql`SELECT number, coordinator, instruction FROM jobs WHERE reviews_job_id = ${jobId}`);
      expect(reviews).toHaveLength(1);
      expect(reviews[0]?.coordinator).toBe(true);
      expect(reviews[0]?.instruction).toContain("Du darfst #1 nicht selbst mergen");
      expect(ready?.jobId).not.toBeNull();
      const view = await detailOf(jobId);
      expect(view.changeSet?.autoMergeNote).toContain("Der Koordinator prüft die Freigabe");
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
        body: { mergeOrder: [], mergeMethod: "squash", membersMayMerge: true, autoMerge: false },
      });
      expect(MergeSettings.parse(settings.body).membersMayMerge).toBe(true);

      const allowed = await approve(jobId, member.cookie);
      expect(allowed.status).toBe(200);
      expect(ChangeSet.parse(allowed.body).status).toBe("merging");
      await socket.waitFor("mergeChangeSet", 3000);
    });

    it("verweigert Mitgliedern die Freigabe fremder Jobs, auch mit members_may_merge", async () => {
      const member = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
      await server.request("PUT", `${projectPath()}/merge-settings`, { cookie: owner, body: { mergeOrder: [], mergeMethod: "squash", membersMayMerge: true, autoMerge: false } });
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
        body: { mergeOrder: ["assets", "hello"], mergeMethod: "rebase", membersMayMerge: false, autoMerge: false },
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

  describe("Auto-Merge (Projekteinstellung autoMerge)", () => {
    async function setAutoMerge(autoMerge: boolean): Promise<void> {
      const res = await server.request("PUT", `${projectPath()}/merge-settings`, {
        cookie: owner,
        body: { mergeOrder: [], mergeMethod: "squash", membersMayMerge: false, autoMerge },
      });
      expect(res.status).toBe(200);
      expect(MergeSettings.parse(res.body).autoMerge).toBe(autoMerge);
    }

    /** Ein Job mit Change Set; der Host wurde noch nicht nach dem PR-Stand gefragt. */
    async function jobWithChangeSet(): Promise<{ jobId: string; threadId: string; changeSetId: string; refresh: RefreshChangeSetMessage }> {
      const { jobId, threadId } = await assignedJob();
      reportResult(jobId);
      const refresh = await socket.waitFor("refreshChangeSet", 3000);
      return { jobId, threadId, changeSetId: refresh.changeSetId, refresh };
    }

    function sendStatus(jobId: string, changeSetId: string, repositories: { alias: string; prState: "open" | "conflict"; mergeable: boolean; checks?: "none" | "pending" | "passing" | "failing" }[]): void {
      socket.send({ type: "prStatus", jobId, changeSetId, repositories });
    }

    const both = (checks: "none" | "pending" | "passing" | "failing", mergeable = true) => [
      { alias: "assets", prState: "open" as const, mergeable, checks },
      { alias: "hello", prState: "open" as const, mergeable, checks },
    ];

    async function mainChatTexts(): Promise<string[]> {
      return (await listMessages(server, owner, workspaceId, projectId)).messages.filter((message) => message.kind === "system" || message.kind === "agent").map((message) => message.body);
    }

    async function threadTexts(threadId: string): Promise<string[]> {
      return (await listMessages(server, owner, workspaceId, projectId, `?threadId=${threadId}`)).messages.map((message) => message.body);
    }

    it("speichert die Einstellung; Standard ist aus", async () => {
      const read = await server.request("GET", `${projectPath()}/merge-settings`, { cookie: owner });
      expect(MergeSettings.parse(read.body).autoMerge).toBe(false);
      await setAutoMerge(true);
      expect(MergeSettings.parse((await server.request("GET", `${projectPath()}/merge-settings`, { cookie: owner })).body).autoMerge).toBe(true);
    });

    it("mergt ein mergebares Change Set mit grünen Checks ohne Freigabe; der Thread nennt den Auto-Merge", async () => {
      await setAutoMerge(true);
      const { jobId, threadId, changeSetId } = await jobWithChangeSet();
      sendStatus(jobId, changeSetId, both("passing"));

      const merge: MergeChangeSetMessage = await socket.waitFor("mergeChangeSet", 3000);
      expect(merge).toMatchObject({ jobId, changeSetId, method: "squash" });
      expect(merge.repositories.map((row) => row.alias)).toEqual(["assets", "hello"]);
      const rows = z.array(z.object({ status: z.string(), approved_by: z.string().nullable() })).parse(await server.sql`SELECT status, approved_by FROM change_sets WHERE id = ${changeSetId}`);
      expect(rows).toEqual([{ status: "merging", approved_by: null }]);
      expect(await threadTexts(threadId)).toContain("Change Set #1 wird automatisch gemergt (Projekteinstellung). Merge-Methode: squash.");
      // Ohne Mensch keine „bereit zur Freigabe“-Mitteilung im Hauptkanal.
      expect((await mainChatTexts()).some((text) => text.includes("bereit zur Freigabe"))).toBe(false);

      socket.send({
        type: "mergeResult",
        jobId,
        changeSetId,
        status: "merged",
        repositories: [
          { alias: "assets", prState: "merged", mergeCommitSha: sha },
          { alias: "hello", prState: "merged", mergeCommitSha: sha },
        ],
      });
      await expect.poll(async () => (await detailOf(jobId)).changeSet?.status, { timeout: 3000 }).toBe("merged");
    });

    it("mergt auch ohne Checks (Host meldet none) und mit einem älteren Host ohne Angabe", async () => {
      await setAutoMerge(true);
      const { jobId, changeSetId } = await jobWithChangeSet();
      sendStatus(jobId, changeSetId, [
        { alias: "assets", prState: "open", mergeable: true },
        { alias: "hello", prState: "open", mergeable: true },
      ]);
      await socket.waitFor("mergeChangeSet", 3000);
    });

    it("mergt nicht bei Auto-Merge aus: das Change Set bleibt offen und wird als bereit gemeldet", async () => {
      const { jobId, changeSetId } = await jobWithChangeSet();
      sendStatus(jobId, changeSetId, both("passing"));
      await expect.poll(async () => (await mainChatTexts()).some((text) => text.includes("bereit zur Freigabe")), { timeout: 3000 }).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(messagesOf("mergeChangeSet")).toHaveLength(0);
      expect((await detailOf(jobId)).changeSet?.status).toBe("open");
    });

    it("mergt bei roten Checks nicht und meldet es genau einmal im Hauptchat", async () => {
      await setAutoMerge(true);
      const { jobId, changeSetId } = await jobWithChangeSet();
      sendStatus(jobId, changeSetId, both("failing"));
      const notice = "Change Set #1 von code-reviewer wird nicht automatisch gemergt: Checks in «assets» sind rot. Ich schaue es mir an und merge selbst oder frage hier nach.";
      await expect.poll(mainChatTexts, { timeout: 3000 }).toContain(notice);

      // Zweiter gleicher Stand: keine zweite Meldung.
      const before = messagesOf("refreshChangeSet").length;
      await server.request("POST", `${projectPath()}/jobs/${jobId}/change-set/refresh`, { cookie: owner, body: {} });
      const refresh = await nextOf("refreshChangeSet", before);
      sendStatus(jobId, refresh.changeSetId, both("failing"));
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect((await mainChatTexts()).filter((text) => text === notice)).toHaveLength(1);
      expect(messagesOf("mergeChangeSet")).toHaveLength(0);
      const main = (await listMessages(server, owner, workspaceId, projectId)).messages.find((message) => message.body === notice);
      // Die Meldung ist die Ankündigung des Koordinators, der die Freigabe übernimmt (Freigabe-Lauf für #1).
      expect(main?.kind).toBe("agent");
      const reviews = z.array(z.object({ id: z.uuid() })).parse(await server.sql`SELECT id FROM jobs WHERE reviews_job_id = ${jobId}`);
      expect(reviews).toHaveLength(1);
      expect(main?.jobId).toBe(reviews[0]?.id);
      expect((await detailOf(jobId)).changeSet?.autoMergeNote).toContain("Der Koordinator prüft die Freigabe");
      expect((await detailOf(jobId)).changeSet?.status).toBe("open");
    });

    it("meldet einen Konflikt einmal, mergt nicht und lässt ihn einmal von einem Agenten lösen", async () => {
      await setAutoMerge(true);
      const { jobId, changeSetId } = await jobWithChangeSet();
      const assignedBefore = messagesOf("assignJob").length;
      const conflict = [
        { alias: "assets", prState: "open" as const, mergeable: true, checks: "passing" as const },
        { alias: "hello", prState: "conflict" as const, mergeable: false, checks: "passing" as const },
      ];
      sendStatus(jobId, changeSetId, conflict);
      const notice = async (): Promise<string[]> => (await mainChatTexts()).filter((text) => text.startsWith("Change Set #1 wird nicht automatisch gemergt"));
      await expect.poll(notice, { timeout: 3000 }).toHaveLength(1);
      expect((await notice())[0]).toMatch(/^Change Set #1 wird nicht automatisch gemergt: «hello» hat einen Merge-Konflikt\. hello-orca lässt den Konflikt von @[a-z0-9-]+ lösen \(Job #2\) und mergt danach automatisch\.$/);
      expect(messagesOf("mergeChangeSet")).toHaveLength(0);
      const detail = await detailOf(jobId);
      expect(detail.changeSet?.status).toBe("conflict");
      expect(detail.changeSetStatus).toBe("conflict");

      // Der Konfliktjob läuft auf dem bestehenden Branch des Jobs.
      const assigned: AssignJobMessage = await nextOf("assignJob", assignedBefore);
      expect(assigned.existingBranch).toBe(true);
      expect(assigned.branch).toBe("orca/job-1");

      // Ein weiterer Stand mit demselben Konflikt startet keinen zweiten Konfliktjob.
      sendStatus(jobId, changeSetId, conflict);
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(await notice()).toHaveLength(1);
      expect((await mainChatTexts()).filter((text) => text.includes("Konfliktlösung für #1"))).toHaveLength(1);
    });

    it("startet bei Auto-Merge aus keinen Konfliktjob", async () => {
      const { jobId, changeSetId } = await jobWithChangeSet();
      sendStatus(jobId, changeSetId, [{ alias: "hello", prState: "conflict", mergeable: false, checks: "passing" }]);
      await expect.poll(async () => (await detailOf(jobId)).changeSet?.status, { timeout: 3000 }).toBe("conflict");
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect((await mainChatTexts()).filter((text) => text.includes("Konfliktlösung"))).toHaveLength(0);
    });

    it("wartet, solange Checks laufen, fragt von selbst neu ab und mergt, sobald sie grün sind", async () => {
      await setAutoMerge(true);
      const { jobId, changeSetId } = await jobWithChangeSet();
      sendStatus(jobId, changeSetId, both("pending"));
      // Der Wächter fragt ohne Zutun erneut ab.
      const again = await nextOf("refreshChangeSet", 1);
      expect(again.jobId).toBe(jobId);
      expect(messagesOf("mergeChangeSet")).toHaveLength(0);
      expect((await mainChatTexts()).some((text) => text.includes("nicht automatisch"))).toBe(false);

      sendStatus(jobId, again.changeSetId, both("passing"));
      await socket.waitFor("mergeChangeSet", 3000);
    });

    it("gibt nach zwei Stunden auf, meldet es einmal und fragt nicht mehr ab", async () => {
      await setAutoMerge(true);
      const { jobId, changeSetId } = await jobWithChangeSet();
      sendStatus(jobId, changeSetId, both("pending"));
      await nextOf("refreshChangeSet", 1);
      await server.sql`UPDATE change_sets SET created_at = now() - interval '3 hours' WHERE id = ${changeSetId}`;
      const notice = "Change Set #1 von code-reviewer wird nicht automatisch gemergt: es wartet seit 2 Stunden auf Checks, bitte selbst prüfen. Ich schaue es mir an und merge selbst oder frage hier nach.";
      await expect.poll(mainChatTexts, { timeout: 3000 }).toContain(notice);
      await new Promise((resolve) => setTimeout(resolve, 600));
      const count = messagesOf("refreshChangeSet").length;
      await new Promise((resolve) => setTimeout(resolve, 600));
      expect(messagesOf("refreshChangeSet")).toHaveLength(count);
      expect((await mainChatTexts()).filter((text) => text === notice)).toHaveLength(1);
    });

    it("lässt die manuelle Freigabe unverändert zu, auch mit Auto-Merge an", async () => {
      await setAutoMerge(true);
      const { jobId, changeSetId } = await jobWithChangeSet();
      sendStatus(jobId, changeSetId, both("pending"));
      await expect.poll(async () => (await detailOf(jobId)).repositories.every((row) => row.mergeable === true), { timeout: 3000 }).toBe(true);
      const res = await approve(jobId);
      expect(res.status).toBe(200);
      expect(ChangeSet.parse(res.body)).toMatchObject({ status: "merging", approvedByName: "Ada Admin" });
      await socket.waitFor("mergeChangeSet", 3000);
    });

    describe("Teilaufgabe eines Plans", () => {
      /** Plan mit zwei Teilaufgaben; die erste gehört zum Job, die zweite hat noch keinen Job (der Plan läuft weiter). */
      async function planFor(jobId: string, status: "executing" | "failed"): Promise<string> {
        const [plan] = z.array(z.object({ id: z.uuid() })).parse(
          await server.sql`INSERT INTO plans (project_id, coordinator_job_id, status, summary) VALUES (${projectId}, ${jobId}, ${status}, 'Test') RETURNING id`,
        );
        const planId = plan?.id;
        await server.sql`INSERT INTO plan_tasks (plan_id, key, target, instruction, position, job_id) VALUES (${String(planId)}, 'a', 'code-reviewer', 'x', 0, ${jobId})`;
        await server.sql`INSERT INTO plan_tasks (plan_id, key, target, instruction, depends_on, position) VALUES (${String(planId)}, 'b', 'code-reviewer', 'y', '["a"]'::jsonb, 1)`;
        return String(planId);
      }

      it("wartet, bis der Plan abgeschlossen ist, und mergt danach", async () => {
        await setAutoMerge(true);
        const { jobId, threadId } = await assignedJob();
        const planId = await planFor(jobId, "executing");
        reportResult(jobId);
        const first = await socket.waitFor("refreshChangeSet", 3000);
        sendStatus(jobId, first.changeSetId, both("passing"));
        await new Promise((resolve) => setTimeout(resolve, 500));
        expect(messagesOf("mergeChangeSet")).toHaveLength(0);
        expect((await mainChatTexts()).some((text) => text.includes("nicht automatisch"))).toBe(false);

        // Der Plan wird fertig: die Abfrage des Change Sets löst danach den Merge aus.
        await server.sql`UPDATE plans SET status = 'done' WHERE id = ${planId}`;
        const before = messagesOf("refreshChangeSet").length;
        await server.request("POST", `${projectPath()}/jobs/${jobId}/change-set/refresh`, { cookie: owner, body: {} });
        const refresh = await nextOf("refreshChangeSet", before);
        sendStatus(jobId, refresh.changeSetId, both("passing"));
        await socket.waitFor("mergeChangeSet", 3000);
        expect(await threadTexts(threadId)).toContain("Change Set #1 wird automatisch gemergt (Projekteinstellung). Merge-Methode: squash.");
      });

      it("stösst bei Abschluss des Plans eine PR-Abfrage an, und der Merge folgt", async () => {
        await setAutoMerge(true);
        const { jobId } = await assignedJob();
        // Ein einziger Teilauftrag: mit dem Ergebnis des Jobs ist der Plan abgeschlossen.
        const [plan] = z.array(z.object({ id: z.uuid() })).parse(
          await server.sql`INSERT INTO plans (project_id, coordinator_job_id, status, summary) VALUES (${projectId}, ${jobId}, 'executing', 'Test') RETURNING id`,
        );
        await server.sql`INSERT INTO plan_tasks (plan_id, key, target, instruction, position, job_id) VALUES (${String(plan?.id)}, 'a', 'code-reviewer', 'x', 0, ${jobId})`;
        reportResult(jobId);
        await expect.poll(async () => (await server.sql<{ status: string }[]>`SELECT status FROM plans WHERE id = ${String(plan?.id)}`)[0]?.status, { timeout: 3000 }).toBe("done");
        await expect.poll(() => messagesOf("refreshChangeSet").length, { timeout: 3000 }).toBeGreaterThan(0);
        const refresh = messagesOf("refreshChangeSet").at(-1);
        sendStatus(jobId, refresh?.changeSetId ?? "", both("passing"));
        await socket.waitFor("mergeChangeSet", 3000);
      });

      it("mergt bei fehlgeschlagenem Plan nicht und meldet es einmal im Hauptchat", async () => {
        await setAutoMerge(true);
        const { jobId } = await assignedJob();
        await planFor(jobId, "failed");
        reportResult(jobId);
        const first = await socket.waitFor("refreshChangeSet", 3000);
        sendStatus(jobId, first.changeSetId, both("passing"));
        const notice = "Change Set #1 von code-reviewer wird nicht automatisch gemergt: der Plan ist nicht vollständig abgeschlossen. Ich schaue es mir an und merge selbst oder frage hier nach.";
        await expect.poll(mainChatTexts, { timeout: 3000 }).toContain(notice);
        await new Promise((resolve) => setTimeout(resolve, 400));
        expect(messagesOf("mergeChangeSet")).toHaveLength(0);
        expect((await mainChatTexts()).filter((text) => text === notice)).toHaveLength(1);
      });
    });
  });

  describe("Freigabe über den Koordinator (merge_change_set)", () => {
    async function setAutoMergeTo(enabled: boolean): Promise<void> {
      const res = await server.request("PUT", `${projectPath()}/merge-settings`, { cookie: owner, body: { mergeOrder: [], mergeMethod: "squash", membersMayMerge: false, autoMerge: enabled } });
      expect(res.status).toBe(200);
    }

    /** Der Freigabe-Lauf des Koordinators für den Job; wartet, bis er dem Runner zugewiesen ist, und meldet ihn als laufend. */
    async function runningReview(jobId: string): Promise<{ id: string; number: number }> {
      let review: { id: string; number: number } | undefined;
      await expect
        .poll(async () => {
          review = z.array(z.object({ id: z.uuid(), number: z.number() })).parse(await server.sql`SELECT id, number FROM jobs WHERE reviews_job_id = ${jobId}`)[0];
          return review !== undefined && messagesOf("assignJob").some((message) => message.jobId === review?.id);
        }, { timeout: 3000 })
        .toBe(true);
      if (review === undefined) {
        throw new Error("Kein Freigabe-Lauf.");
      }
      socket.send({ type: "jobStatus", jobId: review.id, status: "running" });
      const reviewId = review.id;
      await expect.poll(async () => (await detailOf(reviewId)).status, { timeout: 2000 }).toBe("running");
      return review;
    }

    async function callTool(jobId: string, call: AgentToolCall): Promise<AgentOutcome> {
      const requestId = randomUUID();
      const request: AgentRequestMessage = { type: "agentRequest", jobId, requestId, call };
      socket.send(request);
      const isResponse = (message: unknown): message is AgentResponseMessage =>
        typeof message === "object" && message !== null && "type" in message && message.type === "agentResponse" && "requestId" in message && message.requestId === requestId;
      await expect.poll(() => socket.messages.some(isResponse), { timeout: 3000 }).toBe(true);
      const found = socket.messages.find(isResponse);
      if (found === undefined) {
        throw new Error("unerreichbar");
      }
      return found.outcome;
    }

    it("Auto-Merge an, Plan fehlgeschlagen: der Koordinator prüft, mergt selbst und der Thread nennt ihn", async () => {
      await setAutoMergeTo(true);
      const { jobId, threadId } = await assignedJob();
      const [plan] = z.array(z.object({ id: z.uuid() })).parse(
        await server.sql`INSERT INTO plans (project_id, coordinator_job_id, status, summary) VALUES (${projectId}, ${jobId}, 'failed', 'Test') RETURNING id`,
      );
      await server.sql`INSERT INTO plan_tasks (plan_id, key, target, instruction, position, job_id) VALUES (${String(plan?.id)}, 'sprites', 'code-reviewer', 'x', 0, ${jobId})`;
      reportResult(jobId);
      const first = await socket.waitFor("refreshChangeSet", 3000);
      socket.send({ type: "prStatus", jobId, changeSetId: first.changeSetId, repositories: ["assets", "hello"].map((alias) => ({ alias, prState: "open" as const, mergeable: true, checks: "passing" as const })) });

      const review = await runningReview(jobId);
      const assign = messagesOf("assignJob").find((message) => message.jobId === review.id);
      expect(assign?.prompt.team).toContain("mcp__orca__merge_change_set");
      expect(assign?.prompt.instruction).toContain("Du darfst #1 selbst mit mcp__orca__merge_change_set mergen");
      expect(assign?.prompt.instruction).toContain("- sprites: Job #1, succeeded");
      expect((await detailOf(review.id)).reviewsJobId).toBe(jobId);

      const outcome = await callTool(review.id, { tool: "merge_change_set", input: { job: 1, reason: "Der Schritt sprites ist für sich fertig." } });
      expect(outcome).toEqual({ ok: true, result: { tool: "merge_change_set", jobNumber: 1 } });
      await socket.waitFor("mergeChangeSet", 3000);
      expect((await detailOf(jobId)).changeSet?.status).toBe("merging");
      const thread = (await listMessages(server, owner, workspaceId, projectId, `?threadId=${threadId}`)).messages.map((message) => message.body);
      expect(thread).toContain(
        `Change Set #1 vom Koordinator freigegeben (#${String(review.number)}): Der Schritt sprites ist für sich fertig. Merge-Methode: squash.`,
      );
      // Ein zweiter Aufruf findet kein offenes Change Set mehr.
      const again = await callTool(review.id, { tool: "merge_change_set", input: { job: 1, reason: "Nochmal." } });
      expect(again.ok).toBe(false);
    });

    it("Auto-Merge aus: der Freigabe-Lauf darf nicht mergen, die Freigabe bleibt beim Menschen", async () => {
      const { jobId } = await readyChangeSet();
      const review = await runningReview(jobId);
      const outcome = await callTool(review.id, { tool: "merge_change_set", input: { job: 1, reason: "Sieht gut aus." } });
      expect(outcome.ok).toBe(false);
      expect(outcome.ok ? "" : outcome.error).toContain("«Automatisch mergen» ist in diesem Projekt aus");
      expect(messagesOf("mergeChangeSet")).toHaveLength(0);
      // Der Mensch gibt frei (Knopf unter der Antwort des Koordinators): Merge wie bisher.
      const res = await approve(jobId);
      expect(res.status).toBe(200);
      await socket.waitFor("mergeChangeSet", 3000);
    });

    it("lehnt rote Checks ab, auch wenn Auto-Merge an ist", async () => {
      await setAutoMergeTo(true);
      const { jobId } = await assignedJob();
      reportResult(jobId);
      const first = await socket.waitFor("refreshChangeSet", 3000);
      socket.send({ type: "prStatus", jobId, changeSetId: first.changeSetId, repositories: ["assets", "hello"].map((alias) => ({ alias, prState: "open" as const, mergeable: true, checks: "failing" as const })) });
      const review = await runningReview(jobId);
      const outcome = await callTool(review.id, { tool: "merge_change_set", input: { job: 1, reason: "Egal." } });
      expect(outcome.ok ? "" : outcome.error).toContain("Checks in «assets» sind rot");
      expect(messagesOf("mergeChangeSet")).toHaveLength(0);
    });
  });

  describe("Merge-Einstellungen (FR-MERGE-04)", () => {
    it("liest die Einstellungen für alle Mitglieder, ändert sie nur für Owner und Admins und prüft Aliasse", async () => {
      const member = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
      const read = await server.request("GET", `${projectPath()}/merge-settings`, { cookie: member.cookie });
      expect(MergeSettings.parse(read.body)).toEqual({ mergeOrder: [], mergeMethod: "squash", membersMayMerge: false, autoMerge: false });
      const denied = await server.request("PUT", `${projectPath()}/merge-settings`, { cookie: member.cookie, body: { mergeOrder: [], mergeMethod: "squash", membersMayMerge: true, autoMerge: false } });
      expect(denied.status).toBe(403);
      const unknown = await server.request("PUT", `${projectPath()}/merge-settings`, { cookie: owner, body: { mergeOrder: ["gibt-es-nicht"], mergeMethod: "squash", membersMayMerge: false, autoMerge: false } });
      expect(unknown.status).toBe(400);
    });
  });
});
