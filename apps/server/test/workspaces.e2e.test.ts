import { AuditListResponse, WorkspaceDetail, WorkspaceListResponse, WorkspaceMember, WorkspaceSummary } from "@orca/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { databaseUrl, registerMember, setupAdmin, startServer, type TestServer } from "./helpers.js";

process.env["ORCA_LOGIN_RATE_LIMIT"] = "1000";

const UNKNOWN_ID = "6f1d1c1e-6a52-4a49-9a31-0a9d3f2b7c11";

describe.skipIf(databaseUrl === undefined)("Workspaces and roles (with Postgres)", () => {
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

  it("creates a workspace; the creator becomes owner and can switch between workspaces", async () => {
    const res = await server.request("POST", "/api/workspaces", { body: { name: "  Second  " }, cookie: owner });
    expect(res.status).toBe(201);
    expect(WorkspaceSummary.parse(res.body)).toMatchObject({ name: "Second", role: "owner" });
    const list = WorkspaceListResponse.parse((await server.request("GET", "/api/workspaces", { cookie: owner })).body);
    expect(list.workspaces.map((w) => w.name)).toEqual(["First workspace", "Second"]);
  });

  it("validates the workspace name", async () => {
    expect((await server.request("POST", "/api/workspaces", { body: { name: " " }, cookie: owner })).status).toBe(400);
    expect((await server.request("POST", "/api/workspaces", { body: { name: "x".repeat(101) }, cookie: owner })).status).toBe(400);
    expect((await server.request("POST", "/api/workspaces", { body: { name: "X" } })).status).toBe(401);
  });

  it("returns details with members and own role; non-members and invalid IDs get 404", async () => {
    const member = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
    const detail = WorkspaceDetail.parse((await server.request("GET", `/api/workspaces/${workspaceId}`, { cookie: member.cookie })).body);
    expect(detail.role).toBe("member");
    expect(detail.members.map((m) => `${m.email}:${m.role}`).sort()).toEqual(["admin@example.com:owner", "mia@example.com:member"]);

    const other = WorkspaceSummary.parse((await server.request("POST", "/api/workspaces", { body: { name: "Private" }, cookie: owner })).body);
    expect((await server.request("GET", `/api/workspaces/${other.id}`, { cookie: member.cookie })).status).toBe(404);
    expect((await server.request("GET", `/api/workspaces/${UNKNOWN_ID}`, { cookie: owner })).status).toBe(404);
    expect((await server.request("GET", "/api/workspaces/not-a-uuid", { cookie: owner })).status).toBe(404);
    expect((await server.request("GET", `/api/workspaces/${workspaceId}`)).status).toBe(401);
  });

  it("lets owners and admins change roles and writes audit entries", async () => {
    const mia = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
    const res = await server.request("PATCH", `${members()}/${mia.userId}`, { body: { role: "admin" }, cookie: owner });
    expect(res.status).toBe(200);
    expect(WorkspaceMember.parse(res.body)).toMatchObject({ userId: mia.userId, role: "admin" });
    // Same role again: no new audit entry.
    await server.request("PATCH", `${members()}/${mia.userId}`, { body: { role: "admin" }, cookie: owner });
    const entries = AuditListResponse.parse((await server.request("GET", `/api/workspaces/${workspaceId}/audit`, { cookie: owner })).body).entries;
    const changed = entries.filter((e) => e.action === "member.role_changed");
    expect(changed).toHaveLength(1);
    expect(changed[0]?.target).toEqual({ userId: mia.userId, from: "member", to: "admin" });
    expect(changed[0]?.actor?.displayName).toBe("Ada Admin");
  });

  it("forbids members from managing (403) and rejects invalid roles with 400", async () => {
    const mia = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
    const max = await registerMember(server, owner, workspaceId, "member", "max@example.com");
    expect((await server.request("PATCH", `${members()}/${max.userId}`, { body: { role: "admin" }, cookie: mia.cookie })).status).toBe(403);
    expect((await server.request("DELETE", `${members()}/${max.userId}`, { body: {}, cookie: mia.cookie })).status).toBe(403);
    expect((await server.request("GET", `/api/workspaces/${workspaceId}/audit`, { cookie: mia.cookie })).status).toBe(403);
    expect((await server.request("PATCH", `${members()}/${max.userId}`, { body: { role: "boss" }, cookie: owner })).status).toBe(400);
  });

  it("allows only owners to appoint or change owners", async () => {
    const adm = await registerMember(server, owner, workspaceId, "admin", "adm@example.com");
    const mia = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
    expect((await server.request("PATCH", `${members()}/${mia.userId}`, { body: { role: "owner" }, cookie: adm.cookie })).status).toBe(403);
    expect((await server.request("PATCH", `${members()}/${ownerId}`, { body: { role: "member" }, cookie: adm.cookie })).status).toBe(403);
    expect((await server.request("DELETE", `${members()}/${ownerId}`, { body: {}, cookie: adm.cookie })).status).toBe(403);
    // Admins manage members and admins.
    expect((await server.request("PATCH", `${members()}/${mia.userId}`, { body: { role: "admin" }, cookie: adm.cookie })).status).toBe(200);
    // The owner appoints a second owner.
    expect((await server.request("PATCH", `${members()}/${adm.userId}`, { body: { role: "owner" }, cookie: owner })).status).toBe(200);
  });

  it("protects the last owner from demotion and removal, also for self-actions", async () => {
    const adm = await registerMember(server, owner, workspaceId, "admin", "adm@example.com");
    const demote = await server.request("PATCH", `${members()}/${ownerId}`, { body: { role: "admin" }, cookie: owner });
    expect(demote.status).toBe(409);
    const remove = await server.request("DELETE", `${members()}/${ownerId}`, { body: {}, cookie: owner });
    expect(remove.status).toBe(409);
    expect(await server.sql`SELECT 1 FROM workspace_members WHERE role = 'owner'`).toHaveLength(1);

    // With a second owner both work, until only one is left again.
    expect((await server.request("PATCH", `${members()}/${adm.userId}`, { body: { role: "owner" }, cookie: owner })).status).toBe(200);
    expect((await server.request("PATCH", `${members()}/${ownerId}`, { body: { role: "member" }, cookie: owner })).status).toBe(200);
    expect((await server.request("DELETE", `${members()}/${adm.userId}`, { body: {}, cookie: adm.cookie })).status).toBe(409);
  });

  it("leaves exactly one owner when both owners are demoted at the same time", async () => {
    const adm = await registerMember(server, owner, workspaceId, "admin", "adm@example.com");
    await server.request("PATCH", `${members()}/${adm.userId}`, { body: { role: "owner" }, cookie: owner });
    const results = await Promise.all([
      server.request("PATCH", `${members()}/${adm.userId}`, { body: { role: "member" }, cookie: owner }),
      server.request("PATCH", `${members()}/${ownerId}`, { body: { role: "member" }, cookie: adm.cookie }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await server.sql`SELECT 1 FROM workspace_members WHERE role = 'owner'`).toHaveLength(1);
  });

  it("removes members, logs it and gives them 404 afterwards", async () => {
    const mia = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
    const res = await server.request("DELETE", `${members()}/${mia.userId}`, { body: {}, cookie: owner });
    expect(res.status).toBe(200);
    expect((await server.request("GET", `/api/workspaces/${workspaceId}`, { cookie: mia.cookie })).status).toBe(404);
    expect((await server.request("DELETE", `${members()}/${mia.userId}`, { body: {}, cookie: owner })).status).toBe(404);
    const entries = AuditListResponse.parse((await server.request("GET", `/api/workspaces/${workspaceId}/audit`, { cookie: owner })).body).entries;
    expect(entries.find((e) => e.action === "member.removed")?.target).toEqual({ userId: mia.userId, role: "member" });
  });

  it("sorts the audit log with the newest entries first", async () => {
    const mia = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
    await server.request("PATCH", `${members()}/${mia.userId}`, { body: { role: "admin" }, cookie: owner });
    const entries = AuditListResponse.parse((await server.request("GET", `/api/workspaces/${workspaceId}/audit`, { cookie: owner })).body).entries;
    expect(entries[0]?.action).toBe("member.role_changed");
    expect(entries.at(-1)?.action).toBe("invitation.created");
  });
});
