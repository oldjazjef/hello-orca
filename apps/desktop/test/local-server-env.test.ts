import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  LocalServerConfig,
  buildPublicUrl,
  defaultConfig,
  resolveImageVersion,
  type LocalServerConfig as Config,
} from "../src/local-server/config.js";
import { applyConfig, buildEnv, getEnvValue, readConfig, setEnvValue } from "../src/local-server/env-file.js";

const template = readFileSync(join(__dirname, "..", "..", "..", "deploy", "server", ".env.example"), "utf8");

const config: Config = { host: "orca.example.ch", tlsMode: "auto", version: "1.2.3", httpPort: 80, httpsPort: 443 };

describe("setEnvValue / getEnvValue", () => {
  it("replaces an existing line", () => {
    expect(setEnvValue("A=1\nB=2\n", "A", "x")).toBe("A=x\nB=2\n");
  });

  it("replaces a commented-out line in place", () => {
    expect(setEnvValue("A=1\n# B=2\nC=3\n", "B", "x")).toBe("A=1\nB=x\nC=3\n");
  });

  it("appends, removes duplicates and normalizes CRLF to LF", () => {
    expect(setEnvValue("A=1\r\nB=2\r\n", "C", "3")).toBe("A=1\nB=2\nC=3\n");
    expect(setEnvValue("A=1\nA=2\nB=2\n", "A", "x")).toBe("A=x\nB=2\n");
  });

  it("rejects values containing a line break", () => {
    expect(() => setEnvValue("A=1\n", "A", "x\ny")).toThrow();
  });

  it("reads the last active line and ignores comments", () => {
    expect(getEnvValue("A=1\n# A=9\nA=2\n", "A")).toBe("2");
    expect(getEnvValue("# A=1\n", "A")).toBeNull();
  });
});

describe("buildEnv", () => {
  it("creates .env with a password, a matching DATABASE_URL and the settings", () => {
    const env = buildEnv(template, config, "abc123");
    expect(getEnvValue(env, "ORCA_VERSION")).toBe("1.2.3");
    expect(getEnvValue(env, "ORCA_PUBLIC_URL")).toBe("orca.example.ch");
    expect(getEnvValue(env, "ORCA_TLS_MODE")).toBe("auto");
    expect(getEnvValue(env, "ORCA_HTTP_PORT")).toBe("80");
    expect(getEnvValue(env, "POSTGRES_PASSWORD")).toBe("abc123");
    expect(getEnvValue(env, "DATABASE_URL")).toBe("postgres://orca:abc123@postgres:5432/orca");
    expect(env.endsWith("\n")).toBe(true);
    expect(env).not.toContain("\r");
    expect(env).not.toContain("change-me");
  });

  it("writes the setup code to ORCA_SETUP_TOKEN (replacing the commented-out line) and rejects short or invalid codes", () => {
    const env = buildEnv(template, config, "abc123", "0123456789abcdef0123456789abcdef");
    expect(getEnvValue(env, "ORCA_SETUP_TOKEN")).toBe("0123456789abcdef0123456789abcdef");
    expect(env).not.toContain("# ORCA_SETUP_TOKEN=");
    expect(getEnvValue(buildEnv(template, config, "abc123"), "ORCA_SETUP_TOKEN")).toBeNull();
    expect(() => buildEnv(template, config, "abc123", "kurz")).toThrow();
    expect(() => buildEnv(template, config, "abc123", "0123456789abcdef-0123456789")).toThrow();
  });

  it("keeps comments of the template", () => {
    expect(buildEnv(template, config, "abc123")).toContain("# Optional: email of the instance admin");
  });

  it("rejects passwords with special characters", () => {
    expect(() => buildEnv(template, config, "a@b/c")).toThrow();
  });

  it("applyConfig leaves the password unchanged", () => {
    const env = buildEnv(template, config, "abc123");
    const changed = applyConfig(env, { ...config, httpPort: 8080 });
    expect(getEnvValue(changed, "ORCA_HTTP_PORT")).toBe("8080");
    expect(getEnvValue(changed, "POSTGRES_PASSWORD")).toBe("abc123");
  });
});

describe("readConfig", () => {
  it("reads the settings back", () => {
    const env = buildEnv(template, { ...config, httpPort: 8080, httpsPort: 8443 }, "abc123");
    expect(readConfig(env, "latest")).toEqual({ ...config, httpPort: 8080, httpsPort: 8443 });
  });

  it("uses the defaults of docker-compose.yml for missing values", () => {
    expect(readConfig("ORCA_VERSION=latest\n", "9.9.9")).toEqual({
      host: "localhost",
      tlsMode: "auto",
      version: "latest",
      httpPort: 80,
      httpsPort: 443,
    });
    expect(readConfig("", "9.9.9").version).toBe("9.9.9");
  });

  it("ignores invalid ports", () => {
    expect(readConfig("ORCA_HTTP_PORT=abc\nORCA_HTTPS_PORT=99999\n", "latest")).toMatchObject({ httpPort: 80, httpsPort: 443 });
  });
});

describe("resolveImageVersion", () => {
  it("takes over the app version", () => {
    expect(resolveImageVersion("1.4.2")).toBe("1.4.2");
    expect(resolveImageVersion("v1.4.2")).toBe("1.4.2");
  });

  it("uses latest for development and placeholder versions", () => {
    for (const version of ["0.0.0", "dev", "", "1.2", "1.2.3-beta.1"]) {
      expect(resolveImageVersion(version)).toBe("latest");
    }
  });

  it("returns the default settings for local use", () => {
    expect(defaultConfig("2.0.0")).toEqual({ host: "localhost", tlsMode: "off", version: "2.0.0", httpPort: 80, httpsPort: 443 });
  });
});

describe("LocalServerConfig", () => {
  const valid = { host: "https://Orca.Example.ch/pfad", tlsMode: "internal", version: "v1.2.3", httpPort: 8080, httpsPort: 8443 };

  it("normalizes host name and version", () => {
    expect(LocalServerConfig.parse(valid)).toEqual({ ...valid, host: "orca.example.ch", version: "1.2.3" });
  });

  it("rejects invalid input", () => {
    const invalid: Record<string, unknown>[] = [
      { ...valid, host: "" },
      { ...valid, host: "localhost:8080" },
      { ...valid, host: "a b" },
      { ...valid, tlsMode: "yes" },
      { ...valid, version: "1.2" },
      { ...valid, httpPort: 0 },
      { ...valid, httpsPort: 70000 },
      { ...valid, httpPort: 1.5 },
      { ...valid, httpPort: null },
    ];
    for (const input of invalid) {
      expect(LocalServerConfig.safeParse(input).success).toBe(false);
    }
  });
});

describe("buildPublicUrl", () => {
  it("picks the scheme by TLS mode and omits default ports", () => {
    expect(buildPublicUrl({ ...config, tlsMode: "off", host: "localhost" })).toBe("http://localhost");
    expect(buildPublicUrl({ ...config, tlsMode: "off", host: "localhost", httpPort: 8080 })).toBe("http://localhost:8080");
    expect(buildPublicUrl(config)).toBe("https://orca.example.ch");
    expect(buildPublicUrl({ ...config, tlsMode: "internal", httpsPort: 8443 })).toBe("https://orca.example.ch:8443");
  });
});
