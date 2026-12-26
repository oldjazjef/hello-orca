import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AssignJobMessage, HarnessResponse, HOST_ID_HEADER, Job, NETWORK_DEFAULT_ALLOW, ProjectDetail } from "@orca/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { connectHost, enrollHost, type EnrolledHost, type TestHostSocket } from "./host-client.js";
import { databaseUrl, registerMember, setupAdmin, startServer, type TestServer } from "./helpers.js";
import { agentBody, createProject, createTemplate, instantiate, postMessage, startRunningRunner, teamBody } from "./work-helpers.js";

process.env["ORCA_LOGIN_RATE_LIMIT"] = "1000";
const dataDir = mkdtempSync(join(tmpdir(), "orca-harness-"));
process.env["ORCA_DATA_DIR"] = dataDir;

describe.skipIf(databaseUrl === undefined)("Harness as a plugin system (with Postgres)", () => {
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
    rmSync(dataDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    for (const open of sockets.splice(0)) {
      open.close();
    }
    await server.truncate();
    ({ cookie: owner, workspaceId } = await setupAdmin(server));
    projectId = await createProject(server, owner, workspaceId);
  });

  const harnessPath = (id = "") => `/api/workspaces/${workspaceId}/projects/${projectId}/harness${id === "" ? "" : `/${id}`}`;

  async function harness(): Promise<HarnessResponse> {
    const res = await server.request("GET", harnessPath(), { cookie: owner });
    expect(res.status).toBe(200);
    return HarnessResponse.parse(res.body);
  }

  async function update(id: string, body: Record<string, unknown>, cookie = owner) {
    return server.request("PUT", harnessPath(id), { cookie, body });
  }

  describe("Settings", () => {
    it("returns all plugins with the defaults: Files, Board, Browser, verify loop, Session, Costs, Network and Limits on, the rest off", async () => {
      const response = await harness();
      expect(response.plugins.map((plugin) => plugin.id)).toEqual(["scratchpad", "board", "browser", "mcp-servers", "environment", "verify", "session", "economy", "memory", "usage", "network", "limits", "sandbox"]);
      const defaults = ["board", "browser", "economy", "limits", "network", "scratchpad", "session", "usage", "verify"];
      expect(response.enabled.sort()).toEqual(defaults);
      const detail = ProjectDetail.parse((await server.request("GET", `/api/workspaces/${workspaceId}/projects/${projectId}`, { cookie: owner })).body);
      expect(detail.plugins.sort()).toEqual(defaults);
    });

    it("switches a plugin off and on again; the Files data stays", async () => {
      expect((await update("scratchpad", { enabled: false })).status).toBe(200);
      expect((await harness()).enabled).not.toContain("scratchpad");
      expect((await update("scratchpad", { enabled: true })).status).toBe(200);
      expect((await harness()).enabled).toContain("scratchpad");
      const audit = await server.sql<{ action: string }[]>`SELECT action FROM audit_log WHERE action = 'harness.changed'`;
      expect(audit).toHaveLength(2);
    });

    it("checks the configuration with the plugin's schema", async () => {
      expect((await update("sandbox", { enabled: true, config: { cpus: 0.01 } })).status).toBe(400);
      expect((await update("verify", { config: { command: "pnpm test", maxRepairRounds: 9 } })).status).toBe(400);
      expect((await update("environment", { enabled: true, config: { variables: [{ name: "PATH", value: "x" }] } })).status).toBe(400);
      expect((await update("mcp-servers", { enabled: true, config: { servers: [{ name: "orca", command: "x" }] } })).status).toBe(400);
      expect((await update("does-not-exist", { enabled: true })).status).toBe(400);
      expect((await update("network", { config: { allow: ["http://example.com"] } })).status).toBe(400);
      expect((await update("network", { config: { allow: ["169.254.169.254"] } })).status).toBe(400);
      expect((await update("network", { config: { allow: ["Example.com"] } })).status).toBe(400);
    });

    it("lets only owners and admins change, members read", async () => {
      const member = await registerMember(server, owner, workspaceId, "member", "member@example.com");
      expect((await server.request("GET", harnessPath(), { cookie: member.cookie })).status).toBe(200);
      expect((await update("scratchpad", { enabled: false }, member.cookie)).status).toBe(403);
    });

    it("never returns secrets and keeps them on an empty value", async () => {
      const saved = await update("environment", {
        enabled: true,
        config: { variables: [{ name: "STRIPE_KEY", value: "sk_test_secret", secret: true }, { name: "API_URL", value: "https://example.com", secret: false }] },
      });
      expect(saved.status).toBe(200);
      expect(JSON.stringify(saved.body)).not.toContain("sk_test_secret");
      const environment = (await harness()).plugins.find((plugin) => plugin.id === "environment");
      expect(environment?.config).toEqual({ variables: [{ name: "STRIPE_KEY", value: "", secret: true }, { name: "API_URL", value: "https://example.com", secret: false }] });

      // An empty value keeps the stored secret.
      expect((await update("environment", { config: { variables: [{ name: "STRIPE_KEY", value: "", secret: true }] } })).status).toBe(200);
      const [row] = await server.sql<{ config: { variables: { value: string }[] } }[]>`SELECT config FROM project_harness_plugins WHERE plugin_id = 'environment'`;
      expect(row?.config.variables[0]?.value).toMatch(/^enc:v1:/);
      // A new secret without a value is an error.
      expect((await update("environment", { config: { variables: [{ name: "NEU", value: "", secret: true }] } })).status).toBe(400);
    });
  });

  describe("Jobs and hosts", () => {
    let host: EnrolledHost;
    let socket: TestHostSocket;
    let jobId: string;

    beforeEach(async () => {
      const template = await createTemplate(server, owner, workspaceId, teamBody({ agents: [agentBody("dev")] }));
      await instantiate(server, owner, workspaceId, projectId, template.id);
      host = await enrollHost(server, owner, workspaceId, "Laptop");
      socket = await connectHost(server, host);
      sockets.push(socket);
      await startRunningRunner(server, owner, workspaceId, projectId, host.hostId, socket);
    });

    async function startJob(): Promise<AssignJobMessage> {
      const before = socket.messages.filter((message) => message.type === "assignJob").length;
      const message = await postMessage(server, owner, workspaceId, projectId, "@dev build the feature");
      jobId = String(message.jobId);
      await expect.poll(() => socket.messages.filter((entry) => entry.type === "assignJob").length, { timeout: 3000 }).toBeGreaterThan(before);
      const assigns = socket.messages.filter((entry): entry is AssignJobMessage => entry.type === "assignJob");
      const last = assigns.at(-1);
      if (last === undefined) {
        throw new Error("no assignJob");
      }
      return last;
    }

    it("stores secrets encrypted in the database and reads them back for the job", async () => {
      await update("environment", { enabled: true, config: { variables: [{ name: "TOKEN", value: "abcd1234-plaintext", secret: true }, { name: "REGION", value: "CH", secret: false }] } });
      const rows = await server.sql`select config::text as text from project_harness_plugins where plugin_id = 'environment'`;
      const text = String(rows[0]?.["text"]);
      expect(text).not.toContain("abcd1234-plaintext");
      expect(text).toContain("enc:v1:");
      expect(text).toContain("CH");
      const assign = await startJob();
      expect(assign.harness?.env).toContainEqual({ name: "TOKEN", value: "abcd1234-plaintext", secret: true });
    });

    it("masks fixed environment values of custom MCP servers for everyone, keeps them on saving and gives them to the job", async () => {
      const server1 = { name: "sentry", command: "npx", args: ["-y", "x"], env: { SENTRY_AUTH_TOKEN: "sntrys_plaintext_123", REGION: "${REGION}" } };
      await update("mcp-servers", { enabled: true, config: { servers: [server1] } });
      const rows = await server.sql`select config::text as text from project_harness_plugins where plugin_id = 'mcp-servers'`;
      expect(String(rows[0]?.["text"])).not.toContain("sntrys_plaintext_123");
      expect(String(rows[0]?.["text"])).toContain("${REGION}");

      const member = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
      for (const cookie of [owner, member.cookie]) {
        const res = await server.request("GET", harnessPath(), { cookie });
        expect(JSON.stringify(res.body)).not.toContain("sntrys_plaintext_123");
        const mcp = HarnessResponse.parse(res.body).plugins.find((plugin) => plugin.id === "mcp-servers");
        expect(mcp?.config).toMatchObject({ servers: [{ name: "sentry", env: { SENTRY_AUTH_TOKEN: "", REGION: "${REGION}" } }] });
      }

      // Saving with the masked (empty) value keeps the stored one.
      await update("mcp-servers", { config: { servers: [{ ...server1, args: ["-y", "y"], env: { SENTRY_AUTH_TOKEN: "", REGION: "${REGION}" } }] } });
      const assign = await startJob();
      expect(assign.harness?.mcpServers).toEqual([{ name: "sentry", command: "npx", args: ["-y", "y"], env: { SENTRY_AUTH_TOKEN: "sntrys_plaintext_123", REGION: "${REGION}" } }]);

      // A new value replaces the stored one.
      await update("mcp-servers", { config: { servers: [{ ...server1, env: { SENTRY_AUTH_TOKEN: "neu_456", REGION: "${REGION}" } }] } });
      const again = await startJob();
      expect(again.harness?.mcpServers[0]?.env["SENTRY_AUTH_TOKEN"]).toBe("neu_456");
    });

    it("resolves the plugins to the job's harness on assignment", async () => {
      await update("environment", { enabled: true, config: { variables: [{ name: "TOKEN", value: "abcd1234", secret: true }] } });
      await update("mcp-servers", { enabled: true, config: { servers: [{ name: "sentry", command: "npx", args: ["-y", "x"], env: { A: "${TOKEN}" } }] } });
      await update("verify", { enabled: true, config: { command: "pnpm test", maxRepairRounds: 2 } });
      await update("memory", { enabled: true, config: { text: "We use pnpm." } });
      await update("usage", { config: { maxCostUsdPerJob: 5 } });
      await update("board", { enabled: false });
      const assign = await startJob();
      expect(assign.harness).toMatchObject({
        scratchpad: true,
        board: false,
        browser: true,
        env: [{ name: "TOKEN", value: "abcd1234", secret: true }],
        mcpServers: [{ name: "sentry", command: "npx", args: ["-y", "x"], env: { A: "${TOKEN}" } }],
        verify: { command: "pnpm test", maxRepairRounds: 2, failIfRed: false },
        maxCostUsd: 5,
        memory: "We use pnpm.",
        memoryEnabled: true,
      });
      expect(assign.harness?.resumeSessionId).toBeUndefined();
    });

    it("runs the verify loop by default with detected checks and stores its result on the job", async () => {
      const assign = await startJob();
      expect(assign.harness?.verify).toEqual({ command: null, maxRepairRounds: 2, failIfRed: false, timeoutSec: 600 });
      socket.send({ type: "jobStatus", jobId, status: "running" });
      socket.send({
        type: "jobResult",
        jobId,
        status: "succeeded",
        repositories: [],
        verify: { ok: false, repairRounds: 2, output: "1 test failed", command: "pnpm run test" },
      });
      await expect.poll(async () => (await server.sql<{ status: string }[]>`SELECT status FROM jobs WHERE id = ${jobId}`)[0]?.status, { timeout: 3000 }).toBe("succeeded");
      const view = Job.parse((await server.request("GET", `/api/workspaces/${workspaceId}/projects/${projectId}/jobs/${jobId}`, { cookie: owner })).body);
      expect(view.verify).toEqual({ ok: false, repairRounds: 2, command: "pnpm run test" });

      // Without a command and without detection nothing is checked.
      await update("verify", { config: { command: null, autoDetect: false } });
      const second = await startJob();
      expect(second.harness?.verify).toBeUndefined();
    });

    it("holds an automatic chain at its limit until a human continues or stops it", async () => {
      await update("limits", { config: { maxJobs: 2 } });
      await startJob();
      const rootId = jobId;
      // One job at a time, so that the next jobs wait; they become part of the chain of the first job (as if the coordinator had started them).
      await server.sql`UPDATE projects SET max_parallel_jobs = 1 WHERE id = ${projectId}`;
      socket.send({ type: "jobStatus", jobId: rootId, status: "running" });
      const second = String((await postMessage(server, owner, workspaceId, projectId, "@dev second step")).jobId);
      const third = String((await postMessage(server, owner, workspaceId, projectId, "@dev third step")).jobId);
      await server.sql`UPDATE jobs SET chain_root_job_id = ${rootId} WHERE id IN (${second}, ${third})`;
      socket.send({ type: "jobResult", jobId: rootId, status: "succeeded", repositories: [] });
      const jobPath = (id: string) => `/api/workspaces/${workspaceId}/projects/${projectId}/jobs/${id}`;
      const view = async (id: string) => Job.parse((await server.request("GET", jobPath(id), { cookie: owner })).body);
      await expect.poll(async () => (await view(third)).chainHeld, { timeout: 3000 }).toBe(true);
      expect((await view(third)).queueReason).toContain("Loop protection");
      expect((await view(second)).chainHeld).toBe(false);
      // The notice goes into the held job's thread (where its card with the decision is), not into the main channel.
      const notices = await server.sql<{ body: string }[]>`SELECT body FROM chat_messages WHERE thread_id = (SELECT thread_root_message_id FROM jobs WHERE id = ${third}) AND body LIKE 'Loop protection:%'`;
      expect(notices).toHaveLength(1);
      expect(notices[0]?.body).toContain("2 jobs");

      // Only the held job can be decided; a member without rights cannot decide.
      expect((await server.request("POST", `${jobPath(second)}/chain`, { cookie: owner, body: { action: "continue" } })).status).toBe(409);
      const member = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
      expect((await server.request("POST", `${jobPath(third)}/chain`, { cookie: member.cookie, body: { action: "continue" } })).status).toBe(403);

      const continued = await server.request("POST", `${jobPath(third)}/chain`, { cookie: owner, body: { action: "continue" } });
      expect(continued.status).toBe(200);
      // No longer held; it now only waits for the busy runner (one job at a time).
      await expect.poll(async () => (await view(third)).queueReason, { timeout: 3000 }).toContain("busy");
      expect((await view(third)).chainHeld).toBe(false);
      const extensions = await server.sql<{ chain_extensions: number }[]>`SELECT chain_extensions FROM jobs WHERE id = ${rootId}`;
      expect(extensions[0]?.chain_extensions).toBe(1);
    });

    it.each([
      { name: "does not count the time a job waited for an answer as run time", questions: [["470 minutes", "10 minutes"]], held: false },
      { name: "counts overlapping questions only once", questions: [["400 minutes", "310 minutes"], ["400 minutes", "310 minutes"]], held: true },
    ])("$name", async ({ questions, held }) => {
      // Default limit: 6 h run time. The first job took 8 h from start to end.
      await startJob();
      const rootId = jobId;
      await server.sql`UPDATE projects SET max_parallel_jobs = 1 WHERE id = ${projectId}`;
      socket.send({ type: "jobStatus", jobId: rootId, status: "running" });
      const next = String((await postMessage(server, owner, workspaceId, projectId, "@dev next step")).jobId);
      const view = async (id: string) => Job.parse((await server.request("GET", `/api/workspaces/${workspaceId}/projects/${projectId}/jobs/${id}`, { cookie: owner })).body);
      await expect.poll(async () => (await view(rootId)).status, { timeout: 3000 }).toBe("running");
      await server.sql`UPDATE jobs SET chain_root_job_id = ${rootId} WHERE id = ${next}`;
      await server.sql`UPDATE jobs SET started_at = now() - interval '8 hours' WHERE id = ${rootId}`;
      for (const [index, [asked, answered]] of questions.entries()) {
        await server.sql`INSERT INTO agent_questions (job_id, request_id, message_id, created_at, answered_at)
          SELECT id, gen_random_uuid(), (SELECT id FROM chat_messages ORDER BY created_at, id OFFSET ${index} LIMIT 1), now() - ${asked ?? ""}::text::interval, now() - ${answered ?? ""}::text::interval FROM jobs WHERE id = ${rootId}`;
      }
      socket.send({ type: "jobResult", jobId: rootId, status: "succeeded", repositories: [] });
      if (held) {
        await expect.poll(async () => (await view(next)).queueReason, { timeout: 3000 }).toContain("6 h run time");
      } else {
        await expect.poll(async () => (await view(next)).status, { timeout: 3000 }).toBe("assigned");
      }
    });

    it("stops a held chain: waiting jobs of the chain are cancelled", async () => {
      await update("limits", { config: { maxJobs: 2 } });
      await startJob();
      const rootId = jobId;
      await server.sql`UPDATE projects SET max_parallel_jobs = 1 WHERE id = ${projectId}`;
      socket.send({ type: "jobStatus", jobId: rootId, status: "running" });
      const ids: string[] = [];
      for (const text of ["@dev a", "@dev b", "@dev c"]) {
        ids.push(String((await postMessage(server, owner, workspaceId, projectId, text)).jobId));
      }
      await server.sql`UPDATE jobs SET chain_root_job_id = ${rootId} WHERE id IN ${server.sql(ids)}`;
      socket.send({ type: "jobResult", jobId: rootId, status: "succeeded", repositories: [] });
      const jobPath = (id: string) => `/api/workspaces/${workspaceId}/projects/${projectId}/jobs/${id}`;
      const status = async (id: string) => Job.parse((await server.request("GET", jobPath(id), { cookie: owner })).body);
      await expect.poll(async () => (await status(ids[2] ?? "")).chainHeld, { timeout: 3000 }).toBe(true);
      expect((await status(ids[1] ?? "")).chainHeld).toBe(true);
      expect((await server.request("POST", `${jobPath(ids[2] ?? "")}/chain`, { cookie: owner, body: { action: "stop" } })).status).toBe(200);
      expect((await status(ids[1] ?? "")).status).toBe("cancelled");
      expect((await status(ids[2] ?? "")).status).toBe("cancelled");
      expect((await status(ids[0] ?? "")).status).toBe("assigned");
      expect((await status(ids[1] ?? "")).chainHeld).toBe(false);
    });

    it("blocks Files and Board for agents if the plugin is off", async () => {
      await startJob();
      socket.send({ type: "jobStatus", jobId, status: "running" });
      await expect.poll(async () => (await server.sql<{ status: string }[]>`SELECT status FROM jobs WHERE id = ${jobId}`)[0]?.status, { timeout: 2000 }).toBe("running");
      const fetchHost = (path: string) => fetch(`${server.baseUrl}/api/host/jobs/${jobId}${path}`, { headers: { [HOST_ID_HEADER]: host.hostId, authorization: `Bearer ${host.hostToken}` } });
      expect((await fetchHost("/files")).status).toBe(200);
      expect((await fetchHost("/board")).status).toBe(200);
      await update("scratchpad", { enabled: false });
      await update("board", { enabled: false });
      const files = await fetchHost("/files");
      expect(files.status).toBe(403);
      expect(await files.text()).toContain("Files");
      expect((await fetchHost("/board")).status).toBe(403);
    });

    it("stores costs, tokens and session; a new attempt continues the session", async () => {
      const first = await startJob();
      socket.send({ type: "jobStatus", jobId, status: "running" });
      socket.send({
        type: "jobResult",
        jobId,
        status: "failed",
        error: "Check red",
        repositories: [],
        sessionId: "11111111-2222-3333-4444-555555555555",
        usage: { costUsd: 0.42, inputTokens: 1200, outputTokens: 300, cacheTokens: 4000, cacheWriteTokens: 500, contextTokens: 30_000 },
      });
      await expect.poll(async () => (await server.sql<{ status: string }[]>`SELECT status FROM jobs WHERE id = ${jobId}`)[0]?.status, { timeout: 3000 }).toBe("failed");
      const view = Job.parse((await server.request("GET", `/api/workspaces/${workspaceId}/projects/${projectId}/jobs/${jobId}`, { cookie: owner })).body);
      expect(view.usage).toEqual({ costUsd: 0.42, inputTokens: 1200, outputTokens: 300, cacheTokens: 4000, cacheWriteTokens: 500, contextTokens: 30_000 });
      expect(first.harness?.resumeSessionId).toBeUndefined();

      const retry = await server.request("POST", `/api/workspaces/${workspaceId}/projects/${projectId}/jobs/${jobId}/retry`, { cookie: owner, body: {} });
      expect(retry.status).toBe(201);
      await expect.poll(() => socket.messages.filter((entry) => entry.type === "assignJob").length, { timeout: 3000 }).toBe(2);
      const second = socket.messages.filter((entry): entry is AssignJobMessage => entry.type === "assignJob")[1];
      expect(second?.harness?.resumeSessionId).toBe("11111111-2222-3333-4444-555555555555");
      expect(second?.harness?.resumeSameRole).toBe(true);
      expect(second?.prompt.handover).toContain("Earlier run #1: failed");
      expect(second?.prompt.handover).toContain("Check red");
      expect(second?.harness?.economy).toEqual({ maxOutputChars: 12_000, compactAtTokens: 200_000, subagentModel: "sonnet" });
    });

    it("starts fresh, with the handover, when a large conversation's cache is cold", async () => {
      await startJob();
      socket.send({ type: "jobStatus", jobId, status: "running" });
      socket.send({ type: "jobResult", jobId, status: "failed", error: "x", repositories: [], sessionId: "11111111-2222-3333-4444-555555555555", usage: { costUsd: null, inputTokens: 1, outputTokens: 1, cacheTokens: 1, cacheWriteTokens: null, contextTokens: 90_000 } });
      await expect.poll(async () => (await server.sql<{ status: string }[]>`SELECT status FROM jobs WHERE id = ${jobId}`)[0]?.status, { timeout: 3000 }).toBe("failed");
      await server.sql`UPDATE jobs SET finished_at = now() - interval '2 hours' WHERE id = ${jobId}`;
      await server.request("POST", `/api/workspaces/${workspaceId}/projects/${projectId}/jobs/${jobId}/retry`, { cookie: owner, body: {} });
      await expect.poll(() => socket.messages.filter((entry) => entry.type === "assignJob").length, { timeout: 3000 }).toBe(2);
      const second = socket.messages.filter((entry): entry is AssignJobMessage => entry.type === "assignJob")[1];
      expect(second?.harness?.resumeSessionId).toBeUndefined();
      expect(second?.prompt.handover).toContain("Earlier run #1: failed");
    });

    it("does not continue the session if the plugin switches it off for new attempts", async () => {
      await update("session", { config: { onRetry: false, onFollowUp: true } });
      await startJob();
      socket.send({ type: "jobStatus", jobId, status: "running" });
      socket.send({ type: "jobResult", jobId, status: "failed", error: "x", repositories: [], sessionId: "11111111-2222-3333-4444-555555555555" });
      await expect.poll(async () => (await server.sql<{ status: string }[]>`SELECT status FROM jobs WHERE id = ${jobId}`)[0]?.status, { timeout: 3000 }).toBe("failed");
      await server.request("POST", `/api/workspaces/${workspaceId}/projects/${projectId}/jobs/${jobId}/retry`, { cookie: owner, body: {} });
      await expect.poll(() => socket.messages.filter((entry) => entry.type === "assignJob").length, { timeout: 3000 }).toBe(2);
      const second = socket.messages.filter((entry): entry is AssignJobMessage => entry.type === "assignJob")[1];
      expect(second?.harness?.resumeSessionId).toBeUndefined();
    });

    it("sends the network allowlist at the runner start: default, own hosts, switched off = open", async () => {
      // One host per start: a host keeps only one active runner per project.
      const startRunner = async (name: string) => {
        const host = await enrollHost(server, owner, workspaceId, name);
        const socket = await connectHost(server, host);
        sockets.push(socket);
        await server.request("POST", `/api/workspaces/${workspaceId}/projects/${projectId}/runners`, { body: { hostId: host.hostId }, cookie: owner });
        return socket.waitFor("startRunner");
      };
      // Default: plugin on, only the built-in list.
      const byDefault = await startRunner("Host A");
      expect(byDefault.network).toEqual({ mode: "allowlist", allow: [...NETWORK_DEFAULT_ALLOW] });
      // Own hosts are added to the built-in list; the API returns them.
      const changed = await update("network", { enabled: true, config: { allow: ["api.example.com", "*.cdn.example.org"] } });
      expect(changed.status).toBe(200);
      expect(HarnessResponse.parse(changed.body).plugins.find((plugin) => plugin.id === "network")).toMatchObject({ enabled: true, config: { allow: ["api.example.com", "*.cdn.example.org"] } });
      const withHosts = await startRunner("Host B");
      expect(withHosts.network).toEqual({ mode: "allowlist", allow: [...NETWORK_DEFAULT_ALLOW, "api.example.com", "*.cdn.example.org"] });
      // Switched off: open network (the hosts stay stored).
      await update("network", { enabled: false });
      const open = await startRunner("Host C");
      expect(open.network).toEqual({ mode: "open" });
    });

    it("sends limits of the sandbox plugin to running runners and at the start", async () => {
      await update("sandbox", { enabled: true, config: { cpus: 2, memoryMb: 2048, pidsLimit: 256 } });
      const limits = await socket.waitFor("runnerLimits");
      expect(limits.limits).toEqual({ cpus: 2, memoryMb: 2048, pidsLimit: 256 });
      const second = await enrollHost(server, owner, workspaceId, "Second");
      const other = await connectHost(server, second);
      sockets.push(other);
      await server.request("POST", `/api/workspaces/${workspaceId}/projects/${projectId}/runners`, { body: { hostId: second.hostId }, cookie: owner });
      const start = await other.waitFor("startRunner");
      expect(start.limits).toEqual({ cpus: 2, memoryMb: 2048, pidsLimit: 256 });
    });
  });
});
