import { SetupStatus } from "@orca/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { databaseUrl, startServer, type TestServer, validSetup } from "./helpers.js";
import { setupWarning } from "../src/setup/setup.service.js";

const setupToken = "geheimer-setup-code-1234";
// Die Konfiguration wird pro Prozess (hier: pro Testdatei) einmal gelesen, daher vor dem Serverstart setzen.
process.env["ORCA_SETUP_TOKEN"] = `  ${setupToken}  `;
process.env["ORCA_LOGIN_RATE_LIMIT"] = "1000";

describe.skipIf(databaseUrl === undefined)("Setup-Code (mit Postgres)", () => {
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

  async function expectStillRequired(): Promise<void> {
    const status = await server.request("GET", "/api/setup/status");
    expect(SetupStatus.parse(status.body)).toEqual({ setupRequired: true, setupTokenRequired: true });
    const users = await server.sql`SELECT id FROM users`;
    expect(users).toHaveLength(0);
  }

  it("meldet im Status, dass ein Setup-Code verlangt wird", async () => {
    await expectStillRequired();
  });

  it("lehnt ein Setup ohne Code mit 403 ab", async () => {
    const res = await server.request("POST", "/api/setup", { body: validSetup });
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ message: "Der Setup-Code stimmt nicht." });
    expect(res.cookie).toBeUndefined();
    await expectStillRequired();
  });

  it("lehnt falsche Codes mit 403 ab, auch ein Präfix und einen zu langen Code", async () => {
    for (const wrong of ["falsch", setupToken.slice(0, -1), `${setupToken}x`, "x".repeat(200)]) {
      const res = await server.request("POST", "/api/setup", { body: { ...validSetup, setupToken: wrong } });
      expect(res.status).toBe(403);
    }
    await expectStillRequired();
  });

  it("akzeptiert den richtigen Code (auch mit Leerzeichen am Rand) und schliesst die Einrichtung ab", async () => {
    const res = await server.request("POST", "/api/setup", { body: { ...validSetup, setupToken: ` ${setupToken} ` } });
    expect(res.status).toBe(201);
    expect(res.cookie).toBeDefined();
    const status = await server.request("GET", "/api/setup/status");
    expect(SetupStatus.parse(status.body)).toEqual({ setupRequired: false, setupTokenRequired: true });
  });
});

describe("setupWarning", () => {
  it("warnt nur im Produktionsbetrieb ohne Setup-Code, solange die Einrichtung offen ist", () => {
    expect(setupWarning({ nodeEnv: "production", setupToken: undefined }, true)).toContain("ORCA_SETUP_TOKEN");
    expect(setupWarning({ nodeEnv: "production", setupToken: undefined }, false)).toBeUndefined();
    expect(setupWarning({ nodeEnv: "production", setupToken: "0123456789abcdef" }, true)).toBeUndefined();
    expect(setupWarning({ nodeEnv: "development", setupToken: undefined }, true)).toBeUndefined();
    expect(setupWarning({ nodeEnv: "test", setupToken: undefined }, true)).toBeUndefined();
  });
});
