import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AgentOutcome,
  type AgentResponseMessage,
  type AgentToolCall,
  BoardOpsResponse,
  BoardResponse,
  ConnectorInfo,
  ConnectorListResponse,
  ConnectorSource,
  type ConnectorDocumentInput,
  type RunConnectorMessage,
  type ServerToHostMessage,
  HOST_ID_HEADER,
  KnowledgeDocumentDetail,
  KnowledgeDocumentListResponse,
  KnowledgeEntryDetail,
  KnowledgeMaintenanceRunResponse,
  KnowledgeMaintenanceSettings,
  KnowledgeSourceListResponse,
  KnowledgeSourceSaved,
  KnowledgeSourceTestResponse,
  KnowledgeSyncRun,
  KnowledgeSyncRunListResponse,
  KnowledgeWebhookResponse,
  UPLOAD_HEADER,
  WEBHOOK_TOKEN_HEADER,
} from "@orca/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ConnectorRegistryService } from "../src/connectors/connector-registry.service.js";
import { ConnectorSyncService } from "../src/connectors/connector-sync.service.js";
import { ConnectorTicker } from "../src/connectors/connector-ticker.service.js";
import { databaseUrl, registerMember, setupAdmin, startServer, type TestServer } from "./helpers.js";
import { connectHost, enrollHost, type EnrolledHost, helloFor, type TestHostSocket } from "./host-client.js";
import { agentBody, createProject, createTemplate, instantiate, startRunningRunner, teamBody } from "./work-helpers.js";
import { TestHostSocket as Socket } from "./host-client.js";

process.env["ORCA_LOGIN_RATE_LIMIT"] = "1000";
const dataDir = mkdtempSync(join(tmpdir(), "orca-connectors-"));
process.env["ORCA_DATA_DIR"] = dataDir;

const TOKEN = "jira-token-very-secret-1234";
const JIRA_SETTINGS = { baseUrl: "https://acme.atlassian.net", email: "a@b.c", jql: "project = X" };

function doc(externalId: string, title: string, content: string, extra: Partial<ConnectorDocumentInput> = {}): ConnectorDocumentInput {
  return { externalId, title, content, url: `https://acme.atlassian.net/browse/${externalId}`, ...extra };
}

