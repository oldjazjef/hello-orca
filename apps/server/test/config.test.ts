import { describe, expect, it } from "vitest";
import { ConfigError, defaultBaseUrl, parseConfig } from "../src/config/env.js";

const validEnv = { DATABASE_URL: "postgres://orca:secret@localhost:5432/orca" };

describe("parseConfig", () => {
  it("takes defaults if only DATABASE_URL is set", () => {
    const config = parseConfig(validEnv);
    expect(config.webDistDir).toMatch(/apps[\\/]web[\\/]dist[\\/]web[\\/]browser$/);
    expect(config.dataDir).toMatch(/apps[\\/]server[\\/]data$/);
    expect({ ...config, webDistDir: undefined, dataDir: undefined }).toEqual({
      webDistDir: undefined,
      dataDir: undefined,
      nodeEnv: "development",
      port: 3000,
      databaseUrl: validEnv.DATABASE_URL,
      publicUrl: "localhost",
      tlsMode: "auto",
      defaultBaseUrl: "https://localhost",
      adminEmail: undefined,
      setupToken: undefined,
      version: "dev",
      updateCheck: { enabled: true, repository: "oldjazjef/hello-orca", intervalMs: 21_600_000 },
      loginRateLimit: 10,
      mcpRateLimit: 300,
      hostHeartbeatIntervalMs: 15_000,
      hostOfflineTimeoutMs: 45_000,
      hostReleaseTimeoutMs: 600_000,
      hostSweepIntervalMs: 5_000,
      streamRevalidateMs: 30_000,
      runnerMaxConcurrentJobs: 8,
      jobLimits: { timeoutMs: 3_600_000, maxTurns: 100 },
      jobWatchdogGraceMs: 60_000,
      jobWatchdogIntervalMs: 5_000,
      usageLimitFallbackMs: 1_800_000,
      autoMergeIntervalMs: 30_000,
      files: { fileMaxBytes: 25 * 1024 * 1024, projectMaxBytes: 2 * 1024 * 1024 * 1024 },
    });
  });

  it("parses all variables and coerces PORT to a number", () => {
    const config = parseConfig({
      ...validEnv,
      PORT: "8080",
      NODE_ENV: "production",
      ORCA_PUBLIC_URL: "orca.example.com",
      ORCA_TLS_MODE: "internal",
      ORCA_ADMIN_EMAIL: "admin@example.com",
      WEB_DIST_DIR: "/srv/web",
    });
    expect(config.webDistDir).toBe("/srv/web");
    expect(config.port).toBe(8080);
    expect(config.nodeEnv).toBe("production");
    expect(config.tlsMode).toBe("internal");
    expect(config.adminEmail).toBe("admin@example.com");
  });

  it("reads ORCA_VERSION and otherwise uses \"dev\"", () => {
    expect(parseConfig({ ...validEnv, ORCA_VERSION: "1.4.2" }).version).toBe("1.4.2");
    expect(parseConfig({ ...validEnv, ORCA_VERSION: "" }).version).toBe("dev");
  });

  it("reads the host time limits and rejects too small values", () => {
    const config = parseConfig({ ...validEnv, ORCA_HOST_HEARTBEAT_INTERVAL_MS: "200", ORCA_HOST_OFFLINE_TIMEOUT_MS: "900", ORCA_HOST_SWEEP_INTERVAL_MS: "100" });
    expect([config.hostHeartbeatIntervalMs, config.hostOfflineTimeoutMs, config.hostSweepIntervalMs]).toEqual([200, 900, 100]);
    expect(() => parseConfig({ ...validEnv, ORCA_HOST_OFFLINE_TIMEOUT_MS: "1" })).toThrow(ConfigError);
    // Runners are never given up before their host counts as offline.
    expect(parseConfig({ ...validEnv, ORCA_HOST_OFFLINE_TIMEOUT_MS: "900", ORCA_HOST_RELEASE_TIMEOUT_MS: "100" }).hostReleaseTimeoutMs).toBe(900);
  });

  it("reads ORCA_SETUP_TOKEN trimmed, treats empty as not set and requires at least 16 characters", () => {
    expect(parseConfig({ ...validEnv, ORCA_SETUP_TOKEN: "  0123456789abcdef  " }).setupToken).toBe("0123456789abcdef");
    expect(parseConfig({ ...validEnv, ORCA_SETUP_TOKEN: "" }).setupToken).toBeUndefined();
    expect(() => parseConfig({ ...validEnv, ORCA_SETUP_TOKEN: "short" })).toThrow(ConfigError);
    expect(() => parseConfig({ ...validEnv, ORCA_SETUP_TOKEN: "              x  " })).toThrow(ConfigError);
  });

  it("treats empty variables as not set", () => {
    const config = parseConfig({ ...validEnv, ORCA_ADMIN_EMAIL: "", PORT: "" });
    expect(config.adminEmail).toBeUndefined();
    expect(config.port).toBe(3000);
  });

  it("lists all invalid variables in the error", () => {
    const run = (): unknown =>
      parseConfig({ PORT: "99999", ORCA_TLS_MODE: "bogus", ORCA_ADMIN_EMAIL: "not-an-email", NODE_ENV: "staging" });
    expect(run).toThrow(ConfigError);
    try {
      run();
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      const message = error instanceof Error ? error.message : "";
      for (const name of ["DATABASE_URL", "PORT", "ORCA_TLS_MODE", "ORCA_ADMIN_EMAIL", "NODE_ENV"]) {
        expect(message).toContain(name);
      }
    }
  });

  it("rejects a DATABASE_URL with the wrong protocol", () => {
    expect(() => parseConfig({ DATABASE_URL: "mysql://localhost/db" })).toThrow(/DATABASE_URL/);
  });
});

describe("defaultBaseUrl", () => {
  it("chooses the scheme by the TLS mode and leaves a given scheme alone", () => {
    expect(defaultBaseUrl("orca.example.com", "auto")).toBe("https://orca.example.com");
    expect(defaultBaseUrl("orca.example.com", "internal")).toBe("https://orca.example.com");
    expect(defaultBaseUrl("localhost", "off")).toBe("http://localhost");
    expect(defaultBaseUrl("http://orca.lan:8080/", "auto")).toBe("http://orca.lan:8080");
  });
});
