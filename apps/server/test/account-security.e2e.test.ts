import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { databaseUrl, registerMember, setupAdmin, startServer, type TestServer, validSetup } from "./helpers.js";

process.env["ORCA_LOGIN_RATE_LIMIT"] = "1000";

describe.skipIf(databaseUrl === undefined)("Passwortwechsel und Kontosperre (mit Postgres)", () => {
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
    it("verlangt Anmeldung", async () => {
      expect((await change(undefined, validSetup.password, "ein-neues-passwort")).status).toBe(401);
    });

    it("lehnt ein falsches aktuelles und ein zu kurzes neues Passwort ab, ohne etwas zu ändern", async () => {
      const wrong = await change(owner, "falsches-passwort", "ein-neues-passwort");
      expect(wrong.status).toBe(400);
      expect((await change(owner, validSetup.password, "kurz")).status).toBe(400);
      expect((await change(owner, validSetup.password, "x".repeat(201))).status).toBe(400);
      expect((await login("admin@example.com", validSetup.password)).status).toBe(200);
    });

    it("ändert das Passwort, beendet alle anderen Sessions und behält die aktuelle", async () => {
      const other = (await login("admin@example.com", validSetup.password)).cookie;
      const third = (await login("admin@example.com", validSetup.password)).cookie;
      expect(other).toBeDefined();
      const res = await change(third, validSetup.password, "ein-neues-passwort");
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ ok: true });
      expect((await server.request("GET", "/api/auth/me", { cookie: third ?? "" })).status).toBe(200);
      expect((await server.request("GET", "/api/auth/me", { cookie: other ?? "" })).status).toBe(401);
      expect((await server.request("GET", "/api/auth/me", { cookie: owner })).status).toBe(401);
      expect((await login("admin@example.com", validSetup.password)).status).toBe(401);
      expect((await login("admin@example.com", "ein-neues-passwort")).status).toBe(200);
    });

    it("lässt Sessions anderer Benutzer unberührt", async () => {
      const member = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
      const adminSession = (await login("admin@example.com", validSetup.password)).cookie ?? "";
      expect((await change(adminSession, validSetup.password, "ein-neues-passwort")).status).toBe(200);
      expect((await server.request("GET", "/api/auth/me", { cookie: member.cookie })).status).toBe(200);
    });
  });

  describe("Kontosperre", () => {
    it("sperrt nach 10 Fehlversuchen für die Adresse (429, auch mit richtigem Passwort), andere Adressen bleiben frei", async () => {
      await registerMember(server, owner, workspaceId, "member", "mia@example.com");
      for (let i = 0; i < 10; i += 1) {
        expect((await login("mia@example.com", "falsches-passwort")).status).toBe(401);
      }
      expect((await login("mia@example.com", "ein-langes-passwort")).status).toBe(429);
      expect((await login("MIA@example.com", "ein-langes-passwort")).status).toBe(429);
      expect((await login("admin@example.com", validSetup.password)).status).toBe(200);
    });

    it("antwortet für unbekannte und bekannte Adressen gleich und verrät nicht, ob das Konto existiert", async () => {
      const attempt = async (email: string): Promise<{ status: number; body: unknown }[]> => {
        const results: { status: number; body: unknown }[] = [];
        for (let i = 0; i < 12; i += 1) {
          const res = await login(email, "falsches-passwort");
          results.push({ status: res.status, body: res.body });
        }
        return results;
      };
      await registerMember(server, owner, workspaceId, "member", "bekannt@example.com");
      const known = await attempt("bekannt@example.com");
      const unknown = await attempt("gibtsnicht@example.com");
      expect(unknown).toEqual(known);
      expect(known.map((entry) => entry.status)).toEqual([...Array<number>(10).fill(401), 429, 429]);
    });

    it("zählt auch falsche aktuelle Passwörter beim Passwortwechsel", async () => {
      // Eigene Adresse: der Zähler liegt im Prozess und überlebt `truncate()` zwischen den Tests.
      const member = await registerMember(server, owner, workspaceId, "member", "wechsel@example.com");
      for (let i = 0; i < 10; i += 1) {
        expect((await change(member.cookie, "falsch-falsch", "ein-neues-passwort")).status).toBe(400);
      }
      expect((await change(member.cookie, "ein-langes-passwort", "ein-neues-passwort")).status).toBe(429);
      expect((await login("wechsel@example.com", "ein-langes-passwort")).status).toBe(429);
    });
  });
});
