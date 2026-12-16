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

const newUser = { email: "New@Example.com", displayName: "Nora New", password: "a-long-password" };

describe.skipIf(databaseUrl === undefined)("Invitations (with Postgres)", () => {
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

  it("creates a link, stores only the hash and never shows the link again", async () => {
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

  it("uses 7 days of validity as the default", async () => {
    await createInvite(server, owner, workspaceId);
    const [row] = await server.sql`SELECT extract(epoch FROM (expires_at - created_at)) / 86400 AS days FROM invitations`;
    expect(Number(row?.["days"])).toBeCloseTo(7, 1);
  });

  it("shows the public preview: instance, workspace and registration requirement", async () => {
    const invite = await createInvite(server, owner, workspaceId);
    const anonymous = await server.request("GET", `/api/invitations/${invite.token}`);
    expect(anonymous.status).toBe(200);
    expect(InvitationPreview.parse(anonymous.body)).toEqual({
      instanceName: "Test instance",
      workspaceName: "First workspace",
      requiresRegistration: true,
    });
    const loggedIn = await server.request("GET", `/api/invitations/${invite.token}`, { cookie: owner });
    expect(InvitationPreview.parse(loggedIn.body).requiresRegistration).toBe(false);
  });

  it("answers an unknown token with 404", async () => {
    expect((await server.request("GET", "/api/invitations/does-not-exist")).status).toBe(404);
    expect((await server.request("POST", "/api/invitations/does-not-exist/accept", { body: newUser })).status).toBe(404);
  });

  it("accepts the invitation as a new user: account, membership and login", async () => {
    const invite = await createInvite(server, owner, workspaceId, { role: "admin" });
    const res = await server.request("POST", `/api/invitations/${invite.token}/accept`, { body: newUser });
    expect(res.status).toBe(200);
    const accepted = AcceptInvitationResponse.parse(res.body);
    expect(accepted.user).toMatchObject({ email: "new@example.com", displayName: "Nora New", isInstanceAdmin: false });
    expect(accepted.workspaceId).toBe(workspaceId);
    expect(res.cookie).toMatch(/^orca_session=/);

    const me = await server.request("GET", "/api/auth/me", { cookie: res.cookie ?? "" });
    expect(UserProfile.parse(me.body).email).toBe("new@example.com");
    const workspaces = await server.request("GET", "/api/workspaces", { cookie: res.cookie ?? "" });
    expect(WorkspaceListResponse.parse(workspaces.body).workspaces).toEqual([{ id: workspaceId, name: "First workspace", role: "admin" }]);
    const detail = await server.request("GET", `/api/workspaces/${workspaceId}`, { cookie: res.cookie ?? "" });
    expect(WorkspaceDetail.parse(detail.body).members.map((m) => m.role).sort()).toEqual(["admin", "owner"]);

    const login = await server.request("POST", "/api/auth/login", { body: { email: "new@example.com", password: newUser.password } });
    expect(login.status).toBe(200);
    const [row] = await server.sql`SELECT use_count FROM invitations`;
    expect(row?.["use_count"]).toBe(1);
  });

  it("rejects an invalid registration with 400 and consumes nothing", async () => {
    const invite = await createInvite(server, owner, workspaceId);
    for (const body of [{}, { email: "x", displayName: "", password: "short" }]) {
      expect((await server.request("POST", `/api/invitations/${invite.token}/accept`, { body })).status).toBe(400);
    }
    const [row] = await server.sql`SELECT use_count FROM invitations`;
    expect(row?.["use_count"]).toBe(0);
    expect(await server.sql`SELECT 1 FROM users`).toHaveLength(1);
  });

  it("answers an already used invitation with 410 (one-time link)", async () => {
    const invite = await createInvite(server, owner, workspaceId);
    expect((await server.request("POST", `/api/invitations/${invite.token}/accept`, { body: newUser })).status).toBe(200);
    const second = await server.request("POST", `/api/invitations/${invite.token}/accept`, {
      body: { ...newUser, email: "second@example.com" },
    });
    expect(second.status).toBe(410);
    expect((await server.request("GET", `/api/invitations/${invite.token}`)).status).toBe(410);
    expect(await server.sql`SELECT 1 FROM users WHERE email = 'second@example.com'`).toHaveLength(0);
    const list = InvitationListResponse.parse((await server.request("GET", `/api/workspaces/${workspaceId}/invitations`, { cookie: owner })).body);
    expect(list.invitations[0]?.status).toBe("exhausted");
  });

  it("answers an expired invitation with 410", async () => {
    const invite = await createInvite(server, owner, workspaceId);
    await server.sql`UPDATE invitations SET expires_at = now() - interval '1 second'`;
    expect((await server.request("GET", `/api/invitations/${invite.token}`)).status).toBe(410);
    expect((await server.request("POST", `/api/invitations/${invite.token}/accept`, { body: newUser })).status).toBe(410);
    expect(await server.sql`SELECT 1 FROM users`).toHaveLength(1);
  });

  it("revokes invitations (410 afterwards), once in the audit log", async () => {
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

  it("lets signed-in users join and reports 409 for an existing membership without consuming", async () => {
    const second = await server.request("POST", "/api/workspaces", { body: { name: "Second" }, cookie: owner });
    expect(second.status).toBe(201);
    const member = await registerMember(server, owner, workspaceId, "member", "mia@example.com");

    const secondId = WorkspaceListResponse.parse((await server.request("GET", "/api/workspaces", { cookie: owner })).body).workspaces.find(
      (w) => w.name === "Second",
    )?.id;
    expect(secondId).toBeDefined();
    const invite = await createInvite(server, owner, secondId ?? "", { maxUses: 2 });
    const join = await server.request("POST", `/api/invitations/${invite.token}/accept`, { body: {}, cookie: member.cookie });
    expect(join.status).toBe(200);
    expect(res(join).workspaceName).toBe("Second");
    expect(join.setCookies).toEqual([]);

    const again = await server.request("POST", `/api/invitations/${invite.token}/accept`, { body: {}, cookie: member.cookie });
    expect(again.status).toBe(409);
    const [row] = await server.sql`SELECT use_count FROM invitations WHERE id = ${invite.id}`;
    expect(row?.["use_count"]).toBe(1);
  });

  it("rejects registration with an already taken email address with 409", async () => {
    const invite = await createInvite(server, owner, workspaceId);
    const res = await server.request("POST", `/api/invitations/${invite.token}/accept`, { body: { ...newUser, email: "ADMIN@example.com" } });
    expect(res.status).toBe(409);
    const [row] = await server.sql`SELECT use_count FROM invitations`;
    expect(row?.["use_count"]).toBe(0);
  });

  it("never counts uses beyond max_uses on parallel acceptances", async () => {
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

  it("rejects members and non-members on creation (403 or 404)", async () => {
    const member = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
    expect((await server.request("POST", `/api/workspaces/${workspaceId}/invitations`, { body: {}, cookie: member.cookie })).status).toBe(403);
    expect((await server.request("GET", `/api/workspaces/${workspaceId}/invitations`, { cookie: member.cookie })).status).toBe(403);

    // Member of another workspace, but not of this workspace.
    const loner = await registerLoner();
    expect((await server.request("POST", `/api/workspaces/${workspaceId}/invitations`, { body: {}, cookie: loner })).status).toBe(404);
    expect((await server.request("GET", `/api/workspaces/${workspaceId}/invitations`, { cookie: loner })).status).toBe(404);
  });

  it("requires sign-in for managing", async () => {
    expect((await server.request("POST", `/api/workspaces/${workspaceId}/invitations`, { body: {} })).status).toBe(401);
  });

  it("writes audit entries for creating, accepting and revoking", async () => {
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
    expect(accepted?.actor?.displayName).toBe("Nora New");
    expect(JSON.stringify(entries)).not.toContain(invite.token);
  });

  async function registerLoner(): Promise<string> {
    // Own workspace owner unrelated to the first workspace: via a second invitation into a separate workspace.
    const other = await server.request("POST", "/api/workspaces", { body: { name: "Other" }, cookie: owner });
    const otherId = WorkspaceListResponse.parse((await server.request("GET", "/api/workspaces", { cookie: owner })).body).workspaces.find(
      (w) => w.name === "Other",
    )?.id;
    expect(other.status).toBe(201);
    const invite = await createInvite(server, owner, otherId ?? "");
    const res = await server.request("POST", `/api/invitations/${invite.token}/accept`, {
      body: { email: "loner@example.com", displayName: "Loner", password: "a-long-password" },
    });
    return res.cookie ?? "";
  }
});

function res(response: { body: unknown }): AcceptInvitationResponse {
  return AcceptInvitationResponse.parse(response.body);
}
