import { createHash } from "node:crypto";
import { LogoutResponse, SetupStatus, UserProfile, WorkspaceListResponse } from "@orca/protocol";
import { z } from "zod";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { databaseUrl, startServer, type TestServer, validSetup } from "./helpers.js";

process.env["ORCA_LOGIN_RATE_LIMIT"] = "1000";

const ValidationError = z.object({ issues: z.array(z.object({ path: z.string(), message: z.string() })) });

const adminLogin = { email: "admin@example.com", password: validSetup.password };

describe.skipIf(databaseUrl === undefined)("Setup and authentication (with Postgres)", () => {
  let server: TestServer;

  beforeAll(async () => {
    server = await startServer();
  });

  afterAll(async () => {
    await server.close();
  });

  beforeEach(async () => {
    await server.truncate();
  });

  async function runSetup(): Promise<string> {
    const res = await server.request("POST", "/api/setup", { body: validSetup });
    expect(res.status).toBe(201);
    if (res.cookie === undefined) {
      throw new Error("Setup set no cookie");
    }
    return res.cookie;
  }

  describe("Setup", () => {
    it("reports that the setup is needed, and afterwards that it is done", async () => {
      const before = await server.request("GET", "/api/setup/status");
      expect(SetupStatus.parse(before.body)).toEqual({ setupRequired: true, setupTokenRequired: false });
      await runSetup();
      const after = await server.request("GET", "/api/setup/status");
      expect(SetupStatus.parse(after.body)).toEqual({ setupRequired: false, setupTokenRequired: false });
    });

    it("creates admin, workspace and settings and signs the admin in", async () => {
      const res = await server.request("POST", "/api/setup", { body: validSetup });
      expect(res.status).toBe(201);
      const user = UserProfile.parse(res.body);
      expect(user).toMatchObject({ email: "admin@example.com", displayName: "Ada Admin", isInstanceAdmin: true });

      const cookie = res.setCookies[0] ?? "";
      expect(cookie).toMatch(/^orca_session=[A-Za-z0-9_-]{43};/);
      expect(cookie).toContain("HttpOnly");
      expect(cookie).toContain("SameSite=Lax");
      expect(cookie).toContain("Path=/");
      expect(cookie).not.toContain("Secure"); // only in production

      const settings = await server.sql`SELECT instance_name, public_url, registration_mode, setup_completed_at FROM instance_settings`;
      expect(settings).toHaveLength(1);
      expect(settings[0]).toMatchObject({ instance_name: "Test instance", public_url: "http://localhost:3000", registration_mode: "invite_only" });
      expect(settings[0]?.["setup_completed_at"]).toBeInstanceOf(Date);

      const stored = await server.sql`SELECT password_hash FROM users WHERE email = 'admin@example.com'`;
      expect(String(stored[0]?.["password_hash"])).toMatch(/^\$argon2id\$/);

      const me = await server.request("GET", "/api/auth/me", { cookie: res.cookie ?? "" });
      expect(me.status).toBe(200);
      expect(UserProfile.parse(me.body)).toEqual(user);

      const workspaces = await server.request("GET", "/api/workspaces", { cookie: res.cookie ?? "" });
      expect(WorkspaceListResponse.parse(workspaces.body).workspaces.map(({ name, role }) => ({ name, role }))).toEqual([
        { name: "First workspace", role: "owner" },
      ]);
    });

    it("stores only the SHA-256 of the session token", async () => {
      const cookie = await runSetup();
      const token = cookie.slice("orca_session=".length);
      const rows = await server.sql`SELECT id FROM sessions`;
      expect(rows).toHaveLength(1);
      expect(rows[0]?.["id"]).toBe(createHash("sha256").update(token).digest("hex"));
    });

    it("answers a second setup with 409 and changes nothing", async () => {
      await runSetup();
      const again = await server.request("POST", "/api/setup", {
        body: { ...validSetup, adminEmail: "second@example.com", instanceName: "Other" },
      });
      expect(again.status).toBe(409);
      expect(await server.sql`SELECT 1 FROM users`).toHaveLength(1);
      expect(await server.sql`SELECT 1 FROM instance_settings`).toHaveLength(1);
    });

    it("lets exactly one of parallel setups win", async () => {
      const results = await Promise.all(
        ["a@example.com", "b@example.com", "c@example.com"].map((adminEmail) =>
          server.request("POST", "/api/setup", { body: { ...validSetup, adminEmail } }),
        ),
      );
      expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
      expect(await server.sql`SELECT 1 FROM users`).toHaveLength(1);
      expect(await server.sql`SELECT 1 FROM workspaces`).toHaveLength(1);
    });

    it("rejects invalid bodies with 400 and an error list", async () => {
      const res = await server.request("POST", "/api/setup", {
        body: { ...validSetup, password: "short", adminEmail: "no-email", publicUrl: "ftp://x" },
      });
      expect(res.status).toBe(400);
      const paths = ValidationError.parse(res.body).issues.map((i) => i.path).sort();
      expect(paths).toEqual(["adminEmail", "password", "publicUrl"]);
      expect(await server.sql`SELECT 1 FROM users`).toHaveLength(0);
    });

    it("rejects a missing body with 400", async () => {
      const res = await server.request("POST", "/api/setup", { body: "" });
      expect(res.status).toBe(400);
    });

    it("rejects content types other than JSON with 415 (CSRF protection)", async () => {
      for (const contentType of ["text/plain", "application/x-www-form-urlencoded", null]) {
        const res = await server.request("POST", "/api/setup", { body: JSON.stringify(validSetup), contentType });
        expect(res.status).toBe(415);
      }
      expect(await server.sql`SELECT 1 FROM users`).toHaveLength(0);
    });
  });

  describe("Login", () => {
    beforeEach(async () => {
      await runSetup();
    });

    it("answers a wrong password with 401 without a cookie", async () => {
      const res = await server.request("POST", "/api/auth/login", { body: { ...adminLogin, password: "wrong-password" } });
      expect(res.status).toBe(401);
      expect(res.setCookies).toEqual([]);
    });

    it("answers an unknown email with 401", async () => {
      const res = await server.request("POST", "/api/auth/login", { body: { email: "nobody@example.com", password: "something-long-enough" } });
      expect(res.status).toBe(401);
    });

    it("signs in with correct data (email case-insensitive)", async () => {
      const res = await server.request("POST", "/api/auth/login", { body: { ...adminLogin, email: " ADMIN@example.COM" } });
      expect(res.status).toBe(200);
      expect(UserProfile.parse(res.body).email).toBe("admin@example.com");
      expect(res.cookie).toMatch(/^orca_session=/);
      expect(await server.sql`SELECT 1 FROM sessions`).toHaveLength(2);
    });

    it("rejects invalid login bodies with 400", async () => {
      for (const body of [{}, { email: "x" }, { email: "admin@example.com" }, { email: "admin@example.com", password: "" }, "not-a-json-object"]) {
        const res = await server.request("POST", "/api/auth/login", { body });
        expect(res.status, JSON.stringify(body)).toBe(400);
      }
    });
  });

  describe("Sessions", () => {
    it("me returns 401 without a cookie and with an invalid cookie, with a cookie the profile", async () => {
      const cookie = await runSetup();
      expect((await server.request("GET", "/api/auth/me")).status).toBe(401);
      expect((await server.request("GET", "/api/auth/me", { cookie: "orca_session=does-not-exist" })).status).toBe(401);
      const ok = await server.request("GET", "/api/auth/me", { cookie });
      expect(ok.status).toBe(200);
      expect(UserProfile.parse(ok.body).email).toBe("admin@example.com");
    });

    it("protects /api/workspaces but leaves /api/health public", async () => {
      expect((await server.request("GET", "/api/workspaces")).status).toBe(401);
      expect((await server.request("GET", "/api/health")).status).toBe(200);
    });

    it("logout invalidates the session and deletes the cookie", async () => {
      const cookie = await runSetup();
      const out = await server.request("POST", "/api/auth/logout", { body: {}, cookie });
      expect(out.status).toBe(200);
      expect(LogoutResponse.parse(out.body)).toEqual({ ok: true });
      expect(out.setCookies[0]).toMatch(/^orca_session=;.*Expires=Thu, 01 Jan 1970/);
      expect((await server.request("GET", "/api/auth/me", { cookie })).status).toBe(401);
      expect(await server.sql`SELECT 1 FROM sessions`).toHaveLength(0);
    });

    it("logout requires sign-in", async () => {
      expect((await server.request("POST", "/api/auth/logout", { body: {} })).status).toBe(401);
    });

    it("logout-all ends all sessions of the user, but none of others", async () => {
      const first = await runSetup();
      const second = (await server.request("POST", "/api/auth/login", { body: adminLogin })).cookie ?? "";
      const [admin] = await server.sql`SELECT id FROM users`;
      await server.sql`INSERT INTO users (email, display_name, handle, password_hash) VALUES ('other@example.com', 'Other', 'other', 'x')`;
      const [other] = await server.sql`SELECT id FROM users WHERE email = 'other@example.com'`;
      await server.sql`INSERT INTO sessions (id, user_id, expires_at) VALUES ('foreign', ${String(other?.["id"])}, now() + interval '1 day')`;
      expect(admin).toBeDefined();

      const res = await server.request("POST", "/api/auth/logout-all", { body: {}, cookie: first });
      expect(res.status).toBe(200);
      expect((await server.request("GET", "/api/auth/me", { cookie: first })).status).toBe(401);
      expect((await server.request("GET", "/api/auth/me", { cookie: second })).status).toBe(401);
      expect(await server.sql`SELECT id FROM sessions`).toEqual([{ id: "foreign" }]);
    });

    it("rejects expired sessions", async () => {
      const cookie = await runSetup();
      await server.sql`UPDATE sessions SET expires_at = now() - interval '1 second'`;
      expect((await server.request("GET", "/api/auth/me", { cookie })).status).toBe(401);
    });

    it("extends active sessions on a sliding basis and renews the cookie", async () => {
      const cookie = await runSetup();
      await server.sql`UPDATE sessions SET last_seen_at = now() - interval '1 hour', expires_at = now() + interval '1 day'`;
      const res = await server.request("GET", "/api/auth/me", { cookie });
      expect(res.status).toBe(200);
      expect(res.setCookies[0]).toMatch(/^orca_session=/);
      const [row] = await server.sql`SELECT extract(epoch FROM (expires_at - now())) AS remaining, extract(epoch FROM (now() - last_seen_at)) AS idle FROM sessions`;
      expect(Number(row?.["remaining"])).toBeGreaterThan(29 * 24 * 3600);
      expect(Number(row?.["idle"])).toBeLessThan(60);
    });

    it("deletes sessions with the user (ON DELETE CASCADE)", async () => {
      await runSetup();
      await server.sql`DELETE FROM users`;
      expect(await server.sql`SELECT 1 FROM sessions`).toHaveLength(0);
      expect(await server.sql`SELECT 1 FROM workspace_members`).toHaveLength(0);
    });
  });
});
