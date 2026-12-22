import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AgentOutcome, type AssignJobMessage, type AgentResponseMessage, type AgentToolCall, ChatMessageListResponse, KnowledgeEntryDetail, KnowledgeListResponse, KnowledgeScanResponse, KnowledgeSettings, UPLOAD_HEADER } from "@orca/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { connectHost, enrollHost, type TestHostSocket } from "./host-client.js";
import { databaseUrl, setupAdmin, startServer, type TestServer } from "./helpers.js";
import { agentBody, createProject, createTemplate, instantiate, postMessage, startRunningRunner, teamBody } from "./work-helpers.js";

process.env["ORCA_LOGIN_RATE_LIMIT"] = "1000";
const dataDir = mkdtempSync(join(tmpdir(), "orca-knowledge-agent-"));
process.env["ORCA_DATA_DIR"] = dataDir;

describe.skipIf(databaseUrl === undefined)("Knowledge: agent tools, briefing, feedback and scan (with Postgres)", () => {
  let server: TestServer;
  let owner: string;
  let workspaceId: string;
  let projectId: string;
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
    const template = await createTemplate(server, owner, workspaceId, teamBody({ agents: [agentBody("artist")] }));
    await instantiate(server, owner, workspaceId, projectId, template.id);
    const host = await enrollHost(server, owner, workspaceId, "Laptop");
    socket = await connectHost(server, host);
    sockets.push(socket);
    await startRunningRunner(server, owner, workspaceId, projectId, host.hostId, socket);
  });

  const kb = (project = projectId) => `/api/workspaces/${workspaceId}/projects/${project}/knowledge`;
  const base = () => `/api/workspaces/${workspaceId}/projects/${projectId}`;

  /** Starts a job through a chat message and reports it as running, like the host. */
  async function startJob(): Promise<{ jobId: string; assigned: AssignJobMessage }> {
    const message = await postMessage(server, owner, workspaceId, projectId, "@artist work on it");
    const assigned = await socket.waitFor("assignJob");
    const jobId = String(message.jobId);
    socket.send({ type: "jobStatus", jobId, status: "running" });
    await expect.poll(async () => (await server.sql<{ status: string }[]>`SELECT status FROM jobs WHERE id = ${jobId}`)[0]?.status, { timeout: 2000 }).toBe("running");
    return { jobId, assigned };
  }

  function call(jobId: string, toolCall: AgentToolCall, requestId: string = randomUUID()): string {
    socket.send({ type: "agentRequest", jobId, requestId, call: toolCall });
    return requestId;
  }

  async function outcomeOf(requestId: string): Promise<AgentOutcome> {
    const find = () => socket.messages.filter((message): message is AgentResponseMessage => message.type === "agentResponse").find((message) => message.requestId === requestId);
    await expect.poll(() => find() !== undefined, { timeout: 3000 }).toBe(true);
    const found = find();
    if (found === undefined) {
      throw new Error("unreachable");
    }
    return found.outcome;
  }

  async function run(jobId: string, toolCall: AgentToolCall): Promise<AgentOutcome> {
    return outcomeOf(call(jobId, toolCall));
  }

  async function seed(body: Record<string, unknown>, project = projectId): Promise<KnowledgeEntryDetail> {
    const res = await server.request("POST", kb(project), { cookie: owner, body });
    expect(res.status).toBe(201);
    return KnowledgeEntryDetail.parse(res.body);
  }

  async function entries(query = ""): Promise<KnowledgeListResponse["entries"]> {
    return KnowledgeListResponse.parse((await server.request("GET", `${kb()}${query}`, { cookie: owner })).body).entries;
  }

  describe("knowledge_propose", () => {
    it("approves at once for a trusted source and proposes for an untrusted one, as Agent (job #N)", async () => {
      const { jobId } = await startJob();
      const trusted = await run(jobId, { tool: "knowledge_propose", input: { kind: "rule", title: "Use pnpm", body: "Never npm.", tags: ["tooling"], sourceKind: "repo_file", sourceRef: "web/CLAUDE.md:3" } });
      expect(trusted).toMatchObject({ ok: true, result: { tool: "knowledge_propose", status: "approved", created: true, redacted: [] } });
      const guess = await run(jobId, { tool: "knowledge_propose", input: { kind: "fact", title: "The boss has three phases", body: "Seen in the code.", sourceKind: "job" } });
      expect(guess).toMatchObject({ ok: true, result: { tool: "knowledge_propose", status: "proposed", created: true } });

      const approved = (await entries("?q=pnpm"))[0];
      const detail = KnowledgeEntryDetail.parse((await server.request("GET", `${kb()}/${approved?.id ?? ""}`, { cookie: owner })).body);
      expect(detail).toMatchObject({ status: "approved", createdBy: { kind: "agent", jobId, name: "Agent (job #1)" }, tags: ["tooling"] });
      expect(detail.sources).toMatchObject([{ kind: "repo_file", ref: "web/CLAUDE.md:3" }]);
      expect(detail.history[0]).toMatchObject({ action: "created", actor: { kind: "agent", name: "Agent (job #1)" } });
      const proposed = (await entries("?q=boss"))[0];
      expect(proposed).toMatchObject({ status: "proposed" });
      expect(KnowledgeEntryDetail.parse((await server.request("GET", `${kb()}/${proposed?.id ?? ""}`, { cookie: owner })).body).sources).toMatchObject([{ kind: "job", ref: "job #1" }]);

      // A project that trusts jobs approves their proposals.
      await server.request("PUT", `${kb()}/settings`, { cookie: owner, body: { trustedSources: ["job"] } });
      expect(await run(jobId, { tool: "knowledge_propose", input: { kind: "fact", title: "Levels load lazily", body: "Yes.", sourceKind: "job" } })).toMatchObject({ ok: true, result: { status: "approved" } });
      expect(await run(jobId, { tool: "knowledge_propose", input: { kind: "fact", title: "From a file", body: "Yes.", sourceKind: "repo_file", sourceRef: "a.md:1" } })).toMatchObject({ ok: true, result: { status: "proposed" } });
    });

    it("redacts secrets, relates to visible entries only, and needs a source ref for files and answers", async () => {
      const { jobId } = await startJob();
      const existing = await seed({ kind: "decision", title: "Use Postgres" });
      const other = await createProject(server, owner, workspaceId, "Shop");
      const foreign = await seed({ kind: "decision", title: "Shop uses MySQL" }, other);

      const created = await run(jobId, {
        tool: "knowledge_propose",
        input: { kind: "rule", title: "Connect with the pooled URL", body: "Use password=hunter2hunter2 and key sk-abcdefghijklmnopqrstuvwxyz12.", sourceKind: "human_answer", sourceRef: "msg-1", relatesTo: [{ id: existing.id, kind: "implements" }] },
      });
      // "human_answer" is trusted, but no person answered a question of this job yet: the claim stays a proposal.
      expect(created).toMatchObject({ ok: true, result: { status: "proposed", redacted: ["API key", "credential assignment"] } });
      const entry = (await entries("?q=pooled"))[0];
      const detail = KnowledgeEntryDetail.parse((await server.request("GET", `${kb()}/${entry?.id ?? ""}`, { cookie: owner })).body);
      expect(detail.body).toBe("Use password=[redacted] and key [redacted].");
      expect(detail.history[0]?.note).toContain("Secrets redacted: API key, credential assignment.");
      expect(detail.edgesOut).toMatchObject([{ kind: "implements", entryId: existing.id }]);

      expect(await run(jobId, { tool: "knowledge_propose", input: { kind: "fact", title: "x", body: "y", sourceKind: "job", relatesTo: [{ id: foreign.id, kind: "similar_to" }] } })).toMatchObject({ ok: false });
      expect(await run(jobId, { tool: "knowledge_propose", input: { kind: "fact", title: "x", body: "y", sourceKind: "repo_file" } })).toMatchObject({ ok: false });
    });

    it("does not create duplicates, neither for the same title nor for a repeated request", async () => {
      const { jobId } = await startJob();
      const input = { kind: "fact", title: "Maps are 64x64", body: "Tiles.", sourceKind: "job" } as const;
      const requestId = randomUUID();
      const first = await outcomeOf(call(jobId, { tool: "knowledge_propose", input }, requestId));
      expect(first).toMatchObject({ ok: true, result: { created: true } });
      // The host repeats the request after a reconnect: the stored answer comes back.
      socket.send({ type: "agentRequest", jobId, requestId, call: { tool: "knowledge_propose", input } });
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(await run(jobId, { tool: "knowledge_propose", input: { ...input, title: "MAPS are 64x64" } })).toMatchObject({ ok: true, result: { created: false, status: "proposed" } });
      expect((await entries("?q=maps")).length).toBe(1);
      expect((await server.sql`SELECT count(*)::int AS n FROM knowledge_history`)[0]).toEqual({ n: 1 });
    });
  });

  describe("reading tools", () => {
    it("searches, reads, relates and lists rules; marks proposed entries uncertain and hides rejected ones", async () => {
      const { jobId } = await startJob();
      const rule = await seed({ kind: "rule", title: "Name files in kebab-case", body: "All asset files use kebab-case.", sources: [{ kind: "repo_file", ref: "docs/style.md:10" }] });
      const decision = await seed({ kind: "decision", title: "Assets live in public/assets", body: "So the bundler can find them." });
      const member = await server.request("POST", kb(), { cookie: owner, body: { kind: "fact", title: "Kebab-case came from the artists", body: "A guess." } });
      expect(member.status).toBe(201);
      await server.request("POST", `${kb()}/${KnowledgeEntryDetail.parse(member.body).id}/reject`, { cookie: owner, body: { reason: "Wrong" } });
      await server.request("POST", `${kb()}/${decision.id}/edges`, { cookie: owner, body: { toId: rule.id, kind: "justifies" } });
      const proposedByAgent = await run(jobId, { tool: "knowledge_propose", input: { kind: "fact", title: "Kebab-case in tests too", body: "Probably.", sourceKind: "job" } });
      expect(proposedByAgent).toMatchObject({ ok: true });

      const search = await run(jobId, { tool: "knowledge_search", input: { query: "kebab-case", limit: 10 } });
      expect(search.ok && search.result.tool === "knowledge_search" ? search.result.entries.map((entry) => [entry.title, entry.status, entry.uncertain]).sort() : []).toEqual([
        ["Kebab-case in tests too", "proposed", true],
        ["Name files in kebab-case", "approved", false],
      ]);
      const onlyApproved = await run(jobId, { tool: "knowledge_search", input: { query: "kebab-case", status: "approved", limit: 10 } });
      expect(onlyApproved.ok && onlyApproved.result.tool === "knowledge_search" ? onlyApproved.result.entries.map((entry) => entry.id) : []).toEqual([rule.id]);
      const rejected = await run(jobId, { tool: "knowledge_search", input: { query: "kebab-case", status: "rejected", limit: 10 } });
      expect(rejected).toMatchObject({ ok: true, result: { entries: [], total: 0 } });
      expect(search.ok && search.result.tool === "knowledge_search" ? search.result.entries.find((entry) => entry.id === rule.id)?.sources : []).toEqual([{ kind: "repo_file", ref: "docs/style.md:10", url: null }]);

      expect(await run(jobId, { tool: "knowledge_get", input: { id: rule.id } })).toMatchObject({ ok: true, result: { tool: "knowledge_get", entry: { title: "Name files in kebab-case", body: "All asset files use kebab-case.", validUntil: null } } });
      expect(await run(jobId, { tool: "knowledge_get", input: { id: randomUUID() } })).toMatchObject({ ok: false });
      const related = await run(jobId, { tool: "knowledge_related", input: { id: rule.id, depth: 1, direction: "both", limit: 50 } });
      expect(related).toMatchObject({ ok: true, result: { tool: "knowledge_related", related: [{ direction: "in", kind: "justifies", entry: { id: decision.id } }] } });

      const rules = await run(jobId, { tool: "knowledge_rules", input: { limit: 10 } });
      expect(rules.ok && rules.result.tool === "knowledge_rules" ? rules.result.entries.map((entry) => entry.title).sort() : []).toEqual(["Assets live in public/assets", "Name files in kebab-case"]);
      const topic = await run(jobId, { tool: "knowledge_rules", input: { topic: "bundler", limit: 10 } });
      expect(topic.ok && topic.result.tool === "knowledge_rules" ? topic.result.entries.map((entry) => entry.title) : []).toEqual(["Assets live in public/assets"]);
    });

    it("does not show other projects' knowledge unless they share it, and respects project_only", async () => {
      const { jobId } = await startJob();
      const other = await createProject(server, owner, workspaceId, "Shop");
      const secret = await seed({ kind: "rule", title: "Shop discount rule", body: "10 percent." }, other);
      await seed({ kind: "rule", title: "Shop internal discount rule", body: "20 percent.", confidentiality: "project_only" }, other);
      const search = () => run(jobId, { tool: "knowledge_search", input: { query: "discount", limit: 10 } });
      expect(await search()).toMatchObject({ ok: true, result: { entries: [] } });
      expect(await run(jobId, { tool: "knowledge_get", input: { id: secret.id } })).toMatchObject({ ok: false });
      await server.request("PUT", `${kb(other)}/settings`, { cookie: owner, body: { shareWith: "all" } });
      const shared = await search();
      expect(shared.ok && shared.result.tool === "knowledge_search" ? shared.result.entries.map((entry) => entry.title) : []).toEqual(["Shop discount rule"]);
    });

    it("syncs references before searching (backfill)", async () => {
      const { jobId } = await startJob();
      const res = await fetch(`${server.baseUrl}${base()}/files/content?path=${encodeURIComponent("references/hero/reference.json")}`, {
        method: "PUT",
        headers: { cookie: owner, "content-type": "application/octet-stream", [UPLOAD_HEADER]: "1" },
        body: JSON.stringify({ version: 1, name: "Hero", kind: "character", description: "A brave knight.", context: "", traits: [], decisions: [], palette: [], promptTemplate: "", history: [] }),
      });
      expect(res.status).toBe(200);
      const search = await run(jobId, { tool: "knowledge_search", input: { query: "knight", limit: 5 } });
      await expect.poll(async () => (await entries("?q=knight")).length, { timeout: 3000 }).toBe(1);
      expect(search.ok).toBe(true);
    });
  });

  describe("multi-hop and insights", () => {
    const edge = async (fromId: string, toId: string, kind: string) => {
      expect((await server.request("POST", `${kb()}/${fromId}/edges`, { cookie: owner, body: { toId, kind } })).status).toBe(201);
    };

    async function related(jobId: string, input: Omit<Extract<AgentToolCall, { tool: "knowledge_related" }>["input"], "depth" | "direction" | "limit"> & { depth?: number; direction?: "in" | "out" | "both"; limit?: number }) {
      const outcome = await run(jobId, { tool: "knowledge_related", input: { depth: 1, direction: "both", limit: 50, ...input } });
      if (!outcome.ok || outcome.result.tool !== "knowledge_related") {
        throw new Error("no related entries");
      }
      return outcome.result.related;
    }

    it("follows the why-chain with depth and filters, and never walks through entries it does not see", async () => {
      const { jobId } = await startJob();
      const rule = await seed({ kind: "rule", title: "Pool connections" });
      const decision = await seed({ kind: "decision", title: "Use a pooler" });
      const requirement = await seed({ kind: "requirement", title: "Many clients", body: "x".repeat(500) });
      await edge(decision.id, rule.id, "justifies");
      await edge(requirement.id, decision.id, "justifies");
      await edge(rule.id, decision.id, "depends_on");

      expect((await related(jobId, { id: rule.id })).map((item) => item.depth)).toEqual([1, 1]);
      const why = await related(jobId, { id: rule.id, depth: 2, direction: "in", kinds: ["justifies"] });
      expect(why.map((item) => [item.entry.id, item.depth])).toEqual([[decision.id, 1], [requirement.id, 2]]);
      expect(why[1]?.path).toEqual([
        { fromId: decision.id, kind: "justifies", toId: rule.id },
        { fromId: requirement.id, kind: "justifies", toId: decision.id },
      ]);
      expect(why[1]?.entry.body).toHaveLength(300);
      expect(await related(jobId, { id: rule.id, depth: 3, kinds: ["contradicts"] })).toEqual([]);

      // A rejected entry in the middle cuts the chain.
      await server.sql`UPDATE knowledge_entries SET status = 'rejected' WHERE id = ${decision.id}`;
      expect(await related(jobId, { id: rule.id, depth: 3 })).toEqual([]);
    });

    it("reports gaps, contradictions, stale entries and clusters, optionally for a topic", async () => {
      const { jobId } = await startJob();
      const requirement = await seed({ kind: "requirement", title: "Invoices can be exported" });
      const decision = await seed({ kind: "decision", title: "Export invoices as CSV", body: "Accounting imports CSV files directly." });
      const other = await seed({ kind: "decision", title: "Export invoices as PDF", body: "Customers read PDF files more easily." });
      const unrelated = await seed({ kind: "requirement", title: "Sound can be muted" });
      await edge(decision.id, requirement.id, "justifies");
      await edge(other.id, decision.id, "contradicts");
      await server.sql`UPDATE knowledge_entries SET updated_at = now() - interval '400 days' WHERE id = ${decision.id}`;

      const insights = async (topic?: string) => {
        const outcome = await run(jobId, { tool: "knowledge_insights", input: { ...(topic === undefined ? {} : { topic }), limit: 10 } });
        if (!outcome.ok || outcome.result.tool !== "knowledge_insights") {
          throw new Error("no insights");
        }
        return outcome.result;
      };
      const all = await insights();
      expect(all.matched).toBeNull();
      expect(all.gaps?.map((gap) => gap.entryId)).toEqual(expect.arrayContaining([requirement.id, unrelated.id]));
      const narrowed = await insights("invoice export");
      expect(narrowed.matched).toBe(3);
      expect(narrowed.gaps?.map((gap) => gap.entryId)).not.toContain(unrelated.id);
      expect(narrowed.contradictions).toEqual([{ aId: other.id, aTitle: other.title, bId: decision.id, bTitle: decision.title }]);
      expect(narrowed.stale?.map((entry) => entry.entryId)).toEqual([decision.id]);
      expect(narrowed.clusters?.reduce((sum, cluster) => sum + cluster.size, 0)).toBe(3);
      expect(await insights("kubernetes")).toMatchObject({ matched: 0, gaps: [], clusters: [], contradictions: [] });
    });
  });

  describe("job briefing", () => {
    it("picks the rule the instruction is about over newer ones and leaves expired ones out", async () => {
      await seed({ kind: "rule", title: "Work carefully on the artist pipeline" });
      for (let index = 0; index < 20; index += 1) {
        await seed({ kind: "rule", title: `Unrelated rule ${String(index)}` });
      }
      await seed({ kind: "rule", title: "Old work rule", validUntil: "2020-01-01T00:00:00.000Z" });
      const { assigned } = await startJob();
      const titles = assigned.knowledge?.rules.map((rule) => rule.title) ?? [];
      expect(titles).toHaveLength(20);
      expect(titles[0]).toBe("Work carefully on the artist pipeline");
      expect(titles).not.toContain("Old work rule");
    });

    it("hands the approved rules the project sees to the job, not facts and not proposals", async () => {
      await seed({ kind: "rule", title: "Reply in German", body: "All chat messages in German." });
      await seed({ kind: "fact", title: "Not a rule" });
      await server.request("PUT", `${kb()}/settings`, { cookie: owner, body: { trustedSources: [] } });
      const workspaceRule = await server.request("POST", `/api/workspaces/${workspaceId}/knowledge`, { cookie: owner, body: { kind: "rule", title: "Workspace rule: be brief" } });
      expect(workspaceRule.status).toBe(201);
      const { jobId, assigned } = await startJob();
      await run(jobId, { tool: "knowledge_propose", input: { kind: "rule", title: "Proposed rule stays out", body: "b", sourceKind: "job" } });
      const briefing = assigned.knowledge;
      expect(briefing?.proactivity).toBe("silent");
      expect(briefing?.rules.map((rule) => rule.title).sort()).toEqual(["Reply in German", "Workspace rule: be brief"]);
      expect(briefing?.rules.find((rule) => rule.title === "Reply in German")?.body).toBe("All chat messages in German.");
    });

    it("leaves the briefing out when proactivity is off", async () => {
      await seed({ kind: "rule", title: "Reply in German" });
      const saved = await server.request("PUT", `${kb()}/settings`, { cookie: owner, body: { proactivity: "off" } });
      expect(KnowledgeSettings.parse(saved.body).proactivity).toBe("off");
      const { assigned } = await startJob();
      expect(assigned).not.toHaveProperty("knowledge");
    });
  });

  describe("learning from feedback", () => {
    async function upload(path: string, body: string): Promise<void> {
      const res = await fetch(`${server.baseUrl}${base()}/files/content?path=${encodeURIComponent(path)}`, {
        method: "PUT",
        headers: { cookie: owner, "content-type": "application/octet-stream", [UPLOAD_HEADER]: "1" },
        body,
      });
      expect(res.status).toBe(200);
    }

    it("turns the reasons of a rejected image review into a proposed rule, never approved", async () => {
      await upload("art/run-1.png", "RUN1");
      await upload("art/run-2.png", "RUN2");
      const { jobId } = await startJob();
      const requestId = call(jobId, { tool: "request_review", input: { images: ["art/run-1.png", "art/run-2.png"], note: "" } });
      let questionId = "";
      await expect
        .poll(async () => {
          const messages = ChatMessageListResponse.parse((await server.request("GET", `${base()}/messages`, { cookie: owner })).body).messages;
          questionId = messages.find((message) => message.question?.review != null)?.question?.id ?? "";
          return questionId;
        })
        .not.toBe("");

      const answered = await server.request("POST", `${base()}/questions/${questionId}/review`, {
        cookie: owner,
        body: { verdicts: [{ approved: true }, { approved: false, comment: "The outline is too thick, use one pixel" }], comment: "Please keep the style." },
      });
      expect(answered.status).toBe(201);
      await outcomeOf(requestId);
      await expect.poll(async () => (await entries("?q=feedback")).length, { timeout: 3000 }).toBe(1);
      const [feedback] = await entries("?q=feedback");
      expect(feedback).toMatchObject({ kind: "rule", status: "proposed", title: "Feedback: The outline is too thick, use one pixel Please keep the style.", createdBy: { kind: "system" } });
      const detail = KnowledgeEntryDetail.parse((await server.request("GET", `${kb()}/${feedback?.id ?? ""}`, { cookie: owner })).body);
      expect(detail.body).toContain("The outline is too thick, use one pixel");
      expect(detail.body).toContain("Context: Image review in job #1 rejected art/run-2.png (The outline is too thick, use one pixel).");
      expect(detail.sources).toMatchObject([{ kind: "feedback", ref: `review:${questionId}` }]);
    });

    it("learns nothing from approvals or rejections without a reason", async () => {
      await upload("art/a.png", "A");
      const { jobId } = await startJob();
      const first = call(jobId, { tool: "request_review", input: { images: ["art/a.png"], note: "" } });
      let questionId = "";
      await expect
        .poll(async () => {
          const messages = ChatMessageListResponse.parse((await server.request("GET", `${base()}/messages`, { cookie: owner })).body).messages;
          questionId = messages.find((message) => message.question?.review != null)?.question?.id ?? "";
          return questionId;
        })
        .not.toBe("");
      await server.request("POST", `${base()}/questions/${questionId}/review`, { cookie: owner, body: { verdicts: [{ approved: false }] } });
      await outcomeOf(first);
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(await entries("?q=feedback")).toEqual([]);
    });
  });

  describe("knowledge scan", () => {
    it("starts a normal job with the scan instruction and remembers it in the settings", async () => {
      const res = await server.request("POST", `${kb()}/scan`, { cookie: owner, body: {} });
      expect(res.status).toBe(200);
      const scan = KnowledgeScanResponse.parse(res.body);
      const assigned = await socket.waitFor("assignJob");
      expect(assigned.jobId).toBe(scan.jobId);
      expect(assigned.prompt.instruction).toContain("knowledge_propose");
      expect(assigned.prompt.instruction).toContain("CLAUDE.md, AGENTS.md, README");
      expect(assigned.prompt.instruction).toContain("knowledge_search");
      const settings = KnowledgeSettings.parse((await server.request("GET", `${kb()}/settings`, { cookie: owner })).body);
      expect(settings.lastScan).toMatchObject({ jobId: scan.jobId, jobNumber: scan.jobNumber });
      expect(settings.lastScan?.at).toMatch(/^\d{4}-/);
    });

    it("is for owners and admins and needs an agent", async () => {
      expect((await server.request("POST", `${kb()}/scan`, {})).status).toBe(401);
      const empty = await createProject(server, owner, workspaceId, "Empty");
      await server.sql`DELETE FROM project_agents WHERE project_id = ${empty} AND coordinator = false`;
      expect((await server.request("POST", `${kb(empty)}/scan`, { cookie: owner, body: {} })).status).toBe(400);
    });
  });
});
