import { SetupStatus } from "@orca/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { databaseUrl, startServer, type TestServer, validSetup } from "./helpers.js";
import { setupWarning } from "../src/setup/setup.service.js";

const setupToken = "secret-setup-code-1234";
// The configuration is read once per process (here: per test file), so set it before the server starts.
process.env["ORCA_SETUP_TOKEN"] = `  ${setupToken}  `;
process.env["ORCA_LOGIN_RATE_LIMIT"] = "1000";

describe.skipIf(databaseUrl === undefined)("Setup code (with Postgres)", () => {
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

  it("reports in the status that a setup code is required", async () => {
    await expectStillRequired();
  });

  it("rejects a setup without a code with 403", async () => {
    const res = await server.request("POST", "/api/setup", { body: validSetup });
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ message: "The setup code is incorrect." });
    expect(res.cookie).toBeUndefined();
    await expectStillRequired();
  });

  it("rejects wrong codes with 403, including a prefix and a code that is too long", async () => {
    for (const wrong of ["wrong", setupToken.slice(0, -1), `${setupToken}x`, "x".repeat(200)]) {
      const res = await server.request("POST", "/api/setup", { body: { ...validSetup, setupToken: wrong } });
      expect(res.status).toBe(403);
    }
    await expectStillRequired();
  });

  it("accepts the correct code (also with spaces around it) and completes the setup", async () => {
    const res = await server.request("POST", "/api/setup", { body: { ...validSetup, setupToken: ` ${setupToken} ` } });
    expect(res.status).toBe(201);
    expect(res.cookie).toBeDefined();
    const status = await server.request("GET", "/api/setup/status");
    expect(SetupStatus.parse(status.body)).toEqual({ setupRequired: false, setupTokenRequired: true });
  });
});

describe("setupWarning", () => {
  it("warns only in production without a setup code while the setup is still open", () => {
    expect(setupWarning({ nodeEnv: "production", setupToken: undefined }, true)).toContain("ORCA_SETUP_TOKEN");
    expect(setupWarning({ nodeEnv: "production", setupToken: undefined }, false)).toBeUndefined();
    expect(setupWarning({ nodeEnv: "production", setupToken: "0123456789abcdef" }, true)).toBeUndefined();
    expect(setupWarning({ nodeEnv: "development", setupToken: undefined }, true)).toBeUndefined();
    expect(setupWarning({ nodeEnv: "test", setupToken: undefined }, true)).toBeUndefined();
  });
});
