import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { databaseUrl, setupAdmin, startServer, type TestServer, validSetup } from "./helpers.js";

process.env["ORCA_LOGIN_RATE_LIMIT"] = "3";

describe.skipIf(databaseUrl === undefined)("Login-Rate-Limit (mit Postgres)", () => {
  let server: TestServer;

  beforeAll(async () => {
    server = await startServer();
  });

  afterAll(async () => {
    await server.close();
  });

  it("antwortet nach dem Limit mit 429, auch bei korrektem Passwort", async () => {
    expect((await server.request("POST", "/api/setup", { body: validSetup })).status).toBe(201);
    const wrong = { email: "admin@example.com", password: "falsches-passwort" };
    const statuses: number[] = [];
    for (let i = 0; i < 3; i++) {
      statuses.push((await server.request("POST", "/api/auth/login", { body: wrong })).status);
    }
    expect(statuses).toEqual([401, 401, 401]);
    const blocked = await server.request("POST", "/api/auth/login", { body: { email: "admin@example.com", password: validSetup.password } });
    expect(blocked.status).toBe(429);
  });

  it("begrenzt auch den Passwortwechsel pro IP (eigener Zähler)", async () => {
    await server.truncate();
    const { cookie } = await setupAdmin(server);
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) {
      statuses.push((await server.request("POST", "/api/auth/password", { body: { currentPassword: "falsch-falsch", newPassword: "ein-neues-passwort" }, cookie })).status);
    }
    expect(statuses).toEqual([400, 400, 400, 429]);
  });
});
