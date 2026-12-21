import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import {
  AccessTokenListResponse,
  CreateAccessTokenResponse,
  EmbeddingSettings,
  KnowledgeEntryDetail,
  KnowledgeGraphResponse,
  KnowledgeHealth,
  KnowledgeListResponse,
} from "@orca/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { KnowledgeEmbeddingsService } from "../src/knowledge/knowledge-embeddings.service.js";
import { databaseUrl, registerMember, setupAdmin, startServer, type TestServer } from "./helpers.js";
import { createProject } from "./work-helpers.js";

process.env["ORCA_LOGIN_RATE_LIMIT"] = "1000";
const dataDir = mkdtempSync(join(tmpdir(), "orca-knowledge-stage4-"));
process.env["ORCA_DATA_DIR"] = dataDir;

/** The files of a ZIP, read through its central directory. */
function unzip(zip: Buffer): Map<string, string> {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  const files = new Map<string, string>();
  for (let index = 0; index < count; index += 1) {
    const size = zip.readUInt32LE(at + 20);
    const nameLength = zip.readUInt16LE(at + 28);
    const local = zip.readUInt32LE(at + 42);
    const name = zip.subarray(at + 46, at + 46 + nameLength).toString("utf8");
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    files.set(name, inflateRawSync(zip.subarray(start, start + size)).toString("utf8"));
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return files;
}

interface ToolAnswer {
  readonly isError: boolean;
  readonly text: string;
}

describe.skipIf(databaseUrl === undefined)("Knowledge stage 4: access tokens, external MCP, health, time travel, export, semantic search (with Postgres)", () => {
  let server: TestServer;
  let owner: string;
  let workspaceId: string;
  let projectId: string;
  let otherId: string;
  const clients: Client[] = [];

  beforeAll(async () => {
    server = await startServer();
  });

  afterAll(async () => {
    await server.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    for (const client of clients.splice(0)) {
      await client.close();
    }
    await server.truncate();
    ({ cookie: owner, workspaceId } = await setupAdmin(server));
    projectId = await createProject(server, owner, workspaceId, "Game");
    otherId = await createProject(server, owner, workspaceId, "Secret");
  });

  const kb = (project = projectId) => `/api/workspaces/${workspaceId}/projects/${project}/knowledge`;

  async function seed(body: Record<string, unknown>, project = projectId, cookie = owner): Promise<KnowledgeEntryDetail> {
    const res = await server.request("POST", kb(project), { cookie, body });
    expect(res.status).toBe(201);
    return KnowledgeEntryDetail.parse(res.body);
  }

  async function createToken(body: Record<string, unknown> = {}, cookie = owner): Promise<CreateAccessTokenResponse> {
    const res = await server.request("POST", "/api/access-tokens", { cookie, body: { name: "Laptop", allProjects: true, ...body } });
    expect(res.status).toBe(201);
    return CreateAccessTokenResponse.parse(res.body);
  }

  async function connect(token: string): Promise<Client> {
    const client = new Client({ name: "test", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL(`${server.baseUrl}/api/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } });
    // The SDK's transport declares optional callbacks as `T | undefined`, which `exactOptionalPropertyTypes` rejects.
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions, @typescript-eslint/no-unnecessary-type-assertion
    await client.connect(transport as Transport);
    clients.push(client);
    return client;
  }

  async function call(client: Client, name: string, args: Record<string, unknown> = {}): Promise<ToolAnswer> {
    const result = await client.callTool({ name, arguments: args });
    const content = z.array(z.object({ type: z.string(), text: z.string().optional() })).parse(result.content);
    return { isError: result.isError === true, text: content[0]?.text ?? "" };
  }

  describe("access tokens", () => {
    it("shows a token once, stores only its hash, lists, revokes and keeps others out", async () => {
      const { token, accessToken } = await createToken({ scope: "propose", expiresInDays: 30 });
      expect(token).toMatch(/^orca_pat_[A-Za-z0-9_-]{43}$/);
      expect(accessToken).toMatchObject({ hint: token.slice(-4), scope: "propose", lastUsedAt: null, revokedAt: null });
      const stored = await server.sql<{ token_hash: string }[]>`SELECT * FROM personal_access_tokens`;
      expect(stored).toHaveLength(1);
      expect(stored[0]?.token_hash).toMatch(/^[0-9a-f]{64}$/);
      expect(JSON.stringify(stored)).not.toContain(token);

      await connect(token);
      const list = AccessTokenListResponse.parse((await server.request("GET", "/api/access-tokens", { cookie: owner })).body);
      expect(list.tokens[0]?.lastUsedAt).not.toBeNull();
      expect(list.mcpUrl).toBe("http://localhost:3000/api/mcp");
      expect(list.projects.map((project) => project.name)).toEqual(["Game", "Secret"]);
      expect(JSON.stringify(list)).not.toContain(token);

      const member = await registerMember(server, owner, workspaceId, "member", "bo@example.com");
      expect((await server.request("DELETE", `/api/access-tokens/${accessToken.id}`, { cookie: member.cookie })).status).toBe(404);
      expect((await server.request("DELETE", `/api/access-tokens/${accessToken.id}`, { cookie: owner })).status).toBe(200);
      await expect(connect(token)).rejects.toThrow();
    });

    it("refuses unknown, missing and expired tokens, cookies, and GET", async () => {
      const post = (headers: Record<string, string>) =>
        fetch(`${server.baseUrl}/api/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
      for (const headers of [{}, { authorization: "Bearer orca_pat_wrong" }, { cookie: owner }]) {
        const response = await post(headers);
        expect(response.status).toBe(401);
        expect(response.headers.get("www-authenticate")).toContain("Bearer");
      }
      const { token } = await createToken();
      expect((await post({ authorization: `Bearer ${token}` })).status).toBe(200);
      expect((await fetch(`${server.baseUrl}/api/mcp`, { headers: { authorization: `Bearer ${token}` } })).status).toBe(405);
      await server.sql`UPDATE personal_access_tokens SET expires_at = now() - interval '1 second'`;
      expect((await post({ authorization: `Bearer ${token}` })).status).toBe(401);
    });

    it("only limits a token to the user's own projects", async () => {
      const res = await server.request("POST", "/api/access-tokens", { cookie: owner, body: { name: "x", allProjects: false, projectIds: ["11111111-1111-4111-8111-111111111111"] } });
      expect(res.status).toBe(400);
    });
  });

  describe("external MCP endpoint", () => {
    it("returns only approved entries that may leave, within the token's projects and the user's membership", async () => {
      const open = await seed({ kind: "rule", title: "Invoices use EUR", body: "All invoices are in EUR." });
      const noExternal = await seed({ kind: "rule", title: "Invoices internal margin", body: "secret margin", confidentiality: "no_external" });
      const projectOnly = await seed({ kind: "rule", title: "Invoices for this project only", body: "local", confidentiality: "project_only" });
      const member = await registerMember(server, owner, workspaceId, "member", "bo@example.com");
      const proposed = await seed({ kind: "rule", title: "Invoices maybe in CHF", body: "unreviewed" }, projectId, member.cookie);
      for (const [from, to] of [[open.id, noExternal.id], [open.id, projectOnly.id]] as const) {
        expect((await server.request("POST", `${kb()}/${from}/edges`, { cookie: owner, body: { toId: to, kind: "depends_on" } })).status).toBe(201);
      }
      const client = await connect((await createToken({ allProjects: false, projectIds: [projectId] })).token);

      expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(["list_projects", "knowledge_search", "knowledge_get", "knowledge_related", "knowledge_insights", "knowledge_rules"]);
      expect((await call(client, "list_projects")).text).toContain("First workspace/Game");
      expect((await call(client, "list_projects")).text).not.toContain("Secret");

      const found = await call(client, "knowledge_search", { project: "first workspace/game", query: "invoices" });
      expect(found.text).toContain(open.id);
      for (const hidden of [noExternal.id, projectOnly.id, proposed.id, "margin"]) {
        expect(found.text).not.toContain(hidden);
      }
      const rules = await call(client, "knowledge_rules", { project: projectId });
      expect(rules.text).toContain(open.id);
      expect(rules.text).not.toContain(noExternal.id);
      for (const id of [noExternal.id, projectOnly.id, proposed.id]) {
        expect((await call(client, "knowledge_get", { project: projectId, id })).isError).toBe(true);
        expect((await call(client, "knowledge_related", { project: projectId, id })).isError).toBe(true);
      }
      expect((await call(client, "knowledge_related", { project: projectId, id: open.id })).text).toBe('{"related":[],"truncated":false}');
      // The graph behind the insights holds only what may leave: hidden entries are neither counted nor named.
      const insights = await call(client, "knowledge_insights", { project: projectId });
      expect(insights.isError).toBe(false);
      expect(z.object({ clusters: z.array(z.object({ size: z.number() })) }).parse(JSON.parse(insights.text)).clusters.reduce((sum, cluster) => sum + cluster.size, 0)).toBe(1);
      for (const hidden of [noExternal.id, projectOnly.id, proposed.id, "margin"]) {
        expect(insights.text).not.toContain(hidden);
      }
      expect((await call(client, "knowledge_get", { project: projectId, id: open.id })).text).toContain("All invoices are in EUR.");
      expect((await call(client, "knowledge_search", { project: otherId, query: "invoices" })).isError).toBe(true);
      expect((await call(client, "knowledge_search", { project: "Secret", query: "invoices" })).isError).toBe(true);
    });

    it("ends the access with the membership", async () => {
      await seed({ kind: "fact", title: "Payments", body: "x" });
      const member = await registerMember(server, owner, workspaceId, "member", "bo@example.com");
      const client = await connect((await createToken({}, member.cookie)).token);
      expect((await call(client, "knowledge_search", { project: projectId, query: "payments" })).isError).toBe(false);
      await server.sql`DELETE FROM workspace_members WHERE user_id = ${member.userId}`;
      expect((await call(client, "knowledge_search", { project: projectId, query: "payments" })).isError).toBe(true);
    });

    it("proposes entries for review only with the propose scope", async () => {
      const reader = await connect((await createToken()).token);
      const refused = await reader.callTool({ name: "knowledge_propose", arguments: { project: projectId, kind: "fact", title: "t", body: "b" } });
      expect(refused.isError).toBe(true);
      const writer = await connect((await createToken({ name: "CI", scope: "propose" })).token);
      expect((await writer.listTools()).tools.map((tool) => tool.name)).toContain("knowledge_propose");
      const answer = await call(writer, "knowledge_propose", { project: projectId, kind: "rule", title: "Round half up", body: "Amounts are rounded half up. password=hunter2secret" });
      const result = z.object({ id: z.string(), status: z.string(), redacted: z.array(z.string()) }).parse(JSON.parse(answer.text));
      expect(result).toMatchObject({ status: "proposed", redacted: ["credential assignment"] });
      const detail = KnowledgeEntryDetail.parse((await server.request("GET", `${kb()}/${result.id}`, { cookie: owner })).body);
      expect(detail.status).toBe("proposed");
      expect(detail.createdBy.name).toBe("Token CI (Ada Admin)");
      expect(detail.sources[0]?.kind).toBe("manual");
      expect(detail.body).not.toContain("hunter2secret");
    });
  });

  describe("health", () => {
    it("scores a project and the workspace and keeps one value per day", async () => {
      const empty = KnowledgeHealth.parse((await server.request("GET", `${kb()}/health`, { cookie: owner })).body);
      expect(empty.score).toBeNull();
      const requirement = await seed({ kind: "requirement", title: "Export invoices", body: "As CSV." });
      const rule = await seed({ kind: "rule", title: "Use EUR", body: "Always EUR." });
      await seed({ kind: "rule", title: "Use CHF", body: "Always CHF." });
      await server.request("POST", `${kb()}/${rule.id}/edges`, { cookie: owner, body: { toId: requirement.id, kind: "contradicts" } });
      await server.sql`INSERT INTO knowledge_health_snapshots (workspace_id, project_id, day, score, counts) VALUES (${workspaceId}, ${projectId}, '2026-01-05', 40, '{}')`;
      const health = KnowledgeHealth.parse((await server.request("GET", `${kb()}/health`, { cookie: owner })).body);
      expect(health.counts).toMatchObject({ entries: 3, approved: 3, contradictions: 1, gaps: 1, requirements: 1, coveredRequirements: 0 });
      // review 1, freshness 1, consistency 1/3, currency 1, completeness 2/3, coverage 0
      expect(health.score).toBe(Math.round(25 + 20 + 15 / 3 + 15 + 10));
      expect(health.history.map((point) => point.score)).toEqual([40, health.score]);
      expect((await server.request("GET", `${kb()}/health`, { cookie: owner })).status).toBe(200);
      const rows = await server.sql`SELECT * FROM knowledge_health_snapshots WHERE project_id = ${projectId}`;
      expect(rows).toHaveLength(2);
      const workspace = await server.request("GET", `/api/workspaces/${workspaceId}/knowledge/health`, { cookie: owner });
      expect(KnowledgeHealth.parse(workspace.body).counts.entries).toBe(3);
      expect((await server.request("GET", `/api/workspaces/${workspaceId}/knowledge/health`, { cookie: owner })).status).toBe(200);
    });
  });

  describe("time travel", () => {
    it("shows list, graph and entry as of a date", async () => {
      const first = await seed({ kind: "rule", title: "Old title", body: "Old body" });
      const second = await seed({ kind: "fact", title: "Later fact", body: "Later" });
      await server.request("PUT", `${kb()}/${first.id}`, { cookie: owner, body: { title: "New title", body: "New body" } });
      await server.request("PUT", `${kb()}/${first.id}`, { cookie: owner, body: { status: "outdated" } });
      await server.request("POST", `${kb()}/${second.id}/edges`, { cookie: owner, body: { toId: first.id, kind: "concerns" } });
      // Move everything into the past: created in January, edited in March, outdated in May, the second entry in April.
      await server.sql`UPDATE knowledge_entries SET created_at = '2026-01-10' WHERE id = ${first.id}`;
      await server.sql`UPDATE knowledge_entries SET created_at = '2026-04-10' WHERE id = ${second.id}`;
      await server.sql`UPDATE knowledge_history SET at = '2026-01-10' WHERE entry_id = ${first.id} AND action = 'created'`;
      await server.sql`UPDATE knowledge_history SET at = '2026-03-10' WHERE entry_id = ${first.id} AND action = 'edited'`;
      await server.sql`UPDATE knowledge_history SET at = '2026-05-10' WHERE entry_id = ${first.id} AND action = 'status_changed'`;
      await server.sql`UPDATE knowledge_history SET at = '2026-04-10' WHERE entry_id = ${second.id}`;
      await server.sql`UPDATE knowledge_edges SET created_at = '2026-04-11'`;
      await server.sql`UPDATE knowledge_sources SET created_at = '2026-01-10'`;

      const list = async (query: string) => KnowledgeListResponse.parse((await server.request("GET", `${kb()}?${query}`, { cookie: owner })).body);
      const february = await list("asOf=2026-02-01");
      expect(february.entries.map((entry) => [entry.title, entry.status])).toEqual([["Old title", "approved"]]);
      expect((await list("asOf=2026-02-01&q=old")).total).toBe(1);
      expect((await list("asOf=2026-02-01&q=new")).total).toBe(0);
      expect((await list("asOf=2026-04-30&status=approved")).total).toBe(2);
      expect((await list("asOf=2025-12-01")).total).toBe(0);
      expect((await list("")).entries.find((entry) => entry.id === first.id)?.status).toBe("outdated");

      const detail = async (date: string) => server.request("GET", `${kb()}/${first.id}?asOf=${date}`, { cookie: owner });
      const then = KnowledgeEntryDetail.parse((await detail("2026-03-31")).body);
      expect(then).toMatchObject({ title: "New title", body: "New body", status: "approved" });
      expect(then.edgesIn).toEqual([]);
      expect(then.history.map((step) => step.action)).toEqual(["created", "edited"]);
      expect((await detail("2025-12-01")).status).toBe(404);
      expect((await detail("nonsense")).status).toBe(400);

      const graph = async (date: string) => KnowledgeGraphResponse.parse((await server.request("GET", `${kb()}/graph?asOf=${date}`, { cookie: owner })).body);
      expect((await graph("2026-02-01")).nodes.map((node) => node.title)).toEqual(["Old title"]);
      const april = await graph("2026-04-30");
      expect(april.nodes).toHaveLength(2);
      expect(april.edges).toHaveLength(1);
      expect((await graph("2026-04-10")).edges).toHaveLength(0);
    });
  });

  describe("Obsidian export", () => {
    it("zips the knowledge without rejected entries, proposed ones on request, for owners and admins", async () => {
      const rule = await seed({ kind: "rule", title: "Use EUR", body: "Always EUR.", tags: ["money"] });
      const decision = await seed({ kind: "decision", title: "Stripe: payments", body: "Because of the API." });
      await server.request("POST", `${kb()}/${decision.id}/edges`, { cookie: owner, body: { toId: rule.id, kind: "justifies" } });
      const member = await registerMember(server, owner, workspaceId, "member", "bo@example.com");
      await seed({ kind: "fact", title: "Maybe", body: "x" }, projectId, member.cookie);
      const rejected = await seed({ kind: "fact", title: "Wrong", body: "x" }, projectId, member.cookie);
      await server.request("POST", `${kb()}/${rejected.id}/reject`, { cookie: owner, body: { reason: "no" } });

      const download = (query: string, cookie = owner) => fetch(`${server.baseUrl}${kb()}/export.zip${query}`, { headers: { cookie } });
      expect((await download("", member.cookie)).status).toBe(403);
      const response = await download("");
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("application/zip");
      expect(response.headers.get("content-disposition")).toBe('attachment; filename="Game knowledge.zip"');
      const files = unzip(Buffer.from(await response.arrayBuffer()));
      expect([...files.keys()].sort()).toEqual(["Decisions/Stripe payments.md", "Rules/Use EUR.md", "index.md"]);
      expect(files.get("Decisions/Stripe payments.md")).toContain("- justifies → [[Use EUR]]");
      const all = unzip(Buffer.from(await (await download("?includeProposed=true")).arrayBuffer()));
      expect([...all.keys()]).toContain("Facts/Maybe.md");
      expect([...all.keys()]).not.toContain("Facts/Wrong.md");
      expect((await fetch(`${server.baseUrl}/api/workspaces/${workspaceId}/knowledge/export.zip`, { headers: { cookie: owner } })).status).toBe(200);
      expect((await fetch(`${server.baseUrl}/api/knowledge/export.zip`, { headers: { cookie: member.cookie } })).status).toBe(403);
    });
  });

  describe("semantic search", () => {
    const admin = "/api/admin/knowledge/embeddings";

    it("searches full text while no provider is chosen", async () => {
      await seed({ kind: "rule", title: "Use EUR", body: "Always EUR." });
      const settings = EmbeddingSettings.parse((await server.request("GET", admin, { cookie: owner })).body);
      expect(settings).toMatchObject({ providerId: null, indexed: 0, total: 1 });
      expect(await server.app.get(KnowledgeEmbeddingsService).indexPending()).toBe(0);
      const list = KnowledgeListResponse.parse((await server.request("GET", `${kb()}?q=eur`, { cookie: owner })).body);
      expect(list.total).toBe(1);
      const member = await registerMember(server, owner, workspaceId, "member", "bo@example.com");
      expect((await server.request("GET", admin, { cookie: member.cookie })).status).toBe(403);
    });

    it("fuses vector hits with full-text hits where pgvector exists, and falls back when the provider fails", async (context) => {
      const state = EmbeddingSettings.parse((await server.request("GET", admin, { cookie: owner })).body).vector;
      if (state === "unavailable") {
        context.skip();
        return;
      }
      // A tiny "model": money words point one way, everything else another.
      let broken = false;
      const endpoint: Server = createServer((request, response) => {
        let body = "";
        request.on("data", (chunk: Buffer) => (body += chunk.toString()));
        request.on("end", () => {
          if (broken) {
            response.writeHead(500).end();
            return;
          }
          const { input } = z.object({ input: z.array(z.string()) }).parse(JSON.parse(body));
          response.writeHead(200, { "content-type": "application/json" });
          response.end(JSON.stringify({ data: input.map((text, index) => ({ index, embedding: /eur|currency|money/i.test(text) ? [1, 0, 0] : [0, 1, 0] })) }));
        });
      });
      await new Promise<void>((resolve) => endpoint.listen(0, "127.0.0.1", resolve));
      try {
        const address = endpoint.address();
        const port = typeof address === "object" && address !== null ? address.port : 0;
        const provider = await server.request("POST", `/api/workspaces/${workspaceId}/model-providers`, { cookie: owner, body: { name: "Local", kind: "openai_compatible", baseUrl: `http://127.0.0.1:${String(port)}/v1` } });
        expect(provider.status).toBe(201);
        const providerId = z.object({ id: z.string() }).parse(provider.body).id;
        const money = await seed({ kind: "rule", title: "Use EUR", body: "Always EUR." });
        await seed({ kind: "rule", title: "Tabs", body: "Indent with tabs." });
        await seed({ kind: "fact", title: "Internal money margin", body: "money", confidentiality: "no_external" });

        const chosen = EmbeddingSettings.parse((await server.request("PUT", admin, { cookie: owner, body: { providerId, model: "tiny" } })).body);
        expect(chosen).toMatchObject({ vector: "ready", providerId, model: "tiny", total: 2, lastError: null });
        await server.app.get(KnowledgeEmbeddingsService).indexPending();
        await expect.poll(async () => EmbeddingSettings.parse((await server.request("GET", admin, { cookie: owner })).body).indexed).toBe(2);

        const search = async () => KnowledgeListResponse.parse((await server.request("GET", `${kb()}?q=currency`, { cookie: owner })).body);
        expect((await search()).entries.map((entry) => entry.id)).toEqual([money.id]);
        broken = true;
        expect((await search()).total).toBe(0);
        const off = EmbeddingSettings.parse((await server.request("PUT", admin, { cookie: owner, body: { providerId: null } })).body);
        expect(off.providerId).toBeNull();
      } finally {
        await new Promise((resolve) => endpoint.close(resolve));
      }
    });
  });
});
