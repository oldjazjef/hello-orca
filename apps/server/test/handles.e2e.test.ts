import { MentionCandidateListResponse, ProjectTeamListResponse } from "@orca/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { databaseUrl, registerMember, setupAdmin, startServer, type TestServer } from "./helpers.js";
import { agentBody, createProject, createTemplate, instantiate, teamBody } from "./work-helpers.js";

process.env["ORCA_LOGIN_RATE_LIMIT"] = "1000";

describe.skipIf(databaseUrl === undefined)("Handles in a project share one namespace (with Postgres)", () => {
  let server: TestServer;
  let owner: string;
  let workspaceId: string;
  let projectId: string;

  beforeAll(async () => {
    server = await startServer();
  });

  afterAll(async () => {
    await server.close();
  });

  beforeEach(async () => {
    await server.truncate();
    ({ cookie: owner, workspaceId } = await setupAdmin(server));
    projectId = await createProject(server, owner, workspaceId);
  });

  const teamsPath = () => `/api/workspaces/${workspaceId}/projects/${projectId}/teams`;
  const candidatesPath = () => `/api/workspaces/${workspaceId}/projects/${projectId}/mention-candidates`;

  /** The error message of an error as text, without typing the body. */
  function messageOf(body: unknown): string {
    return typeof body === "object" && body !== null && "message" in body ? String(body.message) : JSON.stringify(body);
  }

  it("rejects a team handle that belongs to an agent of another team (409)", async () => {
    const code = await createTemplate(server, owner, workspaceId, teamBody({ name: "Code", handle: "code", agents: [agentBody("code-reviewer")] }));
    const docs = await createTemplate(server, owner, workspaceId, teamBody({ name: "Docs", handle: "docs", agents: [agentBody("tester")] }));
    await instantiate(server, owner, workspaceId, projectId, code.id);

    const clash = await server.request("POST", teamsPath(), { body: { templateId: docs.id, handle: "code-reviewer" }, cookie: owner });
    expect(clash.status).toBe(409);
    expect(messageOf(clash.body)).toContain("The handle \"code-reviewer\" is already taken in this project");
  });

  it("rejects an agent handle that is already a team handle in the project (409)", async () => {
    const code = await createTemplate(server, owner, workspaceId, teamBody({ name: "Code", handle: "code", agents: [agentBody("code-reviewer")] }));
    await instantiate(server, owner, workspaceId, projectId, code.id);
    const other = await createTemplate(server, owner, workspaceId, teamBody({ name: "Other", handle: "other", agents: [agentBody("code")] }));

    const clash = await server.request("POST", teamsPath(), { body: { templateId: other.id }, cookie: owner });
    expect(clash.status).toBe(409);
    expect(messageOf(clash.body)).toContain("\"code\"");
  });

  it("rejects handles on changing a team that another team in the project has (409)", async () => {
    const code = await createTemplate(server, owner, workspaceId, teamBody({ name: "Code", handle: "code", agents: [agentBody("code-reviewer")] }));
    const docs = await createTemplate(server, owner, workspaceId, teamBody({ name: "Docs", handle: "docs", agents: [agentBody("tester")] }));
    await instantiate(server, owner, workspaceId, projectId, code.id);
    const docsTeam = await instantiate(server, owner, workspaceId, projectId, docs.id);

    const renamed = await server.request("PUT", `${teamsPath()}/${docsTeam.id}`, {
      body: teamBody({ name: "Docs", handle: "docs", agents: [agentBody("code-reviewer")] }),
      cookie: owner,
    });
    expect(renamed.status).toBe(409);
  });

  it("rejects a team handle that belongs to the coordinator agent (409)", async () => {
    const docs = await createTemplate(server, owner, workspaceId, teamBody({ name: "Docs", handle: "docs", agents: [agentBody("tester")] }));
    const clash = await server.request("POST", teamsPath(), { body: { templateId: docs.id, handle: "koordinator" }, cookie: owner });
    expect(clash.status).toBe(409);
  });

  it("rejects handles that belong to a member of the workspace (409)", async () => {
    await registerMember(server, owner, workspaceId, "member", "graphics@example.com");
    const graphics = await createTemplate(server, owner, workspaceId, teamBody({ name: "Graphics", handle: "graphics", agents: [agentBody("sprite")] }));
    const clash = await server.request("POST", teamsPath(), { body: { templateId: graphics.id }, cookie: owner });
    expect(clash.status).toBe(409);
    expect(messageOf(clash.body)).toContain("member");
  });

  it("gives the coordinator team its own handle (koordination) next to the agent (koordinator)", async () => {
    const teams = ProjectTeamListResponse.parse((await server.request("GET", teamsPath(), { cookie: owner })).body).teams;
    const coordinator = teams.find((team) => team.agents.some((agent) => agent.handle === "koordinator"));
    expect(coordinator).toMatchObject({ handle: "koordination", name: "Coordination" });
  });

  it("yields for the coordinator team if koordination already belongs to a member", async () => {
    await registerMember(server, owner, workspaceId, "member", "koordination@example.com");
    const second = await createProject(server, owner, workspaceId, "Second project");
    const teams = ProjectTeamListResponse.parse((await server.request("GET", `/api/workspaces/${workspaceId}/projects/${second}/teams`, { cookie: owner })).body).teams;
    const coordinator = teams.find((team) => team.agents.some((agent) => agent.handle === "koordinator"));
    expect(coordinator?.handle).toMatch(/^koordination-[0-9a-f]{6}$/);
  });

  it("returns every handle in the @mention suggestions only once, including teams and agents with the same name", async () => {
    const graphics = await createTemplate(server, owner, workspaceId, teamBody({ name: "Graphics", handle: "graphics-team", agents: [agentBody("graphics")] }));
    await instantiate(server, owner, workspaceId, projectId, graphics.id);
    await registerMember(server, owner, workspaceId, "member", "mia@example.com");

    const { candidates } = MentionCandidateListResponse.parse((await server.request("GET", candidatesPath(), { cookie: owner })).body);
    const handles = candidates.map((candidate) => candidate.handle);
    expect(new Set(handles).size).toBe(handles.length);
    expect(candidates.filter((candidate) => candidate.handle === "koordinator").map((candidate) => candidate.kind)).toEqual(["agent"]);
    expect(candidates.filter((candidate) => candidate.handle === "koordination").map((candidate) => candidate.kind)).toEqual(["team"]);
  });
});