describe.skipIf(databaseUrl === undefined)("Knowledge connectors (with Postgres)", () => {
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
    for (const open of sockets.splice(0)) {
      open.close();
    }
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
    host = await enrollHost(server, owner, workspaceId, "Laptop");
    socket = await connectCapable(host);
    await startRunningRunner(server, owner, workspaceId, projectId, host.hostId, socket);
  });

  /** A host that announces the `connectors` capability (like a current orca-host). */
  async function connectCapable(enrolled: EnrolledHost): Promise<TestHostSocket> {
    const open = await Socket.connect(server.baseUrl);
    open.send(helloFor(enrolled, { capabilities: [{ name: "claude", version: "2.0.0" }, { name: "connectors" }] }));
    await open.waitFor("welcome");
    sockets.push(open);
    return open;
  }

  const kb = () => `/api/workspaces/${workspaceId}/projects/${projectId}/knowledge`;

  async function createSource(overrides: Record<string, unknown> = {}, cookie = owner): Promise<KnowledgeSourceSaved> {
    const res = await server.request("POST", `${kb()}/sources`, {
      cookie,
      body: { connectorId: "jira", name: "Requirements", settings: JIRA_SETTINGS, secrets: { apiToken: TOKEN }, hostId: host.hostId, ...overrides },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return KnowledgeSourceSaved.parse(res.body);
  }

  const countOf = (via: TestHostSocket, type: ServerToHostMessage["type"]): number => via.messages.filter((message) => message.type === type).length;

  /** The next message of a type that arrives after `before` messages of that type (the socket keeps all of them). */
  async function nextRun(via: TestHostSocket, before: number): Promise<RunConnectorMessage> {
    await expect.poll(() => countOf(via, "runConnector"), { timeout: 3000 }).toBeGreaterThan(before);
    const message = via.messages.filter((candidate): candidate is RunConnectorMessage => candidate.type === "runConnector")[before];
    if (message === undefined) {
      throw new Error("unreachable");
    }
    return message;
  }

  /** Starts a sync through the API and returns the message the host receives. */
  async function startSync(sourceId: string, via: TestHostSocket = socket): Promise<{ run: KnowledgeSyncRun; message: RunConnectorMessage }> {
    const before = countOf(via, "runConnector");
    const res = await server.request("POST", `${kb()}/sources/${sourceId}/sync`, { cookie: owner, body: {} });
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    const run = KnowledgeSyncRun.parse(res.body);
    const message = await nextRun(via, before);
    expect(message.runId).toBe(run.id);
    return { run, message };
  }

  function hostHeaders(extra: Record<string, string> = {}): Record<string, string> {
    return { [HOST_ID_HEADER]: host.hostId, authorization: `Bearer ${host.hostToken}`, ...extra };
  }

  async function upload(runId: string, documents: ConnectorDocumentInput[], headers = hostHeaders()): Promise<Response> {
    return fetch(`${server.baseUrl}/api/host/connector-runs/${runId}/documents`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/octet-stream", [UPLOAD_HEADER]: "1" },
      body: JSON.stringify({ documents }),
    });
  }

  async function finish(runId: string, body: Record<string, unknown>): Promise<Response> {
    return fetch(`${server.baseUrl}/api/host/connector-runs/${runId}/finish`, { method: "POST", headers: hostHeaders({ "content-type": "application/json" }), body: JSON.stringify(body) });
  }

  async function runs(sourceId: string): Promise<KnowledgeSyncRun[]> {
    return KnowledgeSyncRunListResponse.parse((await server.request("GET", `${kb()}/sources/${sourceId}/runs`, { cookie: owner })).body).runs;
  }

  async function source(sourceId: string): Promise<ConnectorSource> {
    return ConnectorSource.parse((await server.request("GET", `${kb()}/sources/${sourceId}`, { cookie: owner })).body);
  }

  async function syncWith(sourceId: string, documents: ConnectorDocumentInput[], complete = true): Promise<KnowledgeSyncRun> {
    const { run } = await startSync(sourceId);
    const response = await upload(run.id, documents);
    expect(response.status).toBe(200);
    expect((await finish(run.id, { status: "succeeded", cursor: "c1", seen: documents.length, complete })).status).toBe(204);
    return (await runs(sourceId)).find((candidate) => candidate.id === run.id) ?? run;
  }

  describe("sources", () => {
    it("lists the built-in connectors in order and routes before the :entryId routes", async () => {
      const res = await server.request("GET", `${kb()}/sources`, { cookie: owner });
      expect(res.status).toBe(200);
      const list = KnowledgeSourceListResponse.parse(res.body);
      expect(list.connectors.map((connector) => connector.manifest.id)).toEqual(["confluence", "jira", "website", "obsidian", "mcp", "sharepoint", "notion", "google-drive"]);
      expect(list.sources).toEqual([]);
      expect(list.hosts).toMatchObject([{ id: host.hostId, online: true, supportsConnectors: true, hasRunner: true }]);
      expect(list.agents).toMatchObject([{ handle: "artist" }]);
      expect((await server.request("GET", `${kb()}/documents`, { cookie: owner })).status).toBe(200);
      expect((await server.request("GET", `${kb()}/maintenance`, { cookie: owner })).status).toBe(200);
    });

    it("creates a source, never returns secrets and stores them encrypted", async () => {
      const saved = await createSource();
      expect(saved.webhookToken).toBeNull();
      expect(saved.source).toMatchObject({ connectorId: "jira", connectorName: "Jira", secretKeys: ["apiToken"], hostName: "Laptop", enabled: true, networkMode: "allowlist", webhookEnabled: false });
      expect(saved.source.settings).toEqual({ ...JIRA_SETTINGS, requirementTypes: "Story, Requirement" });
      expect(saved.source.limits).toEqual({ maxDocumentsPerSync: 200, maxExtractionJobsPerDay: 3, maxCharsPerDay: 200000 });
      const everything = JSON.stringify([saved, (await server.request("GET", `${kb()}/sources`, { cookie: owner })).body, (await server.request("GET", `${kb()}/sources/${saved.source.id}`, { cookie: owner })).body]);
      expect(everything).not.toContain(TOKEN);
      const [row] = await server.sql<{ secrets_encrypted: string; settings: unknown }[]>`SELECT secrets_encrypted, settings FROM knowledge_source_configs WHERE id = ${saved.source.id}`;
      expect(row?.secrets_encrypted).not.toContain(TOKEN);
      expect(row?.secrets_encrypted.length).toBeGreaterThan(20);
      expect(JSON.stringify(row?.settings)).not.toContain(TOKEN);
    });

    it("rejects wrong settings, secrets in settings, unknown connectors and foreign hosts or agents", async () => {
      const bad = async (overrides: Record<string, unknown>) => (await server.request("POST", `${kb()}/sources`, { cookie: owner, body: { connectorId: "jira", name: "X", settings: JIRA_SETTINGS, secrets: { apiToken: TOKEN }, ...overrides } })).status;
      expect(await bad({ settings: { ...JIRA_SETTINGS, apiToken: TOKEN }, secrets: {} })).toBe(400);
      expect(await bad({ settings: { baseUrl: "https://acme.atlassian.net" } })).toBe(400);
      expect(await bad({ settings: { ...JIRA_SETTINGS, nope: "1" } })).toBe(400);
      expect(await bad({ secrets: {} })).toBe(400);
      expect(await bad({ secrets: { apiToken: TOKEN, other: "x" } })).toBe(400);
      expect(await bad({ connectorId: "unknown" })).toBe(400);
      expect(await bad({ hostId: randomUUID() })).toBe(400);
      expect(await bad({ extractionAgentId: randomUUID() })).toBe(400);
      expect(await bad({ webhookEnabled: true, connectorId: "website", settings: { urls: "https://a.test" }, secrets: {} })).toBe(400);
      expect(await bad({ schedule: { kind: "interval", minutes: 1 } })).toBe(400);
    });

    it("updates a source: a secret stays unless given, null deletes it, changed settings reset the cursor", async () => {
      const saved = await createSource();
      await server.sql`UPDATE knowledge_source_configs SET cursor = 'abc' WHERE id = ${saved.source.id}`;
      const renamed = KnowledgeSourceSaved.parse((await server.request("PUT", `${kb()}/sources/${saved.source.id}`, { cookie: owner, body: { name: "Stories", limits: { maxDocumentsPerSync: 5 } } })).body);
      expect(renamed.source).toMatchObject({ name: "Stories", secretKeys: ["apiToken"], limits: { maxDocumentsPerSync: 5, maxExtractionJobsPerDay: 3 } });
      expect((await server.sql<{ cursor: string | null }[]>`SELECT cursor FROM knowledge_source_configs WHERE id = ${saved.source.id}`)[0]?.cursor).toBe("abc");
      await server.request("PUT", `${kb()}/sources/${saved.source.id}`, { cookie: owner, body: { settings: { ...JIRA_SETTINGS, jql: "project = Y" } } });
      expect((await server.sql<{ cursor: string | null }[]>`SELECT cursor FROM knowledge_source_configs WHERE id = ${saved.source.id}`)[0]?.cursor).toBeNull();
      // Deleting the required secret is refused; replacing it works.
      expect((await server.request("PUT", `${kb()}/sources/${saved.source.id}`, { cookie: owner, body: { secrets: { apiToken: null } } })).status).toBe(400);
      expect((await server.request("PUT", `${kb()}/sources/${saved.source.id}`, { cookie: owner, body: { secrets: { apiToken: "another-token-5678" } } })).status).toBe(200);
      expect((await server.request("PUT", `${kb()}/sources/${saved.source.id}`, { cookie: owner, body: {} })).status).toBe(400);
      expect((await server.request("DELETE", `${kb()}/sources/${saved.source.id}`, { cookie: owner })).status).toBe(204);
      expect((await server.request("GET", `${kb()}/sources/${saved.source.id}`, { cookie: owner })).status).toBe(404);
    });

    it("lets members read but only owners and admins change", async () => {
      const saved = await createSource();
      const member = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
      expect((await server.request("GET", `${kb()}/sources`, { cookie: member.cookie })).status).toBe(200);
      expect((await server.request("GET", `${kb()}/sources/${saved.source.id}/runs`, { cookie: member.cookie })).status).toBe(200);
      expect((await server.request("POST", `${kb()}/sources`, { cookie: member.cookie, body: { connectorId: "jira", name: "X", settings: JIRA_SETTINGS, secrets: { apiToken: TOKEN } } })).status).toBe(403);
      expect((await server.request("POST", `${kb()}/sources/${saved.source.id}/sync`, { cookie: member.cookie, body: {} })).status).toBe(403);
      expect((await server.request("DELETE", `${kb()}/sources/${saved.source.id}`, { cookie: member.cookie })).status).toBe(403);
    });

    it("does not show a source to another project's URL", async () => {
      const saved = await createSource();
      const other = await createProject(server, owner, workspaceId, "Shop");
      expect((await server.request("GET", `/api/workspaces/${workspaceId}/projects/${other}/knowledge/sources/${saved.source.id}`, { cookie: owner })).status).toBe(404);
    });

    it("lets a host folder be read only from a host the user owns", async () => {
      const body = { connectorId: "obsidian", name: "Vault", settings: { vaultPath: "/home/me/vault" }, secrets: {} };
      expect((await server.request("POST", `${kb()}/sources`, { cookie: owner, body })).status).toBe(400);
      const created = await server.request("POST", `${kb()}/sources`, { cookie: owner, body: { ...body, hostId: host.hostId } });
      expect(created.status).toBe(201);
      const admin = await registerMember(server, owner, workspaceId, "admin", "ada2@example.com");
      expect((await server.request("POST", `${kb()}/sources`, { cookie: admin.cookie, body: { ...body, hostId: host.hostId } })).status).toBe(403);
    });
  });

  describe("sync", () => {
    it("sends the run to the host with secrets and network, takes over documents over HTTP and skips unchanged ones", async () => {
      const saved = await createSource({ extractionAgentId: null, limits: { maxExtractionJobsPerDay: 0 } });
      const { run, message } = await startSync(saved.source.id);
      expect(message).toMatchObject({
        type: "runConnector",
        projectId,
        sourceId: saved.source.id,
        connector: { id: "jira", name: "Jira", package: { origin: "builtin" } },
        mode: "sync",
        settings: { ...JIRA_SETTINGS, requirementTypes: "Story, Requirement" },
        secrets: { apiToken: TOKEN },
        pathKeys: [],
        cursor: null,
        limit: 200,
        network: { mode: "allowlist", allow: ["acme.atlassian.net"] },
      });
      socket.send({ type: "connectorRunStatus", runId: run.id, status: "running" });
      await expect.poll(async () => (await runs(saved.source.id))[0]?.status, { timeout: 2000 }).toBe("running");

      const first = [doc("X-1", "Login", "# Login\n\nUsers log in with e-mail and password."), doc("X-2", "Logout", "Users can log out.")];
      const response = await upload(run.id, first);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ accepted: 2, stop: false });
      expect((await finish(run.id, { status: "succeeded", cursor: "2026-01-01T00:00:00.000Z", seen: 2, complete: true })).status).toBe(204);
      let current = (await runs(saved.source.id))[0];
      expect(current).toMatchObject({ status: "succeeded", seen: 2, created: 2, changed: 0, unchanged: 0, removed: 0, extractionJobId: null, extractionSkipped: "disabled" });
      expect((await server.sql<{ cursor: string | null }[]>`SELECT cursor FROM knowledge_source_configs WHERE id = ${saved.source.id}`)[0]?.cursor).toBe("2026-01-01T00:00:00.000Z");

      // The second run starts from the cursor; an unchanged document is skipped, a changed one counted, a missing one removed.
      const second = await startSync(saved.source.id);
      expect(second.message.cursor).toBe("2026-01-01T00:00:00.000Z");
      await upload(second.run.id, [doc("X-1", "Login", "# Login\n\nUsers log in with e-mail and password."), doc("X-3", "Signup", "New users sign up.")]);
      await finish(second.run.id, { status: "succeeded", cursor: "2026-01-02T00:00:00.000Z", seen: 2, complete: true });
      current = (await runs(saved.source.id))[0];
      expect(current).toMatchObject({ status: "succeeded", created: 1, unchanged: 1, removed: 1 });
      const list = KnowledgeDocumentListResponse.parse((await server.request("GET", `${kb()}/documents?sourceId=${saved.source.id}`, { cookie: owner })).body);
      expect(list.documents.map((entry) => `${entry.externalId}:${entry.state}`).sort()).toEqual(["X-1:new", "X-2:removed", "X-3:new"]);

      // Changed content creates a new version.
      const third = await startSync(saved.source.id);
      await upload(third.run.id, [doc("X-1", "Login", "# Login\n\nUsers log in with a passkey.")]);
      await finish(third.run.id, { status: "succeeded", cursor: "c3", seen: 1, complete: false });
      expect((await runs(saved.source.id))[0]).toMatchObject({ changed: 1, created: 0, removed: 0 });
      const [stored] = await server.sql<{ version: number }[]>`SELECT version FROM knowledge_documents WHERE source_id = ${saved.source.id} AND external_id = 'X-1'`;
      expect(stored?.version).toBe(2);
    });

    it("indexes passages for search and reads documents", async () => {
      const saved = await createSource({ limits: { maxExtractionJobsPerDay: 0 } });
      await syncWith(saved.source.id, [doc("X-1", "Payments", "# Payments\n\nCustomers pay by invoice within thirty days."), doc("X-2", "Shipping", "Parcels leave the warehouse daily.")]);
      const found = KnowledgeDocumentListResponse.parse((await server.request("GET", `${kb()}/documents?q=invoice`, { cookie: owner })).body);
      expect(found.documents.map((entry) => entry.externalId)).toEqual(["X-1"]);
      expect(found.documents[0]?.snippet).toContain("invoice");
      expect(found.total).toBe(1);
      const detail = KnowledgeDocumentDetail.parse((await server.request("GET", `${kb()}/documents/${found.documents[0]?.id ?? ""}`, { cookie: owner })).body);
      expect(detail).toMatchObject({ title: "Payments", chunkCount: 1, sourceName: "Requirements", state: "new" });
      expect(detail.content).toContain("thirty days");
      // Another project does not see the document.
      const other = await createProject(server, owner, workspaceId, "Shop");
      const foreign = KnowledgeDocumentListResponse.parse((await server.request("GET", `/api/workspaces/${workspaceId}/projects/${other}/knowledge/documents?q=invoice`, { cookie: owner })).body);
      expect(foreign.documents).toEqual([]);
      expect((await server.request("GET", `/api/workspaces/${workspaceId}/projects/${other}/knowledge/documents/${detail.id}`, { cookie: owner })).status).toBe(404);
    });

    it("stops at the document limit and does not mark the rest as removed", async () => {
      const saved = await createSource({ limits: { maxDocumentsPerSync: 2, maxExtractionJobsPerDay: 0 } });
      const { run, message } = await startSync(saved.source.id);
      expect(message.limit).toBe(2);
      const response = await upload(run.id, [doc("A", "A", "a"), doc("B", "B", "b"), doc("C", "C", "c")]);
      expect(await response.json()).toEqual({ accepted: 2, stop: true });
      await finish(run.id, { status: "succeeded", cursor: "c", seen: 2, complete: true });
      expect((await runs(saved.source.id))[0]).toMatchObject({ seen: 2, created: 2, truncated: true, removed: 0 });
      expect((await upload(run.id, [doc("D", "D", "d")])).status).toBe(200);
      expect(await server.sql`SELECT 1 FROM knowledge_documents WHERE source_id = ${saved.source.id} AND external_id = 'D'`).toHaveLength(0);
    });

    it("fails a run when the host reports an error and keeps the cursor", async () => {
      const saved = await createSource();
      await server.sql`UPDATE knowledge_source_configs SET cursor = 'keep' WHERE id = ${saved.source.id}`;
      const { run } = await startSync(saved.source.id);
      expect((await finish(run.id, { status: "failed", error: "Jira said 401." })).status).toBe(204);
      expect((await runs(saved.source.id))[0]).toMatchObject({ status: "failed", error: "Jira said 401." });
      expect((await server.sql<{ cursor: string | null }[]>`SELECT cursor FROM knowledge_source_configs WHERE id = ${saved.source.id}`)[0]?.cursor).toBe("keep");
      // A second finish changes nothing.
      await finish(run.id, { status: "succeeded", cursor: "other", complete: true });
      expect((await runs(saved.source.id))[0]).toMatchObject({ status: "failed" });
      const again = await startSync(saved.source.id);
      expect(again.message.cursor).toBe("keep");
    });

    it("refuses a second sync while one runs and cancels runs", async () => {
      const saved = await createSource();
      const { run } = await startSync(saved.source.id);
      expect((await server.request("POST", `${kb()}/sources/${saved.source.id}/sync`, { cookie: owner, body: {} })).status).toBe(409);
      expect((await server.request("POST", `${kb()}/sources/${saved.source.id}/runs/${run.id}/cancel`, { cookie: owner, body: {} })).status).toBe(204);
      expect(await socket.waitFor("cancelConnectorRun")).toMatchObject({ runId: run.id });
      expect((await runs(saved.source.id))[0]).toMatchObject({ status: "cancelled" });
      expect(await (await upload(run.id, [doc("A", "A", "a")])).json()).toEqual({ accepted: 0, stop: true });
    });

    it("authenticates the host upload and only accepts runs of that host", async () => {
      const saved = await createSource();
      const { run } = await startSync(saved.source.id);
      expect((await upload(run.id, [doc("A", "A", "a")], {})).status).toBe(401);
      expect((await upload(run.id, [doc("A", "A", "a")], { [HOST_ID_HEADER]: host.hostId, authorization: "Bearer wrong" })).status).toBe(401);
      const otherHost = await enrollHost(server, owner, workspaceId, "Other");
      const foreign = { [HOST_ID_HEADER]: otherHost.hostId, authorization: `Bearer ${otherHost.hostToken}` };
      expect((await upload(run.id, [doc("A", "A", "a")], foreign)).status).toBe(404);
      expect((await upload(randomUUID(), [doc("A", "A", "a")])).status).toBe(404);
      // A plain JSON body is not accepted for the upload; invalid documents are rejected.
      const json = await fetch(`${server.baseUrl}/api/host/connector-runs/${run.id}/documents`, { method: "POST", headers: hostHeaders({ "content-type": "application/json" }), body: JSON.stringify({ documents: [doc("A", "A", "a")] }) });
      expect(json.status).toBe(400);
      expect((await upload(run.id, [{ externalId: "", title: "", content: "x" }])).status).toBe(400);
    });

    it("accepts large documents over the upload endpoint", async () => {
      const saved = await createSource({ limits: { maxExtractionJobsPerDay: 0 } });
      const big = "Lorem ipsum dolor sit amet. ".repeat(10_000);
      await syncWith(saved.source.id, [doc("BIG", "Big", big)]);
      expect((await server.sql<{ chars: number }[]>`SELECT chars FROM knowledge_documents WHERE external_id = 'BIG'`)[0]?.chars).toBe(big.length);
    });

    it("tells a host that is too old, an offline host and a missing host clearly", async () => {
      const old = await enrollHost(server, owner, workspaceId, "Old");
      const oldSocket = await connectHost(server, old);
      sockets.push(oldSocket);
      const saved = await createSource({ hostId: old.hostId });
      const refused = await server.request("POST", `${kb()}/sources/${saved.source.id}/sync`, { cookie: owner, body: {} });
      expect(refused.status).toBe(400);
      expect(JSON.stringify(refused.body)).toContain("too old");
      oldSocket.close();
      await server.sql`UPDATE hosts SET status = 'offline' WHERE id = ${old.hostId}`;
      const offline = await server.request("POST", `${kb()}/sources/${saved.source.id}/sync`, { cookie: owner, body: {} });
      expect(JSON.stringify(offline.body)).toContain("not online");
      // Without a chosen host the project's online hosts are used: the capable one wins.
      const anyHost = await createSource({ hostId: null, name: "Any" });
      const { message } = await startSync(anyHost.source.id);
      expect(message.sourceId).toBe(anyHost.source.id);
    });

    it("fails a scheduled sync as a run when no host is available and sends queued runs when the host connects", async () => {
      const saved = await createSource({ schedule: { kind: "interval", minutes: 60 } });
      expect(saved.source.nextSyncAt).not.toBeNull();
      socket.close();
      await server.sql`UPDATE hosts SET status = 'offline' WHERE id = ${host.hostId}`;
      await server.sql`UPDATE knowledge_source_configs SET next_sync_at = now() - interval '1 minute' WHERE id = ${saved.source.id}`;
      await server.app.get(ConnectorTicker).run();
      expect((await runs(saved.source.id))[0]).toMatchObject({ trigger: "schedule", status: "failed" });
      expect((await source(saved.source.id)).nextSyncAt).not.toBeNull();

      // A queued run waits for the host and goes out when it connects again.
      const run = await server.sql<{ id: string }[]>`INSERT INTO knowledge_sync_runs (source_id, project_id, trigger, mode, host_id) VALUES (${saved.source.id}, ${projectId}, 'manual', 'sync', ${host.hostId}) RETURNING id`;
      const reconnected = await connectCapable(host);
      expect((await reconnected.waitFor("runConnector")).runId).toBe(run[0]?.id);
    });

    it("fails runs that no host picked up or that ran too long", async () => {
      const saved = await createSource();
      const { run } = await startSync(saved.source.id);
      await server.sql`UPDATE knowledge_sync_runs SET created_at = now() - interval '10 minutes' WHERE id = ${run.id}`;
      await server.app.get(ConnectorSyncService).sweep(new Date());
      expect((await runs(saved.source.id))[0]).toMatchObject({ status: "failed", error: "The host did not pick up the run (it may be offline)." });
    });

    it("tests the connection with one document on the host", async () => {
      const saved = await createSource();
      const before = countOf(socket, "runConnector");
      const pending = server.request("POST", `${kb()}/sources/${saved.source.id}/test`, { cookie: owner, body: {} });
      const message = await nextRun(socket, before);
      expect(message).toMatchObject({ mode: "test", limit: 1, cursor: null });
      // In test mode documents are not stored.
      expect(await (await upload(message.runId, [doc("A", "A", "a")])).json()).toEqual({ accepted: 0, stop: true });
      await finish(message.runId, { status: "succeeded", seen: 1, sampleTitle: "Login" });
      const res = await pending;
      expect(KnowledgeSourceTestResponse.parse(res.body)).toMatchObject({ ok: true, sampleTitle: "Login", error: null });
      expect(await server.sql`SELECT 1 FROM knowledge_documents`).toHaveLength(0);
      expect((await source(saved.source.id)).counters.syncsTotal).toBe(0);

      const beforeFailing = countOf(socket, "runConnector");
      const failing = server.request("POST", `${kb()}/sources/${saved.source.id}/test`, { cookie: owner, body: {} });
      const next = await nextRun(socket, beforeFailing);
      socket.send({ type: "connectorRunStatus", runId: next.runId, status: "failed", error: "Cannot reach acme.atlassian.net." });
      expect(KnowledgeSourceTestResponse.parse((await failing).body)).toMatchObject({ ok: false, error: "Cannot reach acme.atlassian.net." });
    });

    it("builds the path mounts and the open network for the run message", async () => {
      const created = await server.request("POST", `${kb()}/sources`, { cookie: owner, body: { connectorId: "obsidian", name: "Vault", settings: { vaultPath: "/home/me/vault" }, secrets: {}, hostId: host.hostId } });
      const saved = KnowledgeSourceSaved.parse(created.body);
      const { message } = await startSync(saved.source.id);
      expect(message).toMatchObject({ pathKeys: ["vaultPath"], network: { mode: "none" } });
      const open = await createSource({ networkMode: "open", name: "Intranet" });
      await server.sql`UPDATE knowledge_sync_runs SET status = 'cancelled' WHERE source_id = ${saved.source.id}`;
      const next = await startSync(open.source.id);
      expect(next.message.network).toEqual({ mode: "open" });
    });
  });

  describe("webhook", () => {
    it("shows the token once, compares it in constant time and debounces", async () => {
      const saved = await createSource({ connectorId: "confluence", name: "Wiki", settings: { baseUrl: "https://acme.atlassian.net/wiki", email: "a@b.c", spaceKeys: "DOC" }, secrets: { apiToken: TOKEN }, webhookEnabled: true });
      const token = saved.webhookToken;
      expect(token).toMatch(/^ow_/);
      expect(saved.source).toMatchObject({ webhookEnabled: true, webhookPath: `/api/knowledge/sources/${saved.source.id}/webhook` });
      expect(JSON.stringify((await server.request("GET", `${kb()}/sources/${saved.source.id}`, { cookie: owner })).body)).not.toContain(token ?? "?");
      const [row] = await server.sql<{ webhook_token_hash: string }[]>`SELECT webhook_token_hash FROM knowledge_source_configs WHERE id = ${saved.source.id}`;
      expect(row?.webhook_token_hash).not.toContain(token ?? "?");
      const path = saved.source.webhookPath;
      const call = (headers: Record<string, string>, query = "") => fetch(`${server.baseUrl}${path}${query}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: "{}" });

      expect((await call({})).status).toBe(401);
      expect((await call({ [WEBHOOK_TOKEN_HEADER]: "ow_wrong" })).status).toBe(401);
      expect((await call({}, "?token=ow_wrong")).status).toBe(401);
      expect((await fetch(`${server.baseUrl}/api/knowledge/sources/${randomUUID()}/webhook`, { method: "POST", headers: { [WEBHOOK_TOKEN_HEADER]: token ?? "" } })).status).toBe(401);

      const before = countOf(socket, "runConnector");
      const started = await call({ [WEBHOOK_TOKEN_HEADER]: token ?? "" });
      expect(started.status).toBe(202);
      const startedBody = KnowledgeWebhookResponse.parse(await started.json());
      expect(startedBody.status).toBe("started");
      expect((await nextRun(socket, before)).runId).toBe(startedBody.runId);
      const debounced = KnowledgeWebhookResponse.parse(await (await call({}, `?token=${token ?? ""}`)).json());
      expect(debounced).toEqual({ status: "debounced", runId: null });
      // The debounced call is remembered: a sync is due after the debounce time.
      expect((await source(saved.source.id)).nextSyncAt).not.toBeNull();
      expect((await runs(saved.source.id)).filter((run) => run.trigger === "webhook")).toHaveLength(1);

      // A new token invalidates the old one; switching the webhook off stops it.
      const renewed = KnowledgeSourceSaved.parse((await server.request("POST", `${kb()}/sources/${saved.source.id}/webhook-token`, { cookie: owner, body: {} })).body);
      expect(renewed.webhookToken).not.toBe(token);
      expect((await call({ [WEBHOOK_TOKEN_HEADER]: token ?? "" })).status).toBe(401);
      await server.request("PUT", `${kb()}/sources/${saved.source.id}`, { cookie: owner, body: { webhookEnabled: false } });
      expect((await call({ [WEBHOOK_TOKEN_HEADER]: renewed.webhookToken ?? "" })).status).toBe(401);
    });
  });

  describe("extraction and the cost brake", () => {
    async function jobsOf(): Promise<{ id: string; instruction: string; number: number }[]> {
      return server.sql<{ id: string; instruction: string; number: number }[]>`SELECT id, instruction, number FROM jobs WHERE project_id = ${projectId} ORDER BY number`;
    }

    it("starts one extraction job for new documents and counts it", async () => {
      const saved = await createSource();
      const run = await syncWith(saved.source.id, [doc("X-1", "Login", "Users log in."), doc("X-2", "Logout", "Users log out.", { metadata: { requirementHint: true } })]);
      expect(run).toMatchObject({ status: "succeeded", extractionSkipped: null });
      expect(run.extractionJobId).not.toBeNull();
      const [job] = await jobsOf();
      expect(job?.id).toBe(run.extractionJobId);
      expect(job?.instruction).toContain("Login");
      expect(job?.instruction).toContain("Logout");
      expect(job?.instruction).toContain("looks like a requirement");
      expect(job?.instruction).toContain("knowledge_document_read");
      const view = await source(saved.source.id);
      expect(view.counters).toMatchObject({ extractionJobsToday: 1, extractionJobsTotal: 1, syncsTotal: 1, documents: 2, pendingExtraction: 0 });
      expect(view.counters.charsToday).toBe("Users log in.".length + "Users log out.".length);
      expect(KnowledgeDocumentListResponse.parse((await server.request("GET", `${kb()}/documents?state=extracted`, { cookie: owner })).body).total).toBe(2);
      // Unchanged documents start no further job.
      const again = await syncWith(saved.source.id, [doc("X-1", "Login", "Users log in."), doc("X-2", "Logout", "Users log out.", { metadata: { requirementHint: true } })]);
      expect(again).toMatchObject({ unchanged: 2, extractionJobId: null, extractionSkipped: null });
      expect(await jobsOf()).toHaveLength(1);
    });

    it("stops at the daily job limit and the character budget, then continues on the next day", async () => {
      const saved = await createSource({ limits: { maxExtractionJobsPerDay: 1 } });
      await syncWith(saved.source.id, [doc("A", "A", "alpha")]);
      const limited = await syncWith(saved.source.id, [doc("B", "B", "beta")]);
      expect(limited).toMatchObject({ extractionJobId: null, extractionSkipped: "job_limit" });
      expect((await source(saved.source.id)).counters).toMatchObject({ extractionJobsToday: 1, pendingExtraction: 1 });
      expect(await jobsOf()).toHaveLength(1);

      // The next day the waiting document is extracted by the ticker, without a new sync.
      await server.sql`UPDATE knowledge_source_configs SET counter_day = '2000-01-01' WHERE id = ${saved.source.id}`;
      await server.sql`UPDATE knowledge_documents SET extracted_at = now() - interval '2 hours' WHERE source_id = ${saved.source.id}`;
      await server.app.get(ConnectorTicker).run();
      expect(await jobsOf()).toHaveLength(2);
      expect((await source(saved.source.id)).counters).toMatchObject({ extractionJobsToday: 1, pendingExtraction: 0 });

      const budget = await createSource({ name: "Small budget", limits: { maxCharsPerDay: 10 } });
      const skipped = await syncWith(budget.source.id, [doc("C", "C", "x".repeat(50))]);
      expect(skipped).toMatchObject({ extractionJobId: null, extractionSkipped: "char_budget" });
    });

    it("extracts again when the document changes and when a job failed", async () => {
      const saved = await createSource();
      const first = await syncWith(saved.source.id, [doc("A", "A", "alpha")]);
      await syncWith(saved.source.id, [doc("A", "A", "alpha, changed")]);
      expect(await jobsOf()).toHaveLength(2);
      await server.sql`UPDATE jobs SET status = 'failed' WHERE id = ${first.extractionJobId ?? randomUUID()}`;
      // The first job failed, but its document was extracted again by the second one: nothing is pending.
      expect((await source(saved.source.id)).counters.pendingExtraction).toBe(0);
      const [second] = (await jobsOf()).slice(1);
      await server.sql`UPDATE jobs SET status = 'failed' WHERE id = ${second?.id ?? randomUUID()}`;
      expect((await source(saved.source.id)).counters.pendingExtraction).toBe(1);
    });

    it("lets the chosen agent run the job and serves the documents to it; proposals cite the document", async () => {
      const saved = await createSource();
      const agents = (await server.request("GET", `${kb()}/sources`, { cookie: owner })).body;
      const agentId = KnowledgeSourceListResponse.parse(agents).agents[0]?.id ?? "";
      await server.request("PUT", `${kb()}/sources/${saved.source.id}`, { cookie: owner, body: { extractionAgentId: agentId } });
      const run = await syncWith(saved.source.id, [doc("X-1", "Login", "Users log in with e-mail. ".repeat(1000), { metadata: { requirementHint: true, labels: ["auth"], links: [{ kind: "issue", target: "X-2" }] } })]);
      const assigned = await socket.waitFor("assignJob");
      const jobId = assigned.jobId;
      expect(jobId).toBe(run.extractionJobId);
      socket.send({ type: "jobStatus", jobId, status: "running" });
      await expect.poll(async () => (await server.sql<{ status: string }[]>`SELECT status FROM jobs WHERE id = ${jobId}`)[0]?.status, { timeout: 2000 }).toBe("running");

      const call = async (tool: AgentToolCall): Promise<AgentOutcome> => {
        const requestId = randomUUID();
        socket.send({ type: "agentRequest", jobId, requestId, call: tool });
        const find = () => socket.messages.filter((message): message is AgentResponseMessage => message.type === "agentResponse").find((message) => message.requestId === requestId);
        await expect.poll(() => find() !== undefined, { timeout: 3000 }).toBe(true);
        const found = find();
        if (found === undefined) {
          throw new Error("no answer");
        }
        return found.outcome;
      };

      const listed = await call({ tool: "knowledge_documents", input: { limit: 30 } });
      expect(listed).toMatchObject({ ok: true, result: { tool: "knowledge_documents", documents: [{ externalId: "X-1", title: "Login", state: "extracted", requirementHint: true }] } });
      const documentId = listed.ok && listed.result.tool === "knowledge_documents" ? (listed.result.documents[0]?.id ?? "") : "";
      const read = await call({ tool: "knowledge_document_read", input: { id: documentId, offset: 0 } });
      expect(read).toMatchObject({ ok: true, result: { tool: "knowledge_document_read", ref: `${saved.source.id}:X-1`, totalChars: 26_000, nextOffset: 20_000, labels: ["auth"], requirementHint: true, links: [{ kind: "issue", target: "X-2" }] } });
      const rest = await call({ tool: "knowledge_document_read", input: { id: documentId, offset: 20_000 } });
      expect(rest).toMatchObject({ ok: true, result: { nextOffset: null } });
      expect(await call({ tool: "knowledge_document_read", input: { id: randomUUID(), offset: 0 } })).toMatchObject({ ok: false });
      // Since: documents changed after a time, whatever the job.
      expect(await call({ tool: "knowledge_documents", input: { since: "2000-01-01T00:00:00.000Z", limit: 30 } })).toMatchObject({ ok: true, result: { documents: [{ externalId: "X-1" }] } });

      // A proposal citing the document: a proposal by default (documents are not a trusted source), the URL comes from the document.
      const ref = `${saved.source.id}:X-1`;
      const proposed = await call({ tool: "knowledge_propose", input: { kind: "requirement", title: "Users log in with e-mail", body: "Login uses the e-mail address.", sourceKind: "document", sourceRef: ref } });
      expect(proposed).toMatchObject({ ok: true, result: { status: "proposed", created: true } });
      const entryId = proposed.ok && proposed.result.tool === "knowledge_propose" ? proposed.result.id : "";
      const detail = KnowledgeEntryDetail.parse((await server.request("GET", `${kb()}/${entryId}`, { cookie: owner })).body);
      expect(detail.sources).toMatchObject([{ kind: "document", ref, url: "https://acme.atlassian.net/browse/X-1" }]);
      expect(await call({ tool: "knowledge_propose", input: { kind: "fact", title: "Bogus", body: "x", sourceKind: "document", sourceRef: `${saved.source.id}:NOPE` } })).toMatchObject({ ok: false });
      expect(await call({ tool: "knowledge_propose", input: { kind: "fact", title: "Bogus2", body: "x", sourceKind: "document" } })).toMatchObject({ ok: false });
      // A project that trusts documents approves at once.
      await server.request("PUT", `${kb()}/settings`, { cookie: owner, body: { trustedSources: ["document"] } });
      expect(await call({ tool: "knowledge_propose", input: { kind: "rule", title: "Passwords need 12 characters", body: "Policy.", sourceKind: "document", sourceRef: ref } })).toMatchObject({ ok: true, result: { status: "approved" } });
    });

    it("does not give a job another project's documents", async () => {
      const saved = await createSource();
      await syncWith(saved.source.id, [doc("X-1", "Login", "Users log in.")]);
      const other = await createProject(server, owner, workspaceId, "Shop");
      const detail = KnowledgeDocumentListResponse.parse((await server.request("GET", `${kb()}/documents`, { cookie: owner })).body);
      expect(detail.documents).toHaveLength(1);
      expect(KnowledgeDocumentListResponse.parse((await server.request("GET", `/api/workspaces/${workspaceId}/projects/${other}/knowledge/documents`, { cookie: owner })).body).documents).toEqual([]);
    });
  });

  describe("maintenance", () => {
    async function approvedEntryFromDocument(documentRef: string): Promise<string> {
      const res = await server.request("POST", kb(), { cookie: owner, body: { kind: "requirement", title: "Users log in with e-mail", body: "Login uses e-mail.", sources: [{ kind: "document", ref: documentRef }] } });
      expect(res.status).toBe(201);
      const entry = KnowledgeEntryDetail.parse(res.body);
      expect(entry.status).toBe("approved");
      return entry.id;
    }

    it("is off by default, can be switched on and runs only when something changed", async () => {
      expect(KnowledgeMaintenanceSettings.parse((await server.request("GET", `${kb()}/maintenance`, { cookie: owner })).body)).toMatchObject({ enabled: false, intervalDays: 7, lastRunAt: null, flaggedCount: 0 });
      const updated = KnowledgeMaintenanceSettings.parse((await server.request("PUT", `${kb()}/maintenance`, { cookie: owner, body: { enabled: true, intervalDays: 14 } })).body);
      expect(updated).toMatchObject({ enabled: true, intervalDays: 14 });
      expect((await server.request("PUT", `${kb()}/maintenance`, { cookie: owner, body: {} })).status).toBe(400);
      expect((await server.request("PUT", `${kb()}/maintenance`, { cookie: owner, body: { intervalDays: 0 } })).status).toBe(400);

      // Nothing to check: no job, no cost.
      const none = KnowledgeMaintenanceRunResponse.parse((await server.request("POST", `${kb()}/maintenance/run`, { cookie: owner, body: {} })).body);
      expect(none).toEqual({ jobId: null, jobNumber: null, candidates: 0 });

      const saved = await createSource({ limits: { maxExtractionJobsPerDay: 0 } });
      await syncWith(saved.source.id, [doc("X-1", "Login", "Users log in with e-mail.")]);
      const entryId = await approvedEntryFromDocument(`${saved.source.id}:X-1`);
      expect(KnowledgeMaintenanceRunResponse.parse((await server.request("POST", `${kb()}/maintenance/run`, { cookie: owner, body: {} })).body).candidates).toBe(0);

      // The document changes after the entry: the entry is a candidate; the job gets its ID and the instructions.
      await syncWith(saved.source.id, [doc("X-1", "Login", "Users log in with a passkey.")]);
      const run = KnowledgeMaintenanceRunResponse.parse((await server.request("POST", `${kb()}/maintenance/run`, { cookie: owner, body: {} })).body);
      expect(run).toMatchObject({ candidates: 1, jobNumber: 1 });
      const [job] = await server.sql<{ instruction: string }[]>`SELECT instruction FROM jobs WHERE id = ${run.jobId ?? randomUUID()}`;
      expect(job?.instruction).toContain(entryId);
      expect(job?.instruction).toContain("knowledge_flag");
      // Checked once: not a candidate again until its sources change.
      expect(KnowledgeMaintenanceRunResponse.parse((await server.request("POST", `${kb()}/maintenance/run`, { cookie: owner, body: {} })).body).candidates).toBe(0);
      expect(KnowledgeMaintenanceSettings.parse((await server.request("GET", `${kb()}/maintenance`, { cookie: owner })).body)).toMatchObject({ lastJobNumber: null });
    });

    it("lets the job flag an outdated entry and link its replacement", async () => {
      const saved = await createSource({ limits: { maxExtractionJobsPerDay: 0 } });
      await syncWith(saved.source.id, [doc("X-1", "Login", "Users log in with e-mail.")]);
      const entryId = await approvedEntryFromDocument(`${saved.source.id}:X-1`);
      await syncWith(saved.source.id, [doc("X-1", "Login", "Users log in with a passkey.")]);
      const run = KnowledgeMaintenanceRunResponse.parse((await server.request("POST", `${kb()}/maintenance/run`, { cookie: owner, body: {} })).body);
      const assigned = await socket.waitFor("assignJob");
      expect(assigned.jobId).toBe(run.jobId);
      const jobId = assigned.jobId;
      socket.send({ type: "jobStatus", jobId, status: "running" });
      await expect.poll(async () => (await server.sql<{ status: string }[]>`SELECT status FROM jobs WHERE id = ${jobId}`)[0]?.status, { timeout: 2000 }).toBe("running");
      const call = async (tool: AgentToolCall): Promise<AgentOutcome> => {
        const requestId = randomUUID();
        socket.send({ type: "agentRequest", jobId, requestId, call: tool });
        const find = () => socket.messages.filter((message): message is AgentResponseMessage => message.type === "agentResponse").find((message) => message.requestId === requestId);
        await expect.poll(() => find() !== undefined, { timeout: 3000 }).toBe(true);
        const found = find();
        if (found === undefined) {
          throw new Error("no answer");
        }
        return found.outcome;
      };
      const replacement = await call({ tool: "knowledge_propose", input: { kind: "requirement", title: "Users log in with a passkey", body: "Login uses a passkey.", sourceKind: "document", sourceRef: `${saved.source.id}:X-1`, supersedes: entryId } });
      expect(replacement).toMatchObject({ ok: true, result: { status: "proposed", created: true } });
      const replacementId = replacement.ok && replacement.result.tool === "knowledge_propose" ? replacement.result.id : "";
      expect(await call({ tool: "knowledge_propose", input: { kind: "fact", title: "Bad supersede", body: "x", sourceKind: "job", supersedes: randomUUID() } })).toMatchObject({ ok: false });
      expect(await call({ tool: "knowledge_flag", input: { entryId, reason: "The document now says passkey.", replacementId } })).toMatchObject({ ok: true, result: { tool: "knowledge_flag", flagged: true, linkedReplacement: true } });
      expect(await call({ tool: "knowledge_flag", input: { entryId: randomUUID(), reason: "x" } })).toMatchObject({ ok: false });

      const flagged = KnowledgeEntryDetail.parse((await server.request("GET", `${kb()}/${entryId}`, { cookie: owner })).body);
      expect(flagged).toMatchObject({ status: "approved", flaggedReason: "The document now says passkey." });
      expect(flagged.flaggedAt).not.toBeNull();
      expect(flagged.edgesIn).toMatchObject([{ kind: "supersedes", entryId: replacementId }]);
      expect(flagged.history.map((entry) => entry.action)).toContain("flagged");
      expect(KnowledgeMaintenanceSettings.parse((await server.request("GET", `${kb()}/maintenance`, { cookie: owner })).body).flaggedCount).toBe(1);
      // An edit by a human clears the flag.
      await server.request("PUT", `${kb()}/${entryId}`, { cookie: owner, body: { body: "Login uses e-mail or a passkey." } });
      expect(KnowledgeEntryDetail.parse((await server.request("GET", `${kb()}/${entryId}`, { cookie: owner })).body)).toMatchObject({ flaggedReason: null, flaggedAt: null });
    });

    it("starts the maintenance of a due project from the ticker", async () => {
      await server.request("PUT", `${kb()}/maintenance`, { cookie: owner, body: { enabled: true } });
      const saved = await createSource({ limits: { maxExtractionJobsPerDay: 0 } });
      await syncWith(saved.source.id, [doc("X-1", "Login", "a")]);
      await approvedEntryFromDocument(`${saved.source.id}:X-1`);
      await syncWith(saved.source.id, [doc("X-1", "Login", "b")]);
      await server.app.get(ConnectorTicker).run();
      const settings = KnowledgeMaintenanceSettings.parse((await server.request("GET", `${kb()}/maintenance`, { cookie: owner })).body);
      expect(settings.lastRunAt).not.toBeNull();
      expect(settings.lastJobId).not.toBeNull();
      // Not due again right away.
      await server.app.get(ConnectorTicker).run();
      expect(await server.sql`SELECT 1 FROM jobs WHERE project_id = ${projectId}`).toHaveLength(1);
    });
  });

  describe("board link", () => {
    async function boardOps(ops: unknown[]) {
      return server.request("POST", `/api/workspaces/${workspaceId}/projects/${projectId}/board/ops`, { cookie: owner, body: { ops } });
    }

    it("saves a note as knowledge with the board element as its source", async () => {
      const board = await server.request("GET", `/api/workspaces/${workspaceId}/projects/${projectId}/board`, { cookie: owner });
      const boardId = BoardResponse.parse(board.body).board.id;
      const noteId = randomUUID();
      const created = await boardOps([
        { op: "create", id: noteId, element: { kind: "note", x: 0, y: 0, w: 200, h: 160, text: "Players may skip the intro.", color: "#FFF3BF" } },
        { op: "create", id: randomUUID(), element: { kind: "comment", x: 5, y: 5, text: "?" } },
      ]);
      expect(created.status).toBe(200);
      const elements = BoardOpsResponse.parse(created.body).elements;
      const commentId = elements.find((element) => element.data.kind === "comment")?.id ?? "";
      const res = await server.request("POST", `${kb()}/from-board-element`, { cookie: owner, body: { boardId, elementId: noteId, kind: "rule" } });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      const entry = KnowledgeEntryDetail.parse(res.body);
      expect(entry).toMatchObject({ kind: "rule", status: "approved", title: "Players may skip the intro.", body: "Players may skip the intro." });
      expect(entry.sources).toMatchObject([{ kind: "board", ref: `${boardId}:${noteId}` }]);
      expect((await server.request("POST", `${kb()}/from-board-element`, { cookie: owner, body: { boardId, elementId: commentId } })).status).toBe(400);
      expect((await server.request("POST", `${kb()}/from-board-element`, { cookie: owner, body: { boardId, elementId: randomUUID() } })).status).toBe(404);
      // A member without review rights proposes.
      const member = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
      const proposed = KnowledgeEntryDetail.parse((await server.request("POST", `${kb()}/from-board-element`, { cookie: member.cookie, body: { boardId, elementId: noteId, title: "Skip intro" } })).body);
      expect(proposed).toMatchObject({ status: "proposed", title: "Skip intro" });
    });

    it("puts a knowledge entry on the board as an element and keeps its title", async () => {
      const entry = KnowledgeEntryDetail.parse((await server.request("POST", kb(), { cookie: owner, body: { kind: "decision", title: "Use Postgres", body: "Because." } })).body);
      const created = await boardOps([{ op: "create", element: { kind: "knowledge", x: 10, y: 10, entryId: entry.id } }]);
      expect(created.status, JSON.stringify(created.body)).toBe(200);
      expect(BoardOpsResponse.parse(created.body).elements[0]?.data).toMatchObject({ kind: "knowledge", entryId: entry.id, entryKind: "decision", title: "Use Postgres", w: 260, h: 84 });
      expect((await boardOps([{ op: "create", element: { kind: "knowledge", x: 0, y: 0, entryId: randomUUID() } }])).status).toBe(400);
      const other = await createProject(server, owner, workspaceId, "Shop");
      const foreign = KnowledgeEntryDetail.parse((await server.request("POST", `/api/workspaces/${workspaceId}/projects/${other}/knowledge`, { cookie: owner, body: { kind: "fact", title: "Secret of the shop", body: "x" } })).body);
      expect((await boardOps([{ op: "create", element: { kind: "knowledge", x: 0, y: 0, entryId: foreign.id } }])).status).toBe(400);
    });
  });

  describe("approving external connectors (instance admins)", () => {
    const manifest = { id: "linear", name: "Linear", version: "1.2.3", description: "Linear issues", capabilities: ["list", "changesSince"], settings: [{ key: "workspace", label: "Workspace", kind: "text", required: true }, { key: "apiKey", label: "API key", kind: "text", secret: true, required: true }], network: { hosts: ["api.linear.app"] } };
    const integrity = `sha512-${"A".repeat(86)}==`;

    it("only instance admins list, approve and revoke; built-in IDs and ranges are refused", async () => {
      const member = await registerMember(server, owner, workspaceId, "admin", "ada2@example.com");
      expect((await server.request("GET", "/api/knowledge/connectors", { cookie: member.cookie })).status).toBe(403);
      expect((await server.request("POST", "/api/knowledge/connectors/approve", { cookie: member.cookie, body: { origin: "npm", spec: "orca-linear", version: "1.2.3", integrity, manifest } })).status).toBe(403);
      const listed = ConnectorListResponse.parse((await server.request("GET", "/api/knowledge/connectors", { cookie: owner })).body);
      expect(listed.connectors.map((connector) => connector.origin)).toEqual(Array.from({ length: 8 }, () => "builtin"));
      expect((await server.request("POST", "/api/knowledge/connectors/approve", { cookie: owner, body: { origin: "npm", spec: "orca-linear", version: "^1.2.3", integrity, manifest } })).status).toBe(400);
      expect((await server.request("POST", "/api/knowledge/connectors/approve", { cookie: owner, body: { origin: "npm", spec: "orca-jira", version: "1.2.3", integrity, manifest: { ...manifest, id: "jira" } } })).status).toBe(409);
      expect((await server.request("POST", "/api/knowledge/connectors/approve", { cookie: owner, body: { origin: "github", spec: "acme/linear", version: "main", integrity, manifest } })).status).toBe(400);
      expect((await server.request("DELETE", "/api/knowledge/connectors/jira", { cookie: owner })).status).toBe(400);
    });

    it("approves with the integrity from the request or the registry and records who approved it; sources run with the pinned package", async () => {
      const approved = ConnectorInfo.parse((await server.request("POST", "/api/knowledge/connectors/approve", { cookie: owner, body: { origin: "npm", spec: "orca-linear", version: "1.2.3", integrity, manifest } })).body);
      expect(approved).toMatchObject({ origin: "npm", spec: "orca-linear", version: "1.2.3", integrity, approvedByName: "Ada Admin" });
      expect(approved.approvedAt).not.toBeNull();

      const registry = server.app.get(ConnectorRegistryService);
      const calls: string[] = [];
      registry.fetchImpl = (input) => {
        calls.push(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
        return Promise.resolve(new Response(JSON.stringify({ dist: { integrity } }), { status: 200 }));
      };
      const second = ConnectorInfo.parse((await server.request("POST", "/api/knowledge/connectors/approve", { cookie: owner, body: { origin: "npm", spec: "@acme/orca-linear", version: "2.0.0", manifest: { ...manifest, id: "linear2", version: "2.0.0" } } })).body);
      expect(second).toMatchObject({ spec: "@acme/orca-linear", integrity });
      expect(calls).toEqual(["https://registry.npmjs.org/@acme%2forca-linear/2.0.0"]);
      registry.fetchImpl = fetch;

      const saved = await createSource({ connectorId: "linear", name: "Linear", settings: { workspace: "acme" }, secrets: { apiKey: "lin_api_key_1234" } });
      const { message } = await startSync(saved.source.id);
      expect(message.connector).toMatchObject({ id: "linear", version: "1.2.3", package: { origin: "npm", spec: "orca-linear", version: "1.2.3", integrity } });
      expect(message.network).toEqual({ mode: "allowlist", allow: ["api.linear.app", "registry.npmjs.org"] });

      // Revoked: no new source, the existing one fails with a clear message.
      expect((await server.request("DELETE", "/api/knowledge/connectors/linear", { cookie: owner })).status).toBe(204);
      expect((await server.request("DELETE", "/api/knowledge/connectors/linear", { cookie: owner })).status).toBe(404);
      await server.sql`UPDATE knowledge_sync_runs SET status = 'cancelled' WHERE source_id = ${saved.source.id}`;
      const refused = await server.request("POST", `${kb()}/sources/${saved.source.id}/sync`, { cookie: owner, body: {} });
      expect(refused.status).toBe(400);
      expect(JSON.stringify(refused.body)).toContain("not available");
      expect((await server.request("POST", `${kb()}/sources`, { cookie: owner, body: { connectorId: "linear", name: "Again", settings: { workspace: "acme" }, secrets: { apiKey: "lin_api_key_1234" } } })).status).toBe(400);
      expect(ConnectorListResponse.parse((await server.request("GET", "/api/knowledge/connectors", { cookie: owner })).body).connectors.map((connector) => connector.manifest.id)).not.toContain("linear");
    });
  });
});
