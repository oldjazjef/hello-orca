import { createHash } from "node:crypto";
import {
  AcceptInvitationResponse,
  AuditListResponse,
  InvitationListResponse,
  InvitationPreview,
  UserProfile,
  WorkspaceDetail,
  WorkspaceListResponse,
} from "@orca/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createInvite, databaseUrl, registerMember, setupAdmin, startServer, type TestServer } from "./helpers.js";

process.env["ORCA_LOGIN_RATE_LIMIT"] = "1000";

const newUser = { email: "Neu@Example.com", displayName: "Nora Neu", password: "ein-langes-passwort" };

describe.skipIf(databaseUrl === undefined)("Einladungen (mit Postgres)", () => {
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

  it("erstellt einen Link, speichert nur den Hash und zeigt den Link nie wieder", async () => {
    const invite = await createInvite(server, owner, workspaceId);
    expect(invite.link).toBe(`http://localhost:3000/invite/${invite.token}`);
    expect(invite.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const [row] = await server.sql`SELECT token_hash, role, max_uses, use_count, expires_at - created_at AS lifetime FROM invitations`;
    expect(row?.["token_hash"]).toBe(createHash("sha256").update(invite.token).digest("hex"));
    expect(row).toMatchObject({ role: "member", max_uses: 1, use_count: 0 });
    expect(JSON.stringify(await server.sql`SELECT * FROM invitations`)).not.toContain(invite.token);

    const list = await server.request("GET", `/api/workspaces/${workspaceId}/invitations`, { cookie: owner });
    expect(list.status).toBe(200);
    const parsed = InvitationListResponse.parse(list.body);
    expect(parsed.invitations).toHaveLength(1);
    expect(parsed.invitations[0]).toMatchObject({ status: "active", role: "member", createdByName: "Ada Admin" });
    expect(JSON.stringify(list.body)).not.toContain(invite.token);
  });

  it("verwendet 7 Tage Gültigkeit als Standard", async () => {
    await createInvite(server, owner, workspaceId);
    const [row] = await server.sql`SELECT extract(epoch FROM (expires_at - created_at)) / 86400 AS days FROM invitations`;
    expect(Number(row?.["days"])).toBeCloseTo(7, 1);
  });

  it("zeigt die öffentliche Vorschau: Instanz, Workspace und Registrierungspflicht", async () => {
    const invite = await createInvite(server, owner, workspaceId);
    const anonymous = await server.request("GET", `/api/invitations/${invite.token}`);
    expect(anonymous.status).toBe(200);
    expect(InvitationPreview.parse(anonymous.body)).toEqual({
      instanceName: "Test-Instanz",
      workspaceName: "Erster Workspace",
      requiresRegistration: true,
    });
    const loggedIn = await server.request("GET", `/api/invitations/${invite.token}`, { cookie: owner });
    expect(InvitationPreview.parse(loggedIn.body).requiresRegistration).toBe(false);
  });

  it("antwortet bei unbekanntem Token mit 404", async () => {
    expect((await server.request("GET", "/api/invitations/gibt-es-nicht")).status).toBe(404);
    expect((await server.request("POST", "/api/invitations/gibt-es-nicht/accept", { body: newUser })).status).toBe(404);
  });

  it("nimmt die Einladung als neuer Benutzer an: Konto, Mitgliedschaft und Login", async () => {
    const invite = await createInvite(server, owner, workspaceId, { role: "admin" });
    const res = await server.request("POST", `/api/invitations/${invite.token}/accept`, { body: newUser });
    expect(res.status).toBe(200);
    const accepted = AcceptInvitationResponse.parse(res.body);
    expect(accepted.user).toMatchObject({ email: "neu@example.com", displayName: "Nora Neu", isInstanceAdmin: false });
    expect(accepted.workspaceId).toBe(workspaceId);
    expect(res.cookie).toMatch(/^orca_session=/);

    const me = await server.request("GET", "/api/auth/me", { cookie: res.cookie ?? "" });
    expect(UserProfile.parse(me.body).email).toBe("neu@example.com");
    const workspaces = await server.request("GET", "/api/workspaces", { cookie: res.cookie ?? "" });
    expect(WorkspaceListResponse.parse(workspaces.body).workspaces).toEqual([{ id: workspaceId, name: "Erster Workspace", role: "admin" }]);
    const detail = await server.request("GET", `/api/workspaces/${workspaceId}`, { cookie: res.cookie ?? "" });
    expect(WorkspaceDetail.parse(detail.body).members.map((m) => m.role).sort()).toEqual(["admin", "owner"]);

    const login = await server.request("POST", "/api/auth/login", { body: { email: "neu@example.com", password: newUser.password } });
    expect(login.status).toBe(200);
    const [row] = await server.sql`SELECT use_count FROM invitations`;
    expect(row?.["use_count"]).toBe(1);
  });

  it("lehnt eine ungültige Registrierung mit 400 ab und verbraucht nichts", async () => {
    const invite = await createInvite(server, owner, workspaceId);
    for (const body of [{}, { email: "x", displayName: "", password: "kurz" }]) {
      expect((await server.request("POST", `/api/invitations/${invite.token}/accept`, { body })).status).toBe(400);
    }
    const [row] = await server.sql`SELECT use_count FROM invitations`;
    expect(row?.["use_count"]).toBe(0);
    expect(await server.sql`SELECT 1 FROM users`).toHaveLength(1);
  });

  it("antwortet bei bereits verwendeter Einladung mit 410 (Einmal-Link)", async () => {
    const invite = await createInvite(server, owner, workspaceId);
    expect((await server.request("POST", `/api/invitations/${invite.token}/accept`, { body: newUser })).status).toBe(200);
    const second = await server.request("POST", `/api/invitations/${invite.token}/accept`, {
      body: { ...newUser, email: "zweite@example.com" },
    });
    expect(second.status).toBe(410);
    expect((await server.request("GET", `/api/invitations/${invite.token}`)).status).toBe(410);
    expect(await server.sql`SELECT 1 FROM users WHERE email = 'zweite@example.com'`).toHaveLength(0);
    const list = InvitationListResponse.parse((await server.request("GET", `/api/workspaces/${workspaceId}/invitations`, { cookie: owner })).body);
    expect(list.invitations[0]?.status).toBe("exhausted");
  });

  it("antwortet bei abgelaufener Einladung mit 410", async () => {
    const invite = await createInvite(server, owner, workspaceId);
    await server.sql`UPDATE invitations SET expires_at = now() - interval '1 second'`;
    expect((await server.request("GET", `/api/invitations/${invite.token}`)).status).toBe(410);
    expect((await server.request("POST", `/api/invitations/${invite.token}/accept`, { body: newUser })).status).toBe(410);
    expect(await server.sql`SELECT 1 FROM users`).toHaveLength(1);
  });

  it("widerruft Einladungen (410 danach), einmalig im Audit-Log", async () => {
    const invite = await createInvite(server, owner, workspaceId);
    const revoke = await server.request("DELETE", `/api/workspaces/${workspaceId}/invitations/${invite.id}`, { body: {}, cookie: owner });
    expect(revoke.status).toBe(200);
    expect(await server.request("DELETE", `/api/workspaces/${workspaceId}/invitations/${invite.id}`, { body: {}, cookie: owner })).toMatchObject({ status: 200 });
    expect((await server.request("POST", `/api/invitations/${invite.token}/accept`, { body: newUser })).status).toBe(410);
    const [count] = await server.sql`SELECT count(*)::int AS n FROM audit_log WHERE action = 'invitation.revoked'`;
    expect(count?.["n"]).toBe(1);
    const unknown = await server.request("DELETE", `/api/workspaces/${workspaceId}/invitations/6f1d1c1e-6a52-4a49-9a31-0a9d3f2b7c11`, { body: {}, cookie: owner });
    expect(unknown.status).toBe(404);
  });

  it("lässt angemeldete Benutzer beitreten und meldet bei bestehender Mitgliedschaft 409 ohne Verbrauch", async () => {
    const second = await server.request("POST", "/api/workspaces", { body: { name: "Zweiter" }, cookie: owner });
    expect(second.status).toBe(201);
    const member = await registerMember(server, owner, workspaceId, "member", "mia@example.com");

    const secondId = WorkspaceListResponse.parse((await server.request("GET", "/api/workspaces", { cookie: owner })).body).workspaces.find(
      (w) => w.name === "Zweiter",
    )?.id;
    expect(secondId).toBeDefined();
    const invite = await createInvite(server, owner, secondId ?? "", { maxUses: 2 });
    const join = await server.request("POST", `/api/invitations/${invite.token}/accept`, { body: {}, cookie: member.cookie });
    expect(join.status).toBe(200);
    expect(res(join).workspaceName).toBe("Zweiter");
    expect(join.setCookies).toEqual([]);

    const again = await server.request("POST", `/api/invitations/${invite.token}/accept`, { body: {}, cookie: member.cookie });
    expect(again.status).toBe(409);
    const [row] = await server.sql`SELECT use_count FROM invitations WHERE id = ${invite.id}`;
    expect(row?.["use_count"]).toBe(1);
  });

  it("lehnt Registrierung mit einer bereits vergebenen E-Mail-Adresse mit 409 ab", async () => {
    const invite = await createInvite(server, owner, workspaceId);
    const res = await server.request("POST", `/api/invitations/${invite.token}/accept`, { body: { ...newUser, email: "ADMIN@example.com" } });
    expect(res.status).toBe(409);
    const [row] = await server.sql`SELECT use_count FROM invitations`;
    expect(row?.["use_count"]).toBe(0);
  });

  it("zählt Nutzungen bei parallelen Annahmen nie über max_uses", async () => {
    const invite = await createInvite(server, owner, workspaceId, { maxUses: 2 });
    const results = await Promise.all(
      ["a", "b", "c", "d", "e"].map((name) =>
        server.request("POST", `/api/invitations/${invite.token}/accept`, { body: { ...newUser, email: `${name}@example.com` } }),
      ),
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 200, 410, 410, 410]);
    const [row] = await server.sql`SELECT use_count FROM invitations`;
    expect(row?.["use_count"]).toBe(2);
    expect(await server.sql`SELECT 1 FROM users`).toHaveLength(3);
    expect(await server.sql`SELECT 1 FROM workspace_members`).toHaveLength(3);
  });

  it("lehnt Mitglieder und Nicht-Mitglieder beim Erstellen ab (403 bzw. 404)", async () => {
    const member = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
    expect((await server.request("POST", `/api/workspaces/${workspaceId}/invitations`, { body: {}, cookie: member.cookie })).status).toBe(403);
    expect((await server.request("GET", `/api/workspaces/${workspaceId}/invitations`, { cookie: member.cookie })).status).toBe(403);

    // Mitglied eines anderen Workspace, aber nicht dieses Workspace.
    const loner = await registerLoner();
    expect((await server.request("POST", `/api/workspaces/${workspaceId}/invitations`, { body: {}, cookie: loner })).status).toBe(404);
    expect((await server.request("GET", `/api/workspaces/${workspaceId}/invitations`, { cookie: loner })).status).toBe(404);
  });

  it("verlangt eine Anmeldung zum Verwalten", async () => {
    expect((await server.request("POST", `/api/workspaces/${workspaceId}/invitations`, { body: {} })).status).toBe(401);
  });

  it("schreibt Audit-Einträge für Erstellen, Annehmen und Widerrufen", async () => {
    const invite = await createInvite(server, owner, workspaceId);
    await server.request("POST", `/api/invitations/${invite.token}/accept`, { body: newUser });
    const second = await createInvite(server, owner, workspaceId);
    await server.request("DELETE", `/api/workspaces/${workspaceId}/invitations/${second.id}`, { body: {}, cookie: owner });
    const res = await server.request("GET", `/api/workspaces/${workspaceId}/audit`, { cookie: owner });
    expect(res.status).toBe(200);
    const entries = AuditListResponse.parse(res.body).entries;
    expect(entries.map((e) => e.action).sort()).toEqual([
      "invitation.accepted",
      "invitation.created",
      "invitation.created",
      "invitation.revoked",
    ]);
    const accepted = entries.find((e) => e.action === "invitation.accepted");
    expect(accepted?.actor?.displayName).toBe("Nora Neu");
    expect(JSON.stringify(entries)).not.toContain(invite.token);
  });

  async function registerLoner(): Promise<string> {
    // Eigener Workspace-Besitzer ohne Bezug zum ersten Workspace: über eine zweite Einladung in einen separaten Workspace.
    const other = await server.request("POST", "/api/workspaces", { body: { name: "Anderer" }, cookie: owner });
    const otherId = WorkspaceListResponse.parse((await server.request("GET", "/api/workspaces", { cookie: owner })).body).workspaces.find(
      (w) => w.name === "Anderer",
    )?.id;
    expect(other.status).toBe(201);
    const invite = await createInvite(server, owner, otherId ?? "");
    const res = await server.request("POST", `/api/invitations/${invite.token}/accept`, {
      body: { email: "loner@example.com", displayName: "Loner", password: "ein-langes-passwort" },
    });
    return res.cookie ?? "";
  }
});

function res(response: { body: unknown }): AcceptInvitationResponse {
  return AcceptInvitationResponse.parse(response.body);
}
