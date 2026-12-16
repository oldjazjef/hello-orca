import { type AssignJobMessage, ModelProvider, ModelProviderListResponse, ProjectTeam, type StartRunnerMessage, TeamTemplate } from "@orca/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { connectHost, enrollHost, type TestHostSocket } from "./host-client.js";
import { databaseUrl, registerMember, setupAdmin, startServer, type TestServer } from "./helpers.js";
import { agentBody, createProject, createTemplate, instantiate, postMessage, startRunningRunner, teamBody } from "./work-helpers.js";

process.env["ORCA_LOGIN_RATE_LIMIT"] = "1000";

describe.skipIf(databaseUrl === undefined)("Model providers (with Postgres)", () => {
  let server: TestServer;
  let owner: string;
  let workspaceId: string;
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
  });

  const providersPath = () => `/api/workspaces/${workspaceId}/model-providers`;

  async function createProvider(body: Record<string, unknown>): Promise<ModelProvider> {
    const res = await server.request("POST", providersPath(), { body, cookie: owner });
    expect(res.status).toBe(201);
    return ModelProvider.parse(res.body);
  }

  it("stores keys encrypted, never returns them and lets only owners and admins manage providers", async () => {
    const created = await createProvider({ name: "Anthropic API", kind: "anthropic", apiKey: "sk-ant-api03-very-secret-9xyz" });
    expect(created).toMatchObject({ name: "Anthropic API", kind: "anthropic", baseUrl: null, hasApiKey: true, apiKeyHint: "…9xyz", agentCount: 0 });
    expect(JSON.stringify(created)).not.toContain("very-secret");
    const [row] = await server.sql`SELECT api_key FROM model_providers WHERE id = ${created.id}`;
    expect(String(row?.["api_key"])).toMatch(/^enc:v1:/);

    // Changing without a key keeps the stored one.
    const renamed = await server.request("PUT", `${providersPath()}/${created.id}`, { body: { name: "Anthropic", kind: "anthropic" }, cookie: owner });
    expect(renamed.status).toBe(200);
    expect(ModelProvider.parse(renamed.body)).toMatchObject({ name: "Anthropic", hasApiKey: true, apiKeyHint: "…9xyz" });

    const mia = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
    const list = await server.request("GET", providersPath(), { cookie: mia.cookie });
    expect(ModelProviderListResponse.parse(list.body).providers).toHaveLength(1);
    expect((await server.request("POST", providersPath(), { body: { name: "X", kind: "anthropic", apiKey: "sk-ant-x" }, cookie: mia.cookie })).status).toBe(403);
    expect((await server.request("DELETE", `${providersPath()}/${created.id}`, { body: {}, cookie: mia.cookie })).status).toBe(403);

    const audit = await server.sql`SELECT action::text AS action FROM audit_log WHERE action::text LIKE 'model_provider.%' ORDER BY action::text`;
    expect(audit.map((entry) => String(entry["action"]))).toEqual(["model_provider.created", "model_provider.updated"]);
  });

  it("validates kinds, addresses, keys and duplicate names", async () => {
    const bad = (body: Record<string, unknown>) => server.request("POST", providersPath(), { body, cookie: owner });
    expect((await bad({ name: "No key", kind: "openai" })).status).toBe(400);
    expect((await bad({ name: "No URL", kind: "openai_compatible" })).status).toBe(400);
    expect((await bad({ name: "FTP", kind: "openai_compatible", baseUrl: "ftp://example.com" })).status).toBe(400);
    expect((await bad({ name: "User", kind: "anthropic_compatible", baseUrl: "https://key@openrouter.ai/api" })).status).toBe(400);
    const ollama = await createProvider({ name: "Ollama", kind: "anthropic_compatible", baseUrl: "http://host.docker.internal:11434/" });
    expect(ollama).toMatchObject({ baseUrl: "http://host.docker.internal:11434", hasApiKey: false, apiKeyHint: null });
    expect((await bad({ name: "Ollama", kind: "openai_compatible", baseUrl: "http://localhost:11434/v1" })).status).toBe(409);
  });

  it("only allows providers of the agent's CLI and of the own workspace", async () => {
    const openai = await createProvider({ name: "OpenAI", kind: "openai", apiKey: "sk-proj-abcdefghijkl" });
    const mismatch = await server.request("POST", `/api/workspaces/${workspaceId}/team-templates`, {
      body: teamBody({ agents: [agentBody("reviewer", "claude", { providerId: openai.id })] }),
      cookie: owner,
    });
    expect(mismatch.status).toBe(400);
    const template = await createTemplate(server, owner, workspaceId, teamBody({ agents: [agentBody("tester", "codex", { providerId: openai.id, model: "gpt-6.2-sol" })] }));
    expect(TeamTemplate.parse(template).agents[0]?.providerId).toBe(openai.id);
    expect((await server.request("GET", providersPath(), { cookie: owner })).body).toMatchObject({ providers: [{ agentCount: 1 }] });

    // The kind can only change within the same CLI while agents use the provider.
    const switched = await server.request("PUT", `${providersPath()}/${openai.id}`, { body: { name: "OpenAI", kind: "anthropic", apiKey: "sk-ant-zzzzzzzzzzzz" }, cookie: owner });
    expect(switched.status).toBe(400);

    const other = await server.request("POST", "/api/workspaces", { body: { name: "Other" }, cookie: owner });
    const otherId = String((other.body as { id: string }).id);
    const foreign = await server.request("POST", `/api/workspaces/${otherId}/team-templates`, {
      body: teamBody({ agents: [agentBody("tester", "codex", { providerId: openai.id })] }),
      cookie: owner,
    });
    expect(foreign.status).toBe(400);
  });

  it("sends the provider with its key in assignJob, allows its host in the network and needs no login", async () => {
    const router = await createProvider({ name: "OpenRouter", kind: "anthropic_compatible", baseUrl: "https://openrouter.ai/api", apiKey: "sk-or-v1-secret-key-1234" });
    const projectId = await createProject(server, owner, workspaceId);
    const template = await createTemplate(server, owner, workspaceId, teamBody({ agents: [agentBody("coder", "claude", { providerId: router.id, model: "qwen3-coder" })] }));
    const team: ProjectTeam = await instantiate(server, owner, workspaceId, projectId, template.id);
    expect(team.agents[0]?.providerId).toBe(router.id);

    const host = await enrollHost(server, owner, workspaceId, "Laptop");
    const socket = await connectHost(server, host);
    sockets.push(socket);
    // The host's own Claude login has expired: a provider job runs anyway.
    socket.send({ type: "agentLogins", logins: [{ provider: "claude", state: "expired", source: "host" }] });
    await startRunningRunner(server, owner, workspaceId, projectId, host.hostId, socket);
    const start = socket.messages.find((message): message is StartRunnerMessage => message.type === "startRunner");
    expect(start?.network.mode === "allowlist" ? start.network.allow : []).toContain("openrouter.ai");

    await postMessage(server, owner, workspaceId, projectId, "@coder build it");
    const assigned = (await socket.waitFor("assignJob")) as AssignJobMessage;
    expect(assigned.model).toBe("qwen3-coder");
    expect(assigned.provider).toEqual({ kind: "anthropic_compatible", baseUrl: "https://openrouter.ai/api", apiKey: "sk-or-v1-secret-key-1234" });

    // Deleting the provider puts the agents back on the login.
    expect((await server.request("DELETE", `${providersPath()}/${router.id}`, { body: {}, cookie: owner })).status).toBe(200);
    const teams = await server.request("GET", `/api/workspaces/${workspaceId}/projects/${projectId}/teams`, { cookie: owner });
    expect(JSON.stringify(teams.body)).not.toContain(router.id);
  });
});
