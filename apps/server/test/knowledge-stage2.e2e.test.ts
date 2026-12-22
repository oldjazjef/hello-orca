import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AgentOutcome,
  type AgentResponseMessage,
  type AgentToolCall,
  type ChatMessage,
  ChatMessageListResponse,
  KnowledgeBriefingJobResponse,
  KnowledgeCoverage,
  KnowledgeEntryDetail,
  KnowledgeGraphResponse,
  KnowledgeHint,
  KnowledgeSettings,
  KnowledgeStarterResponse,
  KnowledgeStarterSuggestionsResponse,
  KnowledgeTrace,
} from "@orca/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { connectHost, enrollHost, type TestHostSocket } from "./host-client.js";
import { databaseUrl, setupAdmin, startServer, type TestServer } from "./helpers.js";
import { agentBody, createProject, createTemplate, instantiate, postMessage, startRunningRunner, teamBody } from "./work-helpers.js";

process.env["ORCA_LOGIN_RATE_LIMIT"] = "1000";
const dataDir = mkdtempSync(join(tmpdir(), "orca-knowledge-stage2-"));
process.env["ORCA_DATA_DIR"] = dataDir;

const REQUEST = "Please add pagination to the invoice list";

describe.skipIf(databaseUrl === undefined)("Knowledge stage 2: graph, proactivity, traceability, starter and briefing (with Postgres)", () => {
  let server: TestServer;
  let owner: string;
  let workspaceId: string;
  let projectId: string;
  let shopId: string;
  let socket: TestHostSocket;
  const sockets: TestHostSocket[] = [];

  beforeAll(async () => {
    server = await startServer();
  });

  afterAll(async () => {
    await server.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    for (const open of sockets.splice(0)) {
      open.close();
    }
    await server.truncate();
    ({ cookie: owner, workspaceId } = await setupAdmin(server));
    projectId = await createProject(server, owner, workspaceId, "Game");
    shopId = await createProject(server, owner, workspaceId, "Shop");
    const template = await createTemplate(server, owner, workspaceId, teamBody({ agents: [agentBody("artist")] }));
    await instantiate(server, owner, workspaceId, projectId, template.id);
    const host = await enrollHost(server, owner, workspaceId, "Laptop");
    socket = await connectHost(server, host);
    sockets.push(socket);
    await startRunningRunner(server, owner, workspaceId, projectId, host.hostId, socket);
  });

  const kb = (project = projectId) => `/api/workspaces/${workspaceId}/projects/${project}/knowledge`;
  const base = (project = projectId) => `/api/workspaces/${workspaceId}/projects/${project}`;

  async function seed(body: Record<string, unknown>, project = projectId): Promise<KnowledgeEntryDetail> {
    const res = await server.request("POST", kb(project), { cookie: owner, body });
    expect(res.status).toBe(201);
    return KnowledgeEntryDetail.parse(res.body);
  }

  async function edge(from: string, to: string, kind: string, project = projectId): Promise<void> {
    const res = await server.request("POST", `${kb(project)}/${from}/edges`, { cookie: owner, body: { toId: to, kind } });
    expect(res.status).toBe(201);
  }

  async function graph(query = "", project = projectId): Promise<KnowledgeGraphResponse> {
    const res = await server.request("GET", `${kb(project)}/graph${query}`, { cookie: owner });
    expect(res.status).toBe(200);
    return KnowledgeGraphResponse.parse(res.body);
  }

  async function setProactivity(proactivity: string, extra: Record<string, unknown> = {}): Promise<void> {
    const res = await server.request("PUT", `${kb()}/settings`, { cookie: owner, body: { proactivity, ...extra } });
    expect(res.status).toBe(200);
  }

  /** The cards of a request: those right under it in the chat (request stage) and those in its thread (plan and job stages). */
  async function cardMessagesOf(requestId: string): Promise<ChatMessage[]> {
    const main = ChatMessageListResponse.parse((await server.request("GET", `${base()}/messages`, { cookie: owner })).body).messages;
    const at = main.findIndex((message) => message.id === requestId);
    const under: ChatMessage[] = [];
    for (const message of main.slice(at + 1)) {
      if (message.kind === "human") {
        break;
      }
      if (message.knowledgeHint !== null) {
        under.push(message);
      }
    }
    const thread = ChatMessageListResponse.parse((await server.request("GET", `${base()}/messages?threadId=${requestId}`, { cookie: owner })).body).messages;
    return [...under, ...thread.filter((message) => message.knowledgeHint !== null)];
  }

  async function cardsIn(requestId: string): Promise<KnowledgeHint[]> {
    return (await cardMessagesOf(requestId)).flatMap((message) => (message.knowledgeHint === null ? [] : [message.knowledgeHint]));
  }

  async function shopRule(): Promise<KnowledgeEntryDetail> {
    await server.request("PUT", `${kb(shopId)}/settings`, { cookie: owner, body: { shareWith: "all" } });
    return seed({ kind: "rule", title: "Lists use cursor pagination", body: "Never offset pagination for large invoice tables. Offsets get slower with every page." }, shopId);
  }

  describe("graph", () => {
    it("returns nodes, edges and metrics: clusters, density, gaps, contradictions, staleness and bridges", async () => {
      const requirement = await seed({ kind: "requirement", title: "Invoices can be exported", body: "As an accountant I export invoices as CSV." });
      const implemented = await seed({ kind: "requirement", title: "Invoices have a number", body: "Gapless numbering." });
      const decision = await seed({ kind: "decision", title: "Export runs in a job", body: "Because exports of a year take minutes, they run as a background job." });
      const shortDecision = await seed({ kind: "decision", title: "Use CSV", body: "ok" });
      const rule = await seed({ kind: "rule", title: "Exports are UTF-8", body: "Always UTF-8 with BOM.", tags: ["export"] });
      const concept = await seed({ kind: "concept", title: "Ledger", body: "The book of accounts." });
      const contradicting = await seed({ kind: "fact", title: "Exports are Latin-1", body: "Legacy." });
      await edge(decision.id, implemented.id, "implements");
      await edge(requirement.id, decision.id, "justifies");
      await edge(rule.id, contradicting.id, "contradicts");
      await edge(rule.id, shortDecision.id, "concerns");
      await server.sql`UPDATE knowledge_entries SET updated_at = now() - interval '120 days' WHERE id = ${contradicting.id}`;

      const result = await graph();
      expect(result.nodes).toHaveLength(7);
      expect(result.edges).toHaveLength(4);
      expect(result.total).toBe(7);
      expect(result.truncated).toBe(false);
      expect(result.range).not.toBeNull();
      expect(result.nodes.find((node) => node.id === rule.id)).toMatchObject({ kind: "rule", status: "approved", scope: "project", projectId, degree: 2, stale: false });
      expect(result.nodes.find((node) => node.id === contradicting.id)).toMatchObject({ stale: true });
      const metrics = result.metrics;
      expect(metrics).toMatchObject({ nodeCount: 7, edgeCount: 4 });
      expect(metrics.density).toBeCloseTo(4 / 21);
      expect(metrics.contradictions).toMatchObject([{ fromId: rule.id, toId: contradicting.id }]);
      expect(metrics.stale).toMatchObject([{ entryId: contradicting.id, days: 120 }]);
      expect(metrics.gaps).toEqual(
        expect.arrayContaining([
          { entryId: requirement.id, reason: "requirement_not_implemented" },
          { entryId: shortDecision.id, reason: "decision_without_reason" },
          { entryId: shortDecision.id, reason: "decision_not_justified" },
          { entryId: concept.id, reason: "concept_without_rule_or_fact" },
        ]),
      );
      expect(metrics.gaps).not.toContainEqual({ entryId: implemented.id, reason: "requirement_not_implemented" });
      expect(metrics.clusters.reduce((sum, cluster) => sum + cluster.size, 0)).toBe(7);
      expect(new Set(result.nodes.map((node) => node.clusterId)).size).toBe(metrics.clusters.length);
    });

    it("filters by kind, status, scope and the creation window; rejected entries only when asked for", async () => {
      const keep = await seed({ kind: "rule", title: "Keep" });
      const old = await seed({ kind: "fact", title: "Old fact" });
      const rejected = await seed({ kind: "fact", title: "Rejected fact" });
      await server.request("POST", `${kb()}/${rejected.id}/reject`, { cookie: owner, body: { reason: "wrong" } });
      await server.sql`UPDATE knowledge_entries SET created_at = '2026-01-01T00:00:00Z' WHERE id = ${old.id}`;
      expect((await graph()).nodes.map((node) => node.id).sort()).toEqual([keep.id, old.id].sort());
      expect((await graph("?kind=rule")).nodes.map((node) => node.id)).toEqual([keep.id]);
      expect((await graph("?status=rejected")).nodes.map((node) => node.id)).toEqual([rejected.id]);
      expect((await graph("?until=2026-02-01T00:00:00Z")).nodes.map((node) => node.id)).toEqual([old.id]);
      expect((await graph("?since=2026-02-01T00:00:00Z")).nodes.map((node) => node.id)).toEqual([keep.id]);
      // The range for the time slider ignores the window.
      expect((await graph("?until=2026-02-01T00:00:00Z")).range?.from).toBe("2026-01-01T00:00:00.000Z");
      expect((await graph("?scope=shared")).nodes).toEqual([]);
      expect((await server.request("GET", `${kb()}/graph?kind=nonsense`, { cookie: owner })).status).toBe(400);
    });

    it("shows bridges between projects, honours sharing and has workspace and instance variants", async () => {
      const rule = await shopRule();
      const concept = await seed({ kind: "concept", title: "Invoice", body: "A bill." });
      const own = await seed({ kind: "fact", title: "Games bill too", body: "Yes." });
      const shopFact = await seed({ kind: "fact", title: "Shop invoices", body: "Yes." }, shopId);
      // A shared project's entry may be related from this project; the concept now touches two projects.
      await edge(own.id, concept.id, "concerns");
      await edge(concept.id, shopFact.id, "concerns");
      await edge(own.id, rule.id, "similar_to");
      const result = await graph();
      expect(result.nodes.find((node) => node.id === rule.id)).toMatchObject({ scope: "project", projectId: shopId });
      expect(result.projects.map((project) => project.name).sort()).toEqual(["Game", "Shop"]);
      expect(result.metrics.bridges).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ entryId: concept.id, reason: "concept_in_projects" }),
          expect.objectContaining({ entryId: own.id, reason: "similar_across_projects" }),
        ]),
      );
      // Not shared: the shop's entries disappear.
      await server.request("PUT", `${kb(shopId)}/settings`, { cookie: owner, body: { shareWith: "none" } });
      expect((await graph()).nodes.some((node) => node.projectId === shopId)).toBe(false);
      // Workspace and instance bases.
      await server.request("POST", `/api/workspaces/${workspaceId}/knowledge`, { cookie: owner, body: { kind: "rule", title: "Workspace rule" } });
      await server.request("POST", "/api/knowledge", { cookie: owner, body: { kind: "rule", title: "Instance rule" } });
      const workspaceGraph = KnowledgeGraphResponse.parse((await server.request("GET", `/api/workspaces/${workspaceId}/knowledge/graph`, { cookie: owner })).body);
      expect(workspaceGraph.nodes.map((node) => node.title)).toEqual(["Workspace rule"]);
      const instanceGraph = KnowledgeGraphResponse.parse((await server.request("GET", "/api/knowledge/graph", { cookie: owner })).body);
      expect(instanceGraph.nodes.map((node) => node.title)).toEqual(["Instance rule"]);
      // The graph is visible to members of the workspace only.
      expect((await server.request("GET", `${kb()}/graph`)).status).toBe(401);
    });
  });

  describe("proactivity", () => {
    it("ask: asks whether to apply a rule of a shared project, applies it as a decision on yes and does not ask again", async () => {
      const rule = await shopRule();
      await setProactivity("ask");
      const message = await postMessage(server, owner, workspaceId, projectId, REQUEST);
      const [card] = await cardsIn(message.id);
      expect(card).toMatchObject({ mode: "ask", stage: "request", status: "pending", entries: [{ entryId: rule.id, kind: "rule", title: "Lists use cursor pagination", origin: "Shop", projectId: shopId }] });
      // The plain text is there for clients that do not draw the card.
      expect((await cardMessagesOf(message.id)).find((entry) => entry.knowledgeHint !== null)?.body).toContain("Apply it in this project too?");

      const answered = KnowledgeHint.parse((await server.request("POST", `${kb()}/hints/${card?.id ?? ""}/answer`, { cookie: owner, body: { choice: "yes" } })).body);
      expect(answered.status).toBe("applied");
      expect(answered.appliedEntryIds).toHaveLength(1);
      expect(answered.answeredBy).not.toBeNull();
      const decision = KnowledgeEntryDetail.parse((await server.request("GET", `${kb()}/${answered.appliedEntryIds[0] ?? ""}`, { cookie: owner })).body);
      expect(decision).toMatchObject({ kind: "decision", status: "approved", scope: "project", projectId });
      expect(decision.title).toContain("Applies rule");
      expect(decision.edgesOut).toMatchObject([{ kind: "similar_to", entryId: rule.id }]);
      expect(decision.sources).toMatchObject([{ kind: "manual", ref: `entry:${rule.id}` }]);
      // Answered once.
      expect((await server.request("POST", `${kb()}/hints/${answered.id}/answer`, { cookie: owner, body: { choice: "no" } })).status).toBe(409);
      // Not asked again: the rule is already applied here.
      const again = await postMessage(server, owner, workspaceId, projectId, "Also add pagination to the invoice list view");
      expect(await cardsIn(again.id)).toEqual([]);
    });

    it("ask: 'No' changes nothing and 'Never' keeps the entry out of further suggestions", async () => {
      const rule = await shopRule();
      await setProactivity("ask");
      const first = await postMessage(server, owner, workspaceId, projectId, REQUEST);
      const [declined] = await cardsIn(first.id);
      expect(KnowledgeHint.parse((await server.request("POST", `${kb()}/hints/${declined?.id ?? ""}/answer`, { cookie: owner, body: { choice: "no" } })).body).status).toBe("declined");
      expect(await server.sql`SELECT 1 FROM knowledge_entries e JOIN knowledge_bases b ON b.id = e.base_id WHERE b.project_id = ${projectId}`).toHaveLength(0);

      const second = await postMessage(server, owner, workspaceId, projectId, REQUEST);
      const [pending] = await cardsIn(second.id);
      expect(pending?.status).toBe("pending");
      expect(KnowledgeHint.parse((await server.request("POST", `${kb()}/hints/${pending?.id ?? ""}/answer`, { cookie: owner, body: { choice: "never" } })).body).status).toBe("never");
      expect(KnowledgeSettings.parse((await server.request("GET", `${kb()}/settings`, { cookie: owner })).body).suppressedEntryIds).toEqual([rule.id]);
      const third = await postMessage(server, owner, workspaceId, projectId, REQUEST);
      expect(await cardsIn(third.id)).toEqual([]);
      // The suppression list can be edited.
      await setProactivity("ask", { suppressedEntryIds: [] });
      expect(await cardsIn((await postMessage(server, owner, workspaceId, projectId, REQUEST)).id)).toHaveLength(1);
    });

    it("hints: an information card with the entries (own and shared), at most maxHints", async () => {
      await shopRule();
      await seed({ kind: "rule", title: "Invoice lists show twenty rows", body: "Lists of invoices show twenty rows per page." });
      await seed({ kind: "decision", title: "Invoice list is a table", body: "Invoice list pagination uses a table component." });
      await setProactivity("hints", { maxHints: 2 });
      const message = await postMessage(server, owner, workspaceId, projectId, REQUEST);
      const [card] = await cardsIn(message.id);
      expect(card).toMatchObject({ mode: "hints", stage: "request", status: "info" });
      expect(card?.entries).toHaveLength(2);
      // No question, nothing to answer.
      expect((await server.request("POST", `${kb()}/hints/${card?.id ?? ""}/answer`, { cookie: owner, body: { choice: "yes" } })).status).toBe(409);
    });

    it("auto: hands the rules to the coordinator as binding, without a card", async () => {
      const rule = await shopRule();
      await setProactivity("auto");
      const message = await postMessage(server, owner, workspaceId, projectId, REQUEST);
      expect(await cardsIn(message.id)).toEqual([]);
      const [job] = await server.sql<{ instruction: string }[]>`SELECT instruction FROM jobs WHERE id = ${String(message.jobId)}`;
      expect(job?.instruction).toContain(`[${rule.id}]`);
      expect(job?.instruction).toContain("These approved entries apply to this task: follow them.");
    });

    it("posts no card in a project whose settings nobody changed", async () => {
      const rule = await shopRule();
      const message = await postMessage(server, owner, workspaceId, projectId, REQUEST);
      expect(await cardsIn(message.id)).toEqual([]);
      const [job] = await server.sql<{ instruction: string }[]>`SELECT instruction FROM jobs WHERE id = ${String(message.jobId)}`;
      expect(job?.instruction).toContain(`[${rule.id}]`);
      expect(job?.instruction).toContain("Do not list them in your answer unless the human asks");
    });

    it("silent and off: no card; silent still warns the coordinator, off adds nothing", async () => {
      const rule = await shopRule();
      await setProactivity("silent");
      const quiet = await postMessage(server, owner, workspaceId, projectId, REQUEST);
      expect(await cardsIn(quiet.id)).toEqual([]);
      const [silent] = await server.sql<{ instruction: string }[]>`SELECT instruction FROM jobs WHERE id = ${String(quiet.jobId)}`;
      expect(silent?.instruction).toContain(`[${rule.id}]`);
      expect(silent?.instruction).toContain("This request goes against approved rule");
      await setProactivity("off");
      const off = await postMessage(server, owner, workspaceId, projectId, REQUEST);
      expect(await cardsIn(off.id)).toEqual([]);
      const [none] = await server.sql<{ instruction: string }[]>`SELECT instruction FROM jobs WHERE id = ${String(off.jobId)}`;
      expect(none?.instruction).toBe(REQUEST);
    });

    it("does not hint at entries of projects that do not share, at rejected or proposed entries, nor at unrelated requests", async () => {
      await seed({ kind: "rule", title: "Lists use cursor pagination", body: "Never offset pagination for invoice tables." }, shopId);
      const proposed = await server.request("POST", kb(shopId), { cookie: owner, body: { kind: "rule", title: "Invoice list pagination is lazy", body: "Lazy pagination of the invoice list." } });
      const proposedId = KnowledgeEntryDetail.parse(proposed.body).id;
      await server.sql`UPDATE knowledge_entries SET status = 'proposed' WHERE id = ${proposedId}`;
      await server.request("PUT", `${kb(shopId)}/settings`, { cookie: owner, body: { shareWith: "all" } });
      await setProactivity("ask");
      // The shop shares now, but the matching rule is the proposed one only … and the approved one is not hinted for an unrelated request.
      expect(await cardsIn((await postMessage(server, owner, workspaceId, projectId, "Make the logo bigger please")).id)).toEqual([]);
      await server.request("PUT", `${kb(shopId)}/settings`, { cookie: owner, body: { shareWith: "none" } });
      expect(await cardsIn((await postMessage(server, owner, workspaceId, projectId, REQUEST)).id)).toEqual([]);
    });

    it("job start and plan: a card in the thread for entries not shown before (once per entry)", async () => {
      await setProactivity("hints");
      const message = await postMessage(server, owner, workspaceId, projectId, "@artist work on it");
      const assigned = await socket.waitFor("assignJob");
      expect(assigned.knowledge?.proactivity).toBe("hints");
      await seed({ kind: "rule", title: "Invoice exports use UTF-8", body: "CSV export of invoices is always UTF-8." });
      const jobId = String(message.jobId);
      // The instruction of the job names the topic only now, so the entry is created before the start.
      await server.sql`UPDATE jobs SET instruction = 'Write the CSV export of the invoices' WHERE id = ${jobId}`;
      socket.send({ type: "jobStatus", jobId, status: "running" });
      await expect.poll(async () => (await cardsIn(message.id)).length, { timeout: 3000 }).toBe(1);
      expect((await cardsIn(message.id))[0]).toMatchObject({ stage: "job", mode: "hints" });
    });

    it("plan: the coordinator's plan gets a card for entries the request did not show", async () => {
      await setProactivity("hints");
      await seed({ kind: "rule", title: "Invoice exports use UTF-8", body: "CSV export of invoices is always UTF-8." });
      const message = await postMessage(server, owner, workspaceId, projectId, "@koordinator Please look at the exports");
      const assigned = await socket.waitFor("assignJob");
      const jobId = String(message.jobId);
      expect(assigned.coordinator).toBe(true);
      socket.send({ type: "jobStatus", jobId, status: "running" });
      await expect.poll(async () => (await server.sql<{ status: string }[]>`SELECT status FROM jobs WHERE id = ${jobId}`)[0]?.status, { timeout: 2000 }).toBe("running");
      const requestId = randomUUID();
      socket.send({
        type: "agentRequest",
        jobId,
        requestId,
        call: { tool: "propose_plan", input: { summary: "Export invoices as CSV", tasks: [{ key: "csv", target: "artist", title: "Write the CSV export", instruction: "Implement the invoice CSV export", repositories: ["hello"], dependsOn: [] }] } },
      });
      await expect.poll(() => socket.messages.some((entry): entry is AgentResponseMessage => entry.type === "agentResponse" && entry.requestId === requestId), { timeout: 3000 }).toBe(true);
      await expect.poll(async () => (await cardsIn(message.id)).length, { timeout: 3000 }).toBe(1);
      expect((await cardsIn(message.id))[0]).toMatchObject({ mode: "hints", stage: "plan" });
    });
  });

  describe("traceability and coverage", () => {
    async function startJob(): Promise<string> {
      const message = await postMessage(server, owner, workspaceId, projectId, "@artist work on it");
      await socket.waitFor("assignJob");
      const jobId = String(message.jobId);
      socket.send({ type: "jobStatus", jobId, status: "running" });
      await expect.poll(async () => (await server.sql<{ status: string }[]>`SELECT status FROM jobs WHERE id = ${jobId}`)[0]?.status, { timeout: 2000 }).toBe("running");
      return jobId;
    }

    async function run(jobId: string, call: AgentToolCall): Promise<AgentOutcome> {
      const requestId = randomUUID();
      socket.send({ type: "agentRequest", jobId, requestId, call });
      const find = () => socket.messages.filter((entry): entry is AgentResponseMessage => entry.type === "agentResponse").find((entry) => entry.requestId === requestId);
      await expect.poll(() => find() !== undefined, { timeout: 3000 }).toBe(true);
      const found = find();
      if (found === undefined) {
        throw new Error("unreachable");
      }
      return found.outcome;
    }

    it("knowledge_link attaches job, pull request and test sources; the trace and the coverage follow", async () => {
      const jobId = await startJob();
      const requirement = await seed({ kind: "requirement", title: "Invoices can be exported", body: "CSV export." });
      const second = await seed({ kind: "requirement", title: "Invoices can be printed", body: "PDF." });
      const open = await seed({ kind: "requirement", title: "Invoices can be sent", body: "Mail." });
      const decision = await seed({ kind: "decision", title: "Export in a job", body: "Because it takes minutes it runs as a job." });
      await edge(decision.id, requirement.id, "implements");
      await edge(requirement.id, decision.id, "justifies");

      expect(await run(jobId, { tool: "knowledge_link", input: { entryId: requirement.id, kind: "job" } })).toMatchObject({ ok: true, result: { tool: "knowledge_link", kind: "job", ref: "job #1", created: true } });
      expect(await run(jobId, { tool: "knowledge_link", input: { entryId: requirement.id, kind: "job" } })).toMatchObject({ ok: true, result: { created: false } });
      expect(await run(jobId, { tool: "knowledge_link", input: { entryId: requirement.id, kind: "pull_request", ref: "42", url: "https://github.com/octocat/Hello-World/pull/42" } })).toMatchObject({ ok: true, result: { created: true } });
      expect(await run(jobId, { tool: "knowledge_link", input: { entryId: second.id, kind: "pull_request", ref: "43" } })).toMatchObject({ ok: true });
      expect(await run(jobId, { tool: "knowledge_link", input: { entryId: decision.id, kind: "test", ref: "apps/server/test/export.test.ts:12" } })).toMatchObject({ ok: true });
      expect(await run(jobId, { tool: "knowledge_link", input: { entryId: requirement.id, kind: "test" } })).toMatchObject({ ok: false });
      expect(await run(jobId, { tool: "knowledge_link", input: { entryId: randomUUID(), kind: "job" } })).toMatchObject({ ok: false });
      // Entries of other projects cannot be linked.
      const foreign = await seed({ kind: "requirement", title: "Foreign" }, shopId);
      expect(await run(jobId, { tool: "knowledge_link", input: { entryId: foreign.id, kind: "job" } })).toMatchObject({ ok: false });

      const detail = KnowledgeEntryDetail.parse((await server.request("GET", `${kb()}/${requirement.id}`, { cookie: owner })).body);
      expect(detail.sources.map((source) => `${source.kind}:${source.ref}`)).toEqual(expect.arrayContaining(["job:job #1", "pull_request:42"]));
      expect(detail.history.at(-1)?.note).toContain("Source added");

      const trace = KnowledgeTrace.parse((await server.request("GET", `${kb()}/${requirement.id}/trace`, { cookie: owner })).body);
      const items = (stage: string) => trace.stages.find((entry) => entry.stage === stage)?.items.map((item) => item.label) ?? [];
      expect(items("requirement")).toEqual(["Invoices can be exported"]);
      expect(items("decision")).toEqual(["Export in a job"]);
      expect(items("job")).toEqual(["job #1"]);
      expect(items("pull_request")).toEqual(["42"]);
      expect(items("test")).toEqual(["apps/server/test/export.test.ts:12"]);
      expect(trace.stages.find((entry) => entry.stage === "pull_request")?.items[0]?.url).toContain("/pull/42");
      // From the decision the same chain is reachable.
      const fromDecision = KnowledgeTrace.parse((await server.request("GET", `${kb()}/${decision.id}/trace`, { cookie: owner })).body);
      expect(fromDecision.stages.find((entry) => entry.stage === "requirement")?.items.map((item) => item.entryId)).toEqual([requirement.id]);

      const coverage = KnowledgeCoverage.parse((await server.request("GET", `${kb()}/coverage`, { cookie: owner })).body);
      const state = (id: string) => coverage.items.find((item) => item.entryId === id)?.state;
      expect(state(requirement.id)).toBe("tested");
      expect(state(second.id)).toBe("implemented");
      expect(state(open.id)).toBe("open");
      expect(coverage.counts).toEqual({ open: 1, implemented: 1, tested: 1 });
    });

    it("knowledge_propose with relatesTo names the job, and the plan if the job belongs to one", async () => {
      const jobId = await startJob();
      const requirement = await seed({ kind: "requirement", title: "Invoices can be exported" });
      const outcome = await run(jobId, { tool: "knowledge_propose", input: { kind: "decision", title: "Export in a job", body: "It takes minutes.", sourceKind: "repo_file", sourceRef: "docs/export.md:3", relatesTo: [{ id: requirement.id, kind: "implements" }] } });
      expect(outcome).toMatchObject({ ok: true, result: { created: true } });
      const id = outcome.ok && outcome.result.tool === "knowledge_propose" ? outcome.result.id : "";
      const detail = KnowledgeEntryDetail.parse((await server.request("GET", `${kb()}/${id}`, { cookie: owner })).body);
      expect(detail.sources.map((source) => source.kind).sort()).toEqual(["job", "repo_file"]);
    });
  });

  describe("starter and briefing", () => {
    it("suggests rules and decisions of the workspace and sharing projects, ranked by fit, and copies them idempotently", async () => {
      const rule = await shopRule();
      const unrelated = await seed({ kind: "decision", title: "Use blue buttons", body: "Brand colour." }, shopId);
      await server.request("POST", `/api/workspaces/${workspaceId}/knowledge`, { cookie: owner, body: { kind: "rule", title: "Game levels load lazily", body: "Because memory.", tags: ["game"] } });
      const privateRule = await seed({ kind: "rule", title: "Secret rule", confidentiality: "project_only" }, shopId);
      await seed({ kind: "fact", title: "A fact is not a rule", body: "x" }, shopId);
      await server.sql`UPDATE projects SET description = 'Invoice list pagination for games' WHERE id = ${projectId}`;

      const suggestions = KnowledgeStarterSuggestionsResponse.parse((await server.request("GET", `${kb()}/starter-suggestions`, { cookie: owner })).body).suggestions;
      expect(suggestions.map((suggestion) => suggestion.kind).every((kind) => kind === "rule" || kind === "decision")).toBe(true);
      expect(suggestions.map((suggestion) => suggestion.entryId)).not.toContain(privateRule.id);
      expect(suggestions[0]).toMatchObject({ entryId: rule.id, origin: "Shop" });
      expect(suggestions.find((suggestion) => suggestion.title === "Game levels load lazily")?.origin).toBe("Workspace");

      const chosen = [rule.id, unrelated.id, privateRule.id];
      const copied = KnowledgeStarterResponse.parse((await server.request("POST", `${kb()}/starter`, { cookie: owner, body: { entryIds: chosen } })).body);
      expect(copied).toEqual({ created: 2, skipped: 1 });
      const own = (await server.sql<{ id: string; title: string; status: string }[]>`SELECT e.id, e.title, e.status FROM knowledge_entries e JOIN knowledge_bases b ON b.id = e.base_id WHERE b.project_id = ${projectId} ORDER BY e.title`);
      expect(own.map((entry) => entry.title)).toEqual(["Lists use cursor pagination", "Use blue buttons"]);
      expect(own.every((entry) => entry.status === "approved")).toBe(true);
      const detail = KnowledgeEntryDetail.parse((await server.request("GET", `${kb()}/${own[0]?.id ?? ""}`, { cookie: owner })).body);
      expect(detail.edgesOut).toMatchObject([{ kind: "similar_to", entryId: rule.id }]);
      expect(detail.sources).toMatchObject([{ kind: "manual", ref: `entry:${rule.id}` }]);
      // Again: nothing new, and the copied entries are no longer suggested.
      expect(KnowledgeStarterResponse.parse((await server.request("POST", `${kb()}/starter`, { cookie: owner, body: { entryIds: chosen } })).body)).toEqual({ created: 0, skipped: 3 });
      expect(KnowledgeStarterSuggestionsResponse.parse((await server.request("GET", `${kb()}/starter-suggestions`, { cookie: owner })).body).suggestions.map((suggestion) => suggestion.entryId)).not.toContain(rule.id);
      expect((await server.request("POST", `${kb()}/starter`, { cookie: owner, body: { entryIds: [] } })).status).toBe(400);
    });

    it("starts a briefing job whose instruction explains the project from its knowledge and cites entry IDs", async () => {
      const res = await server.request("POST", `${kb()}/briefing`, { cookie: owner });
      expect(res.status).toBe(200);
      const started = KnowledgeBriefingJobResponse.parse(res.body);
      const [job] = await server.sql<{ instruction: string; thread_root_message_id: string }[]>`SELECT instruction, thread_root_message_id FROM jobs WHERE id = ${started.jobId}`;
      expect(job?.instruction).toContain("Explain this project in 5 minutes");
      expect(job?.instruction).toContain("Cite the entry IDs");
      const assigned = await socket.waitFor("assignJob");
      expect(assigned.jobId).toBe(started.jobId);
      const roots = ChatMessageListResponse.parse((await server.request("GET", `${base()}/messages`, { cookie: owner })).body).messages;
      expect(roots.some((message) => message.id === job?.thread_root_message_id && message.body.startsWith("Project briefing started by"))).toBe(true);
    });

    it("refuses the briefing without an agent", async () => {
      const empty = await createProject(server, owner, workspaceId, "Empty");
      expect((await server.request("POST", `${kb(empty)}/briefing`, { cookie: owner })).status).toBe(400);
    });
  });
});
