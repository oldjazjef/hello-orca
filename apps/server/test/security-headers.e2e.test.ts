import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CONTENT_SECURITY_POLICY } from "../src/common/security-headers.js";
import { databaseUrl, startServer, type TestServer } from "./helpers.js";

describe.skipIf(databaseUrl === undefined)("Security headers (with Postgres)", () => {
  let server: TestServer;

  beforeAll(async () => {
    server = await startServer();
  });

  afterAll(async () => {
    await server.close();
  });

  it("sets CSP, X-Frame-Options, Referrer-Policy and nosniff on API responses and removes X-Powered-By", async () => {
    const response = await fetch(`${server.baseUrl}/api/health`);
    expect(response.headers.get("content-security-policy")).toBe(CONTENT_SECURITY_POLICY);
    expect(CONTENT_SECURITY_POLICY).toContain("frame-ancestors 'none'");
    expect(response.headers.get("x-frame-options")).toBe("DENY");
    expect(response.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("x-powered-by")).toBeNull();
  });

  it("sets HSTS only if the request arrived as HTTPS via the proxy", async () => {
    const plain = await fetch(`${server.baseUrl}/api/health`);
    expect(plain.headers.get("strict-transport-security")).toBeNull();
    const secure = await fetch(`${server.baseUrl}/api/health`, { headers: { "x-forwarded-proto": "https" } });
    expect(secure.headers.get("strict-transport-security")).toBe("max-age=31536000; includeSubDomains");
  });

  it("also sets the headers on error responses", async () => {
    const response = await fetch(`${server.baseUrl}/api/does-not-exist`);
    expect(response.status).toBe(404);
    expect(response.headers.get("x-frame-options")).toBe("DENY");
  });
});
