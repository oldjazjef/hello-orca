import { createHash } from "node:crypto";
import { LogoutResponse, SetupStatus, UserProfile, WorkspaceListResponse } from "@orca/protocol";
import { z } from "zod";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { databaseUrl, startServer, type TestServer, validSetup } from "./helpers.js";

process.env["ORCA_LOGIN_RATE_LIMIT"] = "1000";

const ValidationError = z.object({ issues: z.array(z.object({ path: z.string(), message: z.string() })) });

const adminLogin = { email: "admin@example.com", password: validSetup.password };

describe.skipIf(databaseUrl === undefined)("Setup und Authentifizierung (mit Postgres)", () => {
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
      throw new Error("Setup hat kein Cookie gesetzt");
    }
    return res.cookie;
  }

  describe("Setup", () => {
    it("meldet, dass die Einrichtung nötig ist, und danach, dass sie fertig ist", async () => {
      const before = await server.request("GET", "/api/setup/status");
      expect(SetupStatus.parse(before.body)).toEqual({ setupRequired: true, setupTokenRequired: false });
      await runSetup();
      const after = await server.request("GET", "/api/setup/status");
      expect(SetupStatus.parse(after.body)).toEqual({ setupRequired: false, setupTokenRequired: false });
    });

    it("legt Admin, Workspace und Einstellungen an und meldet den Admin an", async () => {
      const res = await server.request("POST", "/api/setup", { body: validSetup });
      expect(res.status).toBe(201);
      const user = UserProfile.parse(res.body);
      expect(user).toMatchObject({ email: "admin@example.com", displayName: "Ada Admin", isInstanceAdmin: true });

      const cookie = res.setCookies[0] ?? "";
      expect(cookie).toMatch(/^orca_session=[A-Za-z0-9_-]{43};/);
      expect(cookie).toContain("HttpOnly");
      expect(cookie).toContain("SameSite=Lax");
      expect(cookie).toContain("Path=/");
      expect(cookie).not.toContain("Secure"); // nur in production

      const settings = await server.sql`SELECT instance_name, public_url, registration_mode, setup_completed_at FROM instance_settings`;
      expect(settings).toHaveLength(1);
      expect(settings[0]).toMatchObject({ instance_name: "Test-Instanz", public_url: "http://localhost:3000", registration_mode: "invite_only" });
      expect(settings[0]?.["setup_completed_at"]).toBeInstanceOf(Date);

      const stored = await server.sql`SELECT password_hash FROM users WHERE email = 'admin@example.com'`;
      expect(String(stored[0]?.["password_hash"])).toMatch(/^\$argon2id\$/);

      const me = await server.request("GET", "/api/auth/me", { cookie: res.cookie ?? "" });
      expect(me.status).toBe(200);
      expect(UserProfile.parse(me.body)).toEqual(user);

      const workspaces = await server.request("GET", "/api/workspaces", { cookie: res.cookie ?? "" });
      expect(WorkspaceListResponse.parse(workspaces.body).workspaces.map(({ name, role }) => ({ name, role }))).toEqual([
        { name: "Erster Workspace", role: "owner" },
      ]);
    });

    it("speichert nur den SHA-256 des Session-Tokens", async () => {
      const cookie = await runSetup();
      const token = cookie.slice("orca_session=".length);
      const rows = await server.sql`SELECT id FROM sessions`;
      expect(rows).toHaveLength(1);
      expect(rows[0]?.["id"]).toBe(createHash("sha256").update(token).digest("hex"));
    });

    it("antwortet beim zweiten Setup mit 409 und ändert nichts", async () => {
      await runSetup();
      const again = await server.request("POST", "/api/setup", {
        body: { ...validSetup, adminEmail: "zweiter@example.com", instanceName: "Andere" },
      });
      expect(again.status).toBe(409);
      expect(await server.sql`SELECT 1 FROM users`).toHaveLength(1);
      expect(await server.sql`SELECT 1 FROM instance_settings`).toHaveLength(1);
    });

    it("lässt bei parallelen Setups genau eines gewinnen", async () => {
      const results = await Promise.all(
        ["a@example.com", "b@example.com", "c@example.com"].map((adminEmail) =>
          server.request("POST", "/api/setup", { body: { ...validSetup, adminEmail } }),
        ),
      );
      expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
      expect(await server.sql`SELECT 1 FROM users`).toHaveLength(1);
      expect(await server.sql`SELECT 1 FROM workspaces`).toHaveLength(1);
    });

    it("lehnt ungültige Bodies mit 400 und Fehlerliste ab", async () => {
      const res = await server.request("POST", "/api/setup", {
        body: { ...validSetup, password: "kurz", adminEmail: "keine-mail", publicUrl: "ftp://x" },
      });
      expect(res.status).toBe(400);
      const paths = ValidationError.parse(res.body).issues.map((i) => i.path).sort();
      expect(paths).toEqual(["adminEmail", "password", "publicUrl"]);
      expect(await server.sql`SELECT 1 FROM users`).toHaveLength(0);
    });

    it("lehnt einen fehlenden Body mit 400 ab", async () => {
      const res = await server.request("POST", "/api/setup", { body: "" });
      expect(res.status).toBe(400);
    });

    it("lehnt Content-Types ausser JSON mit 415 ab (CSRF-Schutz)", async () => {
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

    it("antwortet bei falschem Passwort mit 401 ohne Cookie", async () => {
      const res = await server.request("POST", "/api/auth/login", { body: { ...adminLogin, password: "falsches-passwort" } });
      expect(res.status).toBe(401);
      expect(res.setCookies).toEqual([]);
    });

    it("antwortet bei unbekannter E-Mail mit 401", async () => {
      const res = await server.request("POST", "/api/auth/login", { body: { email: "niemand@example.com", password: "irgendwas-langes" } });
      expect(res.status).toBe(401);
    });

    it("meldet mit richtigen Daten an (E-Mail ohne Beachtung der Gross-/Kleinschreibung)", async () => {
      const res = await server.request("POST", "/api/auth/login", { body: { ...adminLogin, email: " ADMIN@example.COM" } });
      expect(res.status).toBe(200);
      expect(UserProfile.parse(res.body).email).toBe("admin@example.com");
      expect(res.cookie).toMatch(/^orca_session=/);
      expect(await server.sql`SELECT 1 FROM sessions`).toHaveLength(2);
    });

    it("lehnt ungültige Login-Bodies mit 400 ab", async () => {
      for (const body of [{}, { email: "x" }, { email: "admin@example.com" }, { email: "admin@example.com", password: "" }, "kein-json-objekt"]) {
        const res = await server.request("POST", "/api/auth/login", { body });
        expect(res.status, JSON.stringify(body)).toBe(400);
      }
    });
  });

  describe("Sessions", () => {
    it("me liefert ohne Cookie und mit ungültigem Cookie 401, mit Cookie das Profil", async () => {
      const cookie = await runSetup();
      expect((await server.request("GET", "/api/auth/me")).status).toBe(401);
      expect((await server.request("GET", "/api/auth/me", { cookie: "orca_session=gibt-es-nicht" })).status).toBe(401);
      const ok = await server.request("GET", "/api/auth/me", { cookie });
      expect(ok.status).toBe(200);
      expect(UserProfile.parse(ok.body).email).toBe("admin@example.com");
    });

    it("schützt /api/workspaces, lässt /api/health aber öffentlich", async () => {
      expect((await server.request("GET", "/api/workspaces")).status).toBe(401);
      expect((await server.request("GET", "/api/health")).status).toBe(200);
    });

    it("logout macht die Session ungültig und löscht das Cookie", async () => {
      const cookie = await runSetup();
      const out = await server.request("POST", "/api/auth/logout", { body: {}, cookie });
      expect(out.status).toBe(200);
      expect(LogoutResponse.parse(out.body)).toEqual({ ok: true });
      expect(out.setCookies[0]).toMatch(/^orca_session=;.*Expires=Thu, 01 Jan 1970/);
      expect((await server.request("GET", "/api/auth/me", { cookie })).status).toBe(401);
      expect(await server.sql`SELECT 1 FROM sessions`).toHaveLength(0);
    });

    it("logout verlangt eine Anmeldung", async () => {
      expect((await server.request("POST", "/api/auth/logout", { body: {} })).status).toBe(401);
    });

    it("logout-all beendet alle Sessions des Benutzers, aber keine anderer", async () => {
      const first = await runSetup();
      const second = (await server.request("POST", "/api/auth/login", { body: adminLogin })).cookie ?? "";
      const [admin] = await server.sql`SELECT id FROM users`;
      await server.sql`INSERT INTO users (email, display_name, handle, password_hash) VALUES ('anderer@example.com', 'Anderer', 'anderer', 'x')`;
      const [other] = await server.sql`SELECT id FROM users WHERE email = 'anderer@example.com'`;
      await server.sql`INSERT INTO sessions (id, user_id, expires_at) VALUES ('fremd', ${String(other?.["id"])}, now() + interval '1 day')`;
      expect(admin).toBeDefined();

      const res = await server.request("POST", "/api/auth/logout-all", { body: {}, cookie: first });
      expect(res.status).toBe(200);
      expect((await server.request("GET", "/api/auth/me", { cookie: first })).status).toBe(401);
      expect((await server.request("GET", "/api/auth/me", { cookie: second })).status).toBe(401);
      expect(await server.sql`SELECT id FROM sessions`).toEqual([{ id: "fremd" }]);
    });

    it("lehnt abgelaufene Sessions ab", async () => {
      const cookie = await runSetup();
      await server.sql`UPDATE sessions SET expires_at = now() - interval '1 second'`;
      expect((await server.request("GET", "/api/auth/me", { cookie })).status).toBe(401);
    });

    it("verlängert aktive Sessions gleitend und erneuert das Cookie", async () => {
      const cookie = await runSetup();
      await server.sql`UPDATE sessions SET last_seen_at = now() - interval '1 hour', expires_at = now() + interval '1 day'`;
      const res = await server.request("GET", "/api/auth/me", { cookie });
      expect(res.status).toBe(200);
      expect(res.setCookies[0]).toMatch(/^orca_session=/);
      const [row] = await server.sql`SELECT extract(epoch FROM (expires_at - now())) AS remaining, extract(epoch FROM (now() - last_seen_at)) AS idle FROM sessions`;
      expect(Number(row?.["remaining"])).toBeGreaterThan(29 * 24 * 3600);
      expect(Number(row?.["idle"])).toBeLessThan(60);
    });

    it("löscht Sessions mit dem Benutzer (ON DELETE CASCADE)", async () => {
      await runSetup();
      await server.sql`DELETE FROM users`;
      expect(await server.sql`SELECT 1 FROM sessions`).toHaveLength(0);
      expect(await server.sql`SELECT 1 FROM workspace_members`).toHaveLength(0);
    });
  });
});
