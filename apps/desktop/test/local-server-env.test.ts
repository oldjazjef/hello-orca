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
  it("ersetzt eine vorhandene Zeile", () => {
    expect(setEnvValue("A=1\nB=2\n", "A", "x")).toBe("A=x\nB=2\n");
  });

  it("ersetzt eine auskommentierte Zeile an ihrer Stelle", () => {
    expect(setEnvValue("A=1\n# B=2\nC=3\n", "B", "x")).toBe("A=1\nB=x\nC=3\n");
  });

  it("hängt an, entfernt Duplikate und normalisiert CRLF zu LF", () => {
    expect(setEnvValue("A=1\r\nB=2\r\n", "C", "3")).toBe("A=1\nB=2\nC=3\n");
    expect(setEnvValue("A=1\nA=2\nB=2\n", "A", "x")).toBe("A=x\nB=2\n");
  });

  it("lehnt Werte mit Zeilenumbruch ab", () => {
    expect(() => setEnvValue("A=1\n", "A", "x\ny")).toThrow();
  });

  it("liest die letzte aktive Zeile und ignoriert Kommentare", () => {
    expect(getEnvValue("A=1\n# A=9\nA=2\n", "A")).toBe("2");
    expect(getEnvValue("# A=1\n", "A")).toBeNull();
  });
});

describe("buildEnv", () => {
  it("erzeugt .env mit Passwort, passender DATABASE_URL und den Einstellungen", () => {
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

  it("schreibt den Setup-Code in ORCA_SETUP_TOKEN (ersetzt die auskommentierte Zeile) und lehnt kurze oder ungültige Codes ab", () => {
    const env = buildEnv(template, config, "abc123", "0123456789abcdef0123456789abcdef");
    expect(getEnvValue(env, "ORCA_SETUP_TOKEN")).toBe("0123456789abcdef0123456789abcdef");
    expect(env).not.toContain("# ORCA_SETUP_TOKEN=");
    expect(getEnvValue(buildEnv(template, config, "abc123"), "ORCA_SETUP_TOKEN")).toBeNull();
    expect(() => buildEnv(template, config, "abc123", "kurz")).toThrow();
    expect(() => buildEnv(template, config, "abc123", "0123456789abcdef-0123456789")).toThrow();
  });

  it("behält Kommentare der Vorlage", () => {
    expect(buildEnv(template, config, "abc123")).toContain("# Optional: E-Mail des Instanz-Admins");
  });

  it("lehnt Passwörter mit Sonderzeichen ab", () => {
    expect(() => buildEnv(template, config, "a@b/c")).toThrow();
  });

  it("applyConfig lässt das Passwort unverändert", () => {
    const env = buildEnv(template, config, "abc123");
    const changed = applyConfig(env, { ...config, httpPort: 8080 });
    expect(getEnvValue(changed, "ORCA_HTTP_PORT")).toBe("8080");
    expect(getEnvValue(changed, "POSTGRES_PASSWORD")).toBe("abc123");
  });
});

describe("readConfig", () => {
  it("liest die Einstellungen zurück", () => {
    const env = buildEnv(template, { ...config, httpPort: 8080, httpsPort: 8443 }, "abc123");
    expect(readConfig(env, "latest")).toEqual({ ...config, httpPort: 8080, httpsPort: 8443 });
  });

  it("nutzt die Standardwerte von docker-compose.yml für fehlende Werte", () => {
    expect(readConfig("ORCA_VERSION=latest\n", "9.9.9")).toEqual({
      host: "localhost",
      tlsMode: "auto",
      version: "latest",
      httpPort: 80,
      httpsPort: 443,
    });
    expect(readConfig("", "9.9.9").version).toBe("9.9.9");
  });

  it("ignoriert ungültige Ports", () => {
    expect(readConfig("ORCA_HTTP_PORT=abc\nORCA_HTTPS_PORT=99999\n", "latest")).toMatchObject({ httpPort: 80, httpsPort: 443 });
  });
});

describe("resolveImageVersion", () => {
  it("übernimmt die App-Version", () => {
    expect(resolveImageVersion("1.4.2")).toBe("1.4.2");
    expect(resolveImageVersion("v1.4.2")).toBe("1.4.2");
  });

  it("nimmt latest für Entwicklungs- und Platzhalterversionen", () => {
    for (const version of ["0.0.0", "dev", "", "1.2", "1.2.3-beta.1"]) {
      expect(resolveImageVersion(version)).toBe("latest");
    }
  });

  it("liefert die Standardeinstellungen für lokal", () => {
    expect(defaultConfig("2.0.0")).toEqual({ host: "localhost", tlsMode: "off", version: "2.0.0", httpPort: 80, httpsPort: 443 });
  });
});

describe("LocalServerConfig", () => {
  const valid = { host: "https://Orca.Example.ch/pfad", tlsMode: "internal", version: "v1.2.3", httpPort: 8080, httpsPort: 8443 };

  it("normalisiert Hostname und Version", () => {
    expect(LocalServerConfig.parse(valid)).toEqual({ ...valid, host: "orca.example.ch", version: "1.2.3" });
  });

  it("lehnt ungültige Eingaben mit deutscher Meldung ab", () => {
    const invalid: Record<string, unknown>[] = [
      { ...valid, host: "" },
      { ...valid, host: "localhost:8080" },
      { ...valid, host: "a b" },
      { ...valid, tlsMode: "ja" },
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
  it("wählt das Schema nach TLS-Modus und lässt Standardports weg", () => {
    expect(buildPublicUrl({ ...config, tlsMode: "off", host: "localhost" })).toBe("http://localhost");
    expect(buildPublicUrl({ ...config, tlsMode: "off", host: "localhost", httpPort: 8080 })).toBe("http://localhost:8080");
    expect(buildPublicUrl(config)).toBe("https://orca.example.ch");
    expect(buildPublicUrl({ ...config, tlsMode: "internal", httpsPort: 8443 })).toBe("https://orca.example.ch:8443");
  });
});
