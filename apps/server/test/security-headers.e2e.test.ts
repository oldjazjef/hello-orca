import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CONTENT_SECURITY_POLICY } from "../src/common/security-headers.js";
import { databaseUrl, startServer, type TestServer } from "./helpers.js";

describe.skipIf(databaseUrl === undefined)("Sicherheits-Header (mit Postgres)", () => {
  let server: TestServer;

  beforeAll(async () => {
    server = await startServer();
  });

  afterAll(async () => {
    await server.close();
  });

  it("setzt CSP, X-Frame-Options, Referrer-Policy und nosniff auf API-Antworten und entfernt X-Powered-By", async () => {
    const response = await fetch(`${server.baseUrl}/api/health`);
    expect(response.headers.get("content-security-policy")).toBe(CONTENT_SECURITY_POLICY);
    expect(CONTENT_SECURITY_POLICY).toContain("frame-ancestors 'none'");
    expect(response.headers.get("x-frame-options")).toBe("DENY");
    expect(response.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("x-powered-by")).toBeNull();
  });

  it("setzt HSTS nur, wenn die Anfrage über den Proxy als HTTPS ankam", async () => {
    const plain = await fetch(`${server.baseUrl}/api/health`);
    expect(plain.headers.get("strict-transport-security")).toBeNull();
    const secure = await fetch(`${server.baseUrl}/api/health`, { headers: { "x-forwarded-proto": "https" } });
    expect(secure.headers.get("strict-transport-security")).toBe("max-age=31536000; includeSubDomains");
  });

  it("setzt die Header auch auf Fehlerantworten", async () => {
    const response = await fetch(`${server.baseUrl}/api/gibt-es-nicht`);
    expect(response.status).toBe(404);
    expect(response.headers.get("x-frame-options")).toBe("DENY");
  });
});
