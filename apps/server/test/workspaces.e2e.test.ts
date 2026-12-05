import { AuditListResponse, WorkspaceDetail, WorkspaceListResponse, WorkspaceMember, WorkspaceSummary } from "@orca/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { databaseUrl, registerMember, setupAdmin, startServer, type TestServer } from "./helpers.js";

process.env["ORCA_LOGIN_RATE_LIMIT"] = "1000";

const UNKNOWN_ID = "6f1d1c1e-6a52-4a49-9a31-0a9d3f2b7c11";

describe.skipIf(databaseUrl === undefined)("Workspaces und Rollen (mit Postgres)", () => {
  let server: TestServer;
  let owner: string;
  let workspaceId: string;
  let ownerId: string;

  beforeAll(async () => {
    server = await startServer();
  });

  afterAll(async () => {
    await server.close();
  });

  beforeEach(async () => {
    await server.truncate();
    ({ cookie: owner, workspaceId } = await setupAdmin(server));
    const [row] = await server.sql`SELECT id FROM users`;
    ownerId = String(row?.["id"]);
  });

  const members = (id = workspaceId) => `/api/workspaces/${id}/members`;

  it("erstellt einen Workspace; der Ersteller wird Owner und kann zwischen Workspaces wechseln", async () => {
    const res = await server.request("POST", "/api/workspaces", { body: { name: "  Zweiter  " }, cookie: owner });
    expect(res.status).toBe(201);
    expect(WorkspaceSummary.parse(res.body)).toMatchObject({ name: "Zweiter", role: "owner" });
    const list = WorkspaceListResponse.parse((await server.request("GET", "/api/workspaces", { cookie: owner })).body);
    expect(list.workspaces.map((w) => w.name)).toEqual(["Erster Workspace", "Zweiter"]);
  });

  it("validiert den Workspace-Namen", async () => {
    expect((await server.request("POST", "/api/workspaces", { body: { name: " " }, cookie: owner })).status).toBe(400);
    expect((await server.request("POST", "/api/workspaces", { body: { name: "x".repeat(101) }, cookie: owner })).status).toBe(400);
    expect((await server.request("POST", "/api/workspaces", { body: { name: "X" } })).status).toBe(401);
  });

  it("liefert Details mit Mitgliedern und eigener Rolle; Nicht-Mitglieder und ungültige IDs bekommen 404", async () => {
    const member = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
    const detail = WorkspaceDetail.parse((await server.request("GET", `/api/workspaces/${workspaceId}`, { cookie: member.cookie })).body);
    expect(detail.role).toBe("member");
    expect(detail.members.map((m) => `${m.email}:${m.role}`).sort()).toEqual(["admin@example.com:owner", "mia@example.com:member"]);

    const other = WorkspaceSummary.parse((await server.request("POST", "/api/workspaces", { body: { name: "Privat" }, cookie: owner })).body);
    expect((await server.request("GET", `/api/workspaces/${other.id}`, { cookie: member.cookie })).status).toBe(404);
    expect((await server.request("GET", `/api/workspaces/${UNKNOWN_ID}`, { cookie: owner })).status).toBe(404);
    expect((await server.request("GET", "/api/workspaces/kein-uuid", { cookie: owner })).status).toBe(404);
    expect((await server.request("GET", `/api/workspaces/${workspaceId}`)).status).toBe(401);
  });

  it("lässt Owner und Admins Rollen ändern und schreibt Audit-Einträge", async () => {
    const mia = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
    const res = await server.request("PATCH", `${members()}/${mia.userId}`, { body: { role: "admin" }, cookie: owner });
    expect(res.status).toBe(200);
    expect(WorkspaceMember.parse(res.body)).toMatchObject({ userId: mia.userId, role: "admin" });
    // Gleiche Rolle noch einmal: kein neuer Audit-Eintrag.
    await server.request("PATCH", `${members()}/${mia.userId}`, { body: { role: "admin" }, cookie: owner });
    const entries = AuditListResponse.parse((await server.request("GET", `/api/workspaces/${workspaceId}/audit`, { cookie: owner })).body).entries;
    const changed = entries.filter((e) => e.action === "member.role_changed");
    expect(changed).toHaveLength(1);
    expect(changed[0]?.target).toEqual({ userId: mia.userId, from: "member", to: "admin" });
    expect(changed[0]?.actor?.displayName).toBe("Ada Admin");
  });

  it("verbietet Members das Verwalten (403) und lehnt ungültige Rollen mit 400 ab", async () => {
    const mia = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
    const max = await registerMember(server, owner, workspaceId, "member", "max@example.com");
    expect((await server.request("PATCH", `${members()}/${max.userId}`, { body: { role: "admin" }, cookie: mia.cookie })).status).toBe(403);
    expect((await server.request("DELETE", `${members()}/${max.userId}`, { body: {}, cookie: mia.cookie })).status).toBe(403);
    expect((await server.request("GET", `/api/workspaces/${workspaceId}/audit`, { cookie: mia.cookie })).status).toBe(403);
    expect((await server.request("PATCH", `${members()}/${max.userId}`, { body: { role: "boss" }, cookie: owner })).status).toBe(400);
  });

  it("erlaubt nur Owner, Owner zu ernennen oder zu ändern", async () => {
    const adm = await registerMember(server, owner, workspaceId, "admin", "adm@example.com");
    const mia = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
    expect((await server.request("PATCH", `${members()}/${mia.userId}`, { body: { role: "owner" }, cookie: adm.cookie })).status).toBe(403);
    expect((await server.request("PATCH", `${members()}/${ownerId}`, { body: { role: "member" }, cookie: adm.cookie })).status).toBe(403);
    expect((await server.request("DELETE", `${members()}/${ownerId}`, { body: {}, cookie: adm.cookie })).status).toBe(403);
    // Admins verwalten Members und Admins.
    expect((await server.request("PATCH", `${members()}/${mia.userId}`, { body: { role: "admin" }, cookie: adm.cookie })).status).toBe(200);
    // Owner ernennt einen zweiten Owner.
    expect((await server.request("PATCH", `${members()}/${adm.userId}`, { body: { role: "owner" }, cookie: owner })).status).toBe(200);
  });

  it("schützt den letzten Owner vor Herabstufung und Entfernung, auch bei Selbst-Aktionen", async () => {
    const adm = await registerMember(server, owner, workspaceId, "admin", "adm@example.com");
    const demote = await server.request("PATCH", `${members()}/${ownerId}`, { body: { role: "admin" }, cookie: owner });
    expect(demote.status).toBe(409);
    const remove = await server.request("DELETE", `${members()}/${ownerId}`, { body: {}, cookie: owner });
    expect(remove.status).toBe(409);
    expect(await server.sql`SELECT 1 FROM workspace_members WHERE role = 'owner'`).toHaveLength(1);

    // Mit einem zweiten Owner geht beides, bis wieder nur einer übrig ist.
    expect((await server.request("PATCH", `${members()}/${adm.userId}`, { body: { role: "owner" }, cookie: owner })).status).toBe(200);
    expect((await server.request("PATCH", `${members()}/${ownerId}`, { body: { role: "member" }, cookie: owner })).status).toBe(200);
    expect((await server.request("DELETE", `${members()}/${adm.userId}`, { body: {}, cookie: adm.cookie })).status).toBe(409);
  });

  it("lässt bei gleichzeitiger Herabstufung beider Owner genau einen Owner übrig", async () => {
    const adm = await registerMember(server, owner, workspaceId, "admin", "adm@example.com");
    await server.request("PATCH", `${members()}/${adm.userId}`, { body: { role: "owner" }, cookie: owner });
    const results = await Promise.all([
      server.request("PATCH", `${members()}/${adm.userId}`, { body: { role: "member" }, cookie: owner }),
      server.request("PATCH", `${members()}/${ownerId}`, { body: { role: "member" }, cookie: adm.cookie }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await server.sql`SELECT 1 FROM workspace_members WHERE role = 'owner'`).toHaveLength(1);
  });

  it("entfernt Mitglieder, protokolliert das und gibt ihnen danach 404", async () => {
    const mia = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
    const res = await server.request("DELETE", `${members()}/${mia.userId}`, { body: {}, cookie: owner });
    expect(res.status).toBe(200);
    expect((await server.request("GET", `/api/workspaces/${workspaceId}`, { cookie: mia.cookie })).status).toBe(404);
    expect((await server.request("DELETE", `${members()}/${mia.userId}`, { body: {}, cookie: owner })).status).toBe(404);
    const entries = AuditListResponse.parse((await server.request("GET", `/api/workspaces/${workspaceId}/audit`, { cookie: owner })).body).entries;
    expect(entries.find((e) => e.action === "member.removed")?.target).toEqual({ userId: mia.userId, role: "member" });
  });

  it("sortiert das Audit-Log mit den neuesten Einträgen zuerst", async () => {
    const mia = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
    await server.request("PATCH", `${members()}/${mia.userId}`, { body: { role: "admin" }, cookie: owner });
    const entries = AuditListResponse.parse((await server.request("GET", `/api/workspaces/${workspaceId}/audit`, { cookie: owner })).body).entries;
    expect(entries[0]?.action).toBe("member.role_changed");
    expect(entries.at(-1)?.action).toBe("invitation.created");
  });
});
