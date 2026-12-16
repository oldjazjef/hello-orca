import { type AgentLoginStatus, type ChatMessage, Host, HostListResponse, Job, LoginFlow } from "@orca/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { connectHost, enrollHost, type EnrolledHost, TestHostSocket } from "./host-client.js";
import { databaseUrl, registerMember, setupAdmin, startServer, type TestServer } from "./helpers.js";
import { agentBody, createProject, createTemplate, instantiate, listMessages, postMessage, startRunningRunner, teamBody } from "./work-helpers.js";
import { renewedProviders } from "../src/hosts/host-logins.service.js";

process.env["ORCA_LOGIN_RATE_LIMIT"] = "1000";

const SIGNED_IN: AgentLoginStatus[] = [
  { provider: "claude", source: "host", state: "ok" },
  { provider: "codex", source: "none", state: "missing" },
  { provider: "github", source: "orca", state: "ok", account: "eme" },
];
const CLAUDE_EXPIRED: AgentLoginStatus[] = SIGNED_IN.map((login) => (login.provider === "claude" ? { ...login, state: "expired", detail: "OAuth session expired" } : login));
const CLAUDE_ORCA: AgentLoginStatus[] = SIGNED_IN.map((login) => (login.provider === "claude" ? { provider: "claude", source: "orca", state: "ok", expiresAt: "2027-12-08T12:00:00.000Z" } : login));

describe("renewedProviders", () => {
  it("reports only providers that had expired before and no longer have", () => {
    expect(renewedProviders(CLAUDE_EXPIRED, CLAUDE_ORCA)).toEqual(["claude"]);
    expect(renewedProviders(SIGNED_IN, CLAUDE_EXPIRED)).toEqual([]);
    expect(renewedProviders(null, SIGNED_IN)).toEqual([]);
  });
});

