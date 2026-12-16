import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { databaseUrl, registerMember, setupAdmin, startServer, type TestServer, validSetup } from "./helpers.js";

process.env["ORCA_LOGIN_RATE_LIMIT"] = "1000";

describe.skipIf(databaseUrl === undefined)("Password change and account lockout (with Postgres)", () => {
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

  const login = (email: string, password: string) => server.request("POST", "/api/auth/login", { body: { email, password } });
  const change = (cookie: string | undefined, currentPassword: string, newPassword: string) =>
    server.request("POST", "/api/auth/password", { body: { currentPassword, newPassword }, ...(cookie === undefined ? {} : { cookie }) });

  describe("POST /api/auth/password", () => {
    it("requires sign-in", async () => {
      expect((await change(undefined, validSetup.password, "a-new-password")).status).toBe(401);
    });

    it("rejects a wrong current password and a too short new password, without changing anything", async () => {
      const wrong = await change(owner, "wrong-password", "a-new-password");
      expect(wrong.status).toBe(400);
      expect((await change(owner, validSetup.password, "short")).status).toBe(400);
      expect((await change(owner, validSetup.password, "x".repeat(201))).status).toBe(400);
      expect((await login("admin@example.com", validSetup.password)).status).toBe(200);
    });

    it("changes the password, ends all other sessions and keeps the current one", async () => {
      const other = (await login("admin@example.com", validSetup.password)).cookie;
      const third = (await login("admin@example.com", validSetup.password)).cookie;
      expect(other).toBeDefined();
      const res = await change(third, validSetup.password, "a-new-password");
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ ok: true });
      expect((await server.request("GET", "/api/auth/me", { cookie: third ?? "" })).status).toBe(200);
      expect((await server.request("GET", "/api/auth/me", { cookie: other ?? "" })).status).toBe(401);
      expect((await server.request("GET", "/api/auth/me", { cookie: owner })).status).toBe(401);
      expect((await login("admin@example.com", validSetup.password)).status).toBe(401);
      expect((await login("admin@example.com", "a-new-password")).status).toBe(200);
    });

    it("leaves sessions of other users untouched", async () => {
      const member = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
      const adminSession = (await login("admin@example.com", validSetup.password)).cookie ?? "";
      expect((await change(adminSession, validSetup.password, "a-new-password")).status).toBe(200);
      expect((await server.request("GET", "/api/auth/me", { cookie: member.cookie })).status).toBe(200);
    });
  });

  describe("Account lockout", () => {
    it("locks the address after 10 failed attempts (429, even with the right password), other addresses stay free", async () => {
      await registerMember(server, owner, workspaceId, "member", "mia@example.com");
      for (let i = 0; i < 10; i += 1) {
        expect((await login("mia@example.com", "wrong-password")).status).toBe(401);
      }
      expect((await login("mia@example.com", "a-long-password")).status).toBe(429);
      expect((await login("MIA@example.com", "a-long-password")).status).toBe(429);
      expect((await login("admin@example.com", validSetup.password)).status).toBe(200);
    });

    it("answers the same for unknown and known addresses and does not reveal whether the account exists", async () => {
      const attempt = async (email: string): Promise<{ status: number; body: unknown }[]> => {
        const results: { status: number; body: unknown }[] = [];
        for (let i = 0; i < 12; i += 1) {
          const res = await login(email, "wrong-password");
          results.push({ status: res.status, body: res.body });
        }
        return results;
      };
      await registerMember(server, owner, workspaceId, "member", "known@example.com");
      const known = await attempt("known@example.com");
      const unknown = await attempt("nobody@example.com");
      expect(unknown).toEqual(known);
      expect(known.map((entry) => entry.status)).toEqual([...Array<number>(10).fill(401), 429, 429]);
    });

    it("also counts wrong current passwords on a password change", async () => {
      // Own address: the counter lives in the process and survives `truncate()` between the tests.
      const member = await registerMember(server, owner, workspaceId, "member", "switch@example.com");
      for (let i = 0; i < 10; i += 1) {
        expect((await change(member.cookie, "wrong-wrong", "a-new-password")).status).toBe(400);
      }
      expect((await change(member.cookie, "a-long-password", "a-new-password")).status).toBe(429);
      expect((await login("switch@example.com", "a-long-password")).status).toBe(429);
    });
  });
});
