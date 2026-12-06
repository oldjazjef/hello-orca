import { MentionCandidateListResponse, ProjectTeamListResponse } from "@orca/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { databaseUrl, registerMember, setupAdmin, startServer, type TestServer } from "./helpers.js";
import { agentBody, createProject, createTemplate, instantiate, teamBody } from "./work-helpers.js";

process.env["ORCA_LOGIN_RATE_LIMIT"] = "1000";

describe.skipIf(databaseUrl === undefined)("Handles im Projekt teilen sich einen Namensraum (mit Postgres)", () => {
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

  /** Die Fehlermeldung eines Fehlers als Text, ohne den Body zu typisieren. */
  function messageOf(body: unknown): string {
    return JSON.stringify(body);
  }

  it("weist ein Team-Handle ab, das einem Agent eines anderen Teams gehört (409)", async () => {
    const code = await createTemplate(server, owner, workspaceId, teamBody({ name: "Code", handle: "code", agents: [agentBody("code-reviewer")] }));
    const docs = await createTemplate(server, owner, workspaceId, teamBody({ name: "Docs", handle: "docs", agents: [agentBody("tester")] }));
    await instantiate(server, owner, workspaceId, projectId, code.id);

    const clash = await server.request("POST", teamsPath(), { body: { templateId: docs.id, handle: "code-reviewer" }, cookie: owner });
    expect(clash.status).toBe(409);
    expect(messageOf(clash.body)).toContain("«code-reviewer» ist in diesem Projekt schon vergeben");
  });

  it("weist einen Agent-Handle ab, der schon als Team-Handle im Projekt steht (409)", async () => {
    const code = await createTemplate(server, owner, workspaceId, teamBody({ name: "Code", handle: "code", agents: [agentBody("code-reviewer")] }));
    await instantiate(server, owner, workspaceId, projectId, code.id);
    const neu = await createTemplate(server, owner, workspaceId, teamBody({ name: "Neu", handle: "neu", agents: [agentBody("code")] }));

    const clash = await server.request("POST", teamsPath(), { body: { templateId: neu.id }, cookie: owner });
    expect(clash.status).toBe(409);
    expect(messageOf(clash.body)).toContain("«code»");
  });

  it("weist beim Ändern eines Teams Handles ab, die ein anderes Team im Projekt hat (409)", async () => {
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

  it("weist ein Team-Handle ab, das dem Koordinator-Agent gehört (409)", async () => {
    const docs = await createTemplate(server, owner, workspaceId, teamBody({ name: "Docs", handle: "docs", agents: [agentBody("tester")] }));
    const clash = await server.request("POST", teamsPath(), { body: { templateId: docs.id, handle: "koordinator" }, cookie: owner });
    expect(clash.status).toBe(409);
  });

  it("weist Handles ab, die einem Mitglied des Workspace gehören (409)", async () => {
    await registerMember(server, owner, workspaceId, "member", "grafik@example.com");
    const grafik = await createTemplate(server, owner, workspaceId, teamBody({ name: "Grafik", handle: "grafik", agents: [agentBody("sprite")] }));
    const clash = await server.request("POST", teamsPath(), { body: { templateId: grafik.id }, cookie: owner });
    expect(clash.status).toBe(409);
    expect(messageOf(clash.body)).toContain("Mitglied");
  });

  it("gibt dem Koordinator-Team ein eigenes Handle (koordination) neben dem Agent (koordinator)", async () => {
    const teams = ProjectTeamListResponse.parse((await server.request("GET", teamsPath(), { cookie: owner })).body).teams;
    const coordinator = teams.find((team) => team.agents.some((agent) => agent.handle === "koordinator"));
    expect(coordinator).toMatchObject({ handle: "koordination", name: "Koordination" });
  });

  it("weicht beim Koordinator-Team aus, wenn koordination schon einem Mitglied gehört", async () => {
    await registerMember(server, owner, workspaceId, "member", "koordination@example.com");
    const second = await createProject(server, owner, workspaceId, "Zweites Projekt");
    const teams = ProjectTeamListResponse.parse((await server.request("GET", `/api/workspaces/${workspaceId}/projects/${second}/teams`, { cookie: owner })).body).teams;
    const coordinator = teams.find((team) => team.agents.some((agent) => agent.handle === "koordinator"));
    expect(coordinator?.handle).toMatch(/^koordination-[0-9a-f]{6}$/);
  });

  it("liefert jedes Handle in den @mention-Vorschlägen nur einmal, Teams und Agents mit gleichem Namen eingeschlossen", async () => {
    const grafik = await createTemplate(server, owner, workspaceId, teamBody({ name: "Grafik", handle: "grafik-team", agents: [agentBody("grafik")] }));
    await instantiate(server, owner, workspaceId, projectId, grafik.id);
    await registerMember(server, owner, workspaceId, "member", "mia@example.com");

    const { candidates } = MentionCandidateListResponse.parse((await server.request("GET", candidatesPath(), { cookie: owner })).body);
    const handles = candidates.map((candidate) => candidate.handle);
    expect(new Set(handles).size).toBe(handles.length);
    expect(candidates.filter((candidate) => candidate.handle === "koordinator").map((candidate) => candidate.kind)).toEqual(["agent"]);
    expect(candidates.filter((candidate) => candidate.handle === "koordination").map((candidate) => candidate.kind)).toEqual(["team"]);
  });
});