describe.skipIf(databaseUrl === undefined)("Sign-ins of the CLIs on the host (with Postgres)", () => {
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
    const template = await createTemplate(server, owner, workspaceId, teamBody({ agents: [agentBody("code-reviewer")] }));
    await instantiate(server, owner, workspaceId, projectId, template.id);
    host = await enrollHost(server, owner, workspaceId, "Eme_Mini_Home");
    socket = await connectHost(server, host);
    sockets.push(socket);
    await startRunningRunner(server, owner, workspaceId, projectId, host.hostId, socket);
  });

  const hostsPath = () => `/api/workspaces/${workspaceId}/hosts`;
  const loginsPath = () => `${hostsPath()}/${host.hostId}/logins`;

  async function hostView(): Promise<Host | undefined> {
    const res = await server.request("GET", hostsPath(), { cookie: owner });
    return HostListResponse.parse(res.body).hosts.find((candidate) => candidate.id === host.hostId);
  }

  async function job(jobId: string): Promise<Job> {
    const res = await server.request("GET", `/api/workspaces/${workspaceId}/projects/${projectId}/jobs/${jobId}`, { cookie: owner });
    return Job.parse(res.body);
  }

  it("shows the reported sign-in status on the host", async () => {
    expect((await hostView())?.logins).toBeNull();
    socket.send({ type: "agentLogins", logins: SIGNED_IN });
    await expect.poll(async () => (await hostView())?.logins, { timeout: 2000 }).toEqual(SIGNED_IN);
  });

  it("performs a sign-in: host gets start and code, the web UI sees link and result; only the owner may", async () => {
    const before = await server.request("POST", loginsPath(), { body: { provider: "claude" }, cookie: owner });
    expect(before.status).toBe(409);
    socket.send({ type: "agentLogins", logins: SIGNED_IN });
    await expect.poll(async () => (await hostView())?.logins !== null, { timeout: 2000 }).toBe(true);

    const mia = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
    expect((await server.request("POST", loginsPath(), { body: { provider: "claude" }, cookie: mia.cookie })).status).toBe(403);

    const started = await server.request("POST", loginsPath(), { body: { provider: "claude" }, cookie: owner });
    expect(started.status).toBe(201);
    const flow = LoginFlow.parse(started.body);
    expect(flow).toMatchObject({ state: "starting", provider: "claude", needsCode: true });
    expect(await socket.waitFor("startLogin")).toEqual({ type: "startLogin", flowId: flow.id, provider: "claude" });

    socket.send({ type: "loginFlow", flowId: flow.id, provider: "claude", state: "waiting", url: "https://claude.ai/oauth/authorize?x", needsCode: true });
    await expect.poll(async () => LoginFlow.parse((await server.request("GET", `${loginsPath()}/${flow.id}`, { cookie: owner })).body).state, { timeout: 2000 }).toBe("waiting");
    expect((await server.request("GET", `${loginsPath()}/${flow.id}`, { cookie: mia.cookie })).status).toBe(403);

    const coded = await server.request("POST", `${loginsPath()}/${flow.id}/code`, { body: { code: "abc#def" }, cookie: owner });
    expect(LoginFlow.parse(coded.body).state).toBe("verifying");
    expect(await socket.waitFor("loginCode")).toEqual({ type: "loginCode", flowId: flow.id, code: "abc#def" });
    const stored = await server.sql`SELECT * FROM host_login_flows`;
    expect(JSON.stringify(stored)).not.toContain("abc#def");

    socket.send({ type: "loginFlow", flowId: flow.id, provider: "claude", state: "succeeded", needsCode: false });
    await expect.poll(async () => LoginFlow.parse((await server.request("GET", `${loginsPath()}/${flow.id}`, { cookie: owner })).body).state, { timeout: 2000 }).toBe("succeeded");

    expect((await server.request("POST", `${loginsPath()}/recheck`, { body: {}, cookie: owner })).status).toBe(200);
    await socket.waitFor("recheckLogins");
  });

  it("a rejected login makes the job wait instead of failing; after the sign-in it continues", async () => {
    socket.send({ type: "agentLogins", logins: SIGNED_IN });
    await expect.poll(async () => (await hostView())?.logins !== null, { timeout: 2000 }).toBe(true);
    const message: ChatMessage = await postMessage(server, owner, workspaceId, projectId, "@code-reviewer check the module");
    const jobId = String(message.jobId);
    await socket.waitFor("assignJob");
    socket.send({ type: "jobStatus", jobId, status: "running" });

    socket.send({ type: "agentLogins", logins: CLAUDE_EXPIRED });
    socket.send({
      type: "jobResult",
      jobId,
      status: "failed",
      error: "Claude is no longer signed in on this host.",
      repositories: [],
      loginRequired: { provider: "claude" },
    });
    await expect.poll(async () => (await job(jobId)).status, { timeout: 2000 }).toBe("queued");
    const waiting = await job(jobId);
    expect(waiting).toMatchObject({ error: null, runnerId: null, queueReason: "Waiting for sign-in: Claude on host Eme_Mini_Home" });
    expect(waiting.waitingForLogin).toEqual({ hostId: host.hostId, hostName: "Eme_Mini_Home", provider: "claude" });
    const main = await listMessages(server, owner, workspaceId, projectId);
    expect(main.messages.some((entry) => entry.kind === "system" && entry.body.includes("Claude is signed out on host Eme_Mini_Home"))).toBe(true);
    const recoveries = await server.sql`SELECT id FROM jobs WHERE recovers_job_id IS NOT NULL`;
    expect(recoveries).toHaveLength(0);

    // The host signs in again: the waiting job is assigned to it again.
    const before = socket.messages.filter((entry) => entry.type === "assignJob").length;
    socket.send({ type: "agentLogins", logins: CLAUDE_ORCA });
    await expect.poll(() => socket.messages.filter((entry) => entry.type === "assignJob").length, { timeout: 3000 }).toBe(before + 1);
    const again = await job(jobId);
    expect(again).toMatchObject({ status: "assigned", waitingForLogin: null, queueReason: null });
  });
});
