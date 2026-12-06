import { ProjectTeam, ProjectTeamListResponse, TeamTemplate, TeamTemplateListResponse } from "@orca/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { databaseUrl, registerMember, setupAdmin, startServer, type TestServer } from "./helpers.js";
import { agentBody, createProject, createTemplate, idOf, instantiate, teamBody } from "./work-helpers.js";

process.env["ORCA_LOGIN_RATE_LIMIT"] = "1000";

describe.skipIf(databaseUrl === undefined)("Team-Vorlagen und Projekt-Teams (mit Postgres)", () => {
  let server: TestServer;
  let owner: string;
  let workspaceId: string;

  beforeAll(async () => {
    server = await startServer();
  });

  afterAll(async () => {
    await server.close();
  });

  beforeEach(async () => {
    await server.truncate();
    ({ cookie: owner, workspaceId } = await setupAdmin(server));
  });

  const templatesPath = () => `/api/workspaces/${workspaceId}/team-templates`;
  const teamsPath = (projectId: string) => `/api/workspaces/${workspaceId}/projects/${projectId}/teams`;

  describe("Vorlagen (FR-TEAM-01/02)", () => {
    it("legt Vorlagen mit Agents an; Owner und Admins dürfen, Mitglieder nur lesen", async () => {
      const created = await server.request("POST", templatesPath(), { body: teamBody({ agents: [agentBody("code-reviewer"), agentBody("tester", "codex")] }), cookie: owner });
      expect(created.status).toBe(201);
      const template = TeamTemplate.parse(created.body);
      expect(template).toMatchObject({ name: "Code", handle: "code", workspaceId });
      expect(template.agents.map((agent) => [agent.handle, agent.capability])).toEqual([
        ["code-reviewer", "claude"],
        ["tester", "codex"],
      ]);

      const mia = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
      const list = await server.request("GET", templatesPath(), { cookie: mia.cookie });
      expect(TeamTemplateListResponse.parse(list.body).templates).toHaveLength(1);
      expect((await server.request("POST", templatesPath(), { body: teamBody({ handle: "zwei" }), cookie: mia.cookie })).status).toBe(403);

      const admin = await registerMember(server, owner, workspaceId, "admin", "adam@example.com");
      expect((await server.request("POST", templatesPath(), { body: teamBody({ handle: "admin-team" }), cookie: admin.cookie })).status).toBe(201);
    });

    it("ändert und löscht Vorlagen und lehnt doppelte Handles ab", async () => {
      const first = await createTemplate(server, owner, workspaceId);
      await createTemplate(server, owner, workspaceId, teamBody({ name: "Grafik", handle: "grafik", agents: [agentBody("sprite", "claude")] }));

      const updated = await server.request("PUT", `${templatesPath()}/${first.id}`, {
        body: teamBody({ name: "Code neu", task: "Neu", agents: [agentBody("reviewer")] }),
        cookie: owner,
      });
      expect(updated.status).toBe(200);
      expect(TeamTemplate.parse(updated.body)).toMatchObject({ name: "Code neu", task: "Neu" });
      expect(TeamTemplate.parse(updated.body).agents.map((agent) => agent.handle)).toEqual(["reviewer"]);

      const clash = await server.request("PUT", `${templatesPath()}/${first.id}`, { body: teamBody({ handle: "grafik" }), cookie: owner });
      expect(clash.status).toBe(409);

      expect((await server.request("DELETE", `${templatesPath()}/${first.id}`, { body: {}, cookie: owner })).status).toBe(200);
      expect((await server.request("GET", `${templatesPath()}/${first.id}`, { cookie: owner })).status).toBe(404);
      const audit = await server.sql`SELECT action::text AS action FROM audit_log WHERE action::text LIKE 'team_template.%' ORDER BY action::text`;
      expect(audit.map((row) => String(row["action"]))).toEqual(["team_template.created", "team_template.created", "team_template.deleted", "team_template.updated"]);
    });

    it("verlangt gültige Bodies (Handles, Capability, doppelte Agent-Handles)", async () => {
      expect((await server.request("POST", templatesPath(), { body: teamBody({ handle: "Ungültig Handle" }), cookie: owner })).status).toBe(400);
      expect((await server.request("POST", templatesPath(), { body: teamBody({ agents: [agentBody("x", "Claude Code")] }), cookie: owner })).status).toBe(400);
      expect((await server.request("POST", templatesPath(), { body: teamBody({ agents: [agentBody("x"), agentBody("x")] }), cookie: owner })).status).toBe(400);
    });

    it("verweigert Fremden den Zugriff (404)", async () => {
      const other = await server.request("POST", "/api/workspaces", { body: { name: "Anderer" }, cookie: owner });
      const otherId = idOf(other.body);
      const stranger = await registerMember(server, owner, otherId, "member", "fremd@example.com");
      expect((await server.request("GET", templatesPath(), { cookie: stranger.cookie })).status).toBe(404);
    });
  });

  describe("Projekt-Teams (FR-TEAM-03)", () => {
    it("instanziiert eine Vorlage, passt das Team im Projekt an und listet es", async () => {
      const template = await createTemplate(server, owner, workspaceId, teamBody({ agents: [agentBody("code-reviewer"), agentBody("tester")] }));
      const projectId = await createProject(server, owner, workspaceId);

      const team = await instantiate(server, owner, workspaceId, projectId, template.id);
      expect(team).toMatchObject({ projectId, templateId: template.id, handle: "code", name: "Code" });
      expect(team.agents.map((agent) => agent.handle)).toEqual(["code-reviewer", "tester"]);

      // Die Kopie bleibt von der Vorlage getrennt: Änderungen an der Vorlage wirken nicht im Projekt.
      await server.request("PUT", `${templatesPath()}/${template.id}`, { body: teamBody({ name: "Anders" }), cookie: owner });
      const listed = await server.request("GET", teamsPath(projectId), { cookie: owner });
      expect(ProjectTeamListResponse.parse(listed.body).teams[0]?.name).toBe("Code");

      // Projektspezifische Anpassung: Team umbenennen, einen Agent ändern, einen entfernen, einen dazu.
      const [reviewer, tester] = team.agents;
      const edited = await server.request("PUT", `${teamsPath(projectId)}/${team.id}`, {
        body: teamBody({
          name: "Code Projekt",
          agents: [{ id: reviewer?.id, ...agentBody("code-reviewer", "codex") }, agentBody("docs")],
        }),
        cookie: owner,
      });
      expect(edited.status).toBe(200);
      const parsed = ProjectTeam.parse(edited.body);
      expect(parsed.name).toBe("Code Projekt");
      expect(parsed.agents.map((agent) => [agent.handle, agent.capability])).toEqual([
        ["code-reviewer", "codex"],
        ["docs", "claude"],
      ]);
      expect(parsed.agents.some((agent) => agent.id === tester?.id)).toBe(false);
    });

    it("verhindert doppelte Handles im Projekt (Team, Agent oder Mitglied) mit 409", async () => {
      const template = await createTemplate(server, owner, workspaceId, teamBody({ agents: [] }));
      const projectId = await createProject(server, owner, workspaceId);
      await instantiate(server, owner, workspaceId, projectId, template.id);

      // Derselbe Team-Handle im selben Projekt.
      expect((await server.request("POST", teamsPath(projectId), { body: { templateId: template.id }, cookie: owner })).status).toBe(409);
      // Ausweichen mit eigenem Handle klappt.
      await instantiate(server, owner, workspaceId, projectId, template.id, "code-zwei");

      // Ein Agent-Handle, der einem Mitglied gehört (Mitglieds-Handle `mia`).
      await registerMember(server, owner, workspaceId, "member", "mia@example.com");
      const clash = await createTemplate(server, owner, workspaceId, teamBody({ name: "Mia", handle: "mia-team", agents: [agentBody("mia")] }));
      expect((await server.request("POST", teamsPath(projectId), { body: { templateId: clash.id }, cookie: owner })).status).toBe(409);
    });

    it("legt beim Bearbeiten keine fremden Agents an und entfernt Teams", async () => {
      const template = await createTemplate(server, owner, workspaceId);
      const projectId = await createProject(server, owner, workspaceId);
      const team = await instantiate(server, owner, workspaceId, projectId, template.id);
      const unknownAgent = "11111111-1111-4111-8111-111111111111";
      const res = await server.request("PUT", `${teamsPath(projectId)}/${team.id}`, {
        body: teamBody({ agents: [{ id: unknownAgent, ...agentBody("x") }] }),
        cookie: owner,
      });
      expect(res.status).toBe(400);

      expect((await server.request("DELETE", `${teamsPath(projectId)}/${team.id}`, { body: {}, cookie: owner })).status).toBe(200);
      expect(ProjectTeamListResponse.parse((await server.request("GET", teamsPath(projectId), { cookie: owner })).body).teams).toHaveLength(0);
    });

    it("zeigt Projekt-Teams nur Mitgliedern des Workspace", async () => {
      const projectId = await createProject(server, owner, workspaceId);
      const other = await server.request("POST", "/api/workspaces", { body: { name: "Anderer" }, cookie: owner });
      const stranger = await registerMember(server, owner, idOf(other.body), "member", "fremd@example.com");
      expect((await server.request("GET", teamsPath(projectId), { cookie: stranger.cookie })).status).toBe(404);
      const mia = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
      expect((await server.request("GET", teamsPath(projectId), { cookie: mia.cookie })).status).toBe(200);
    });
  });
});
