import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_SERVER_URL,
  loadConfig,
  normalizeServerUrl,
  resolveServerUrl,
  saveConfig,
} from "../src/config.js";

describe("normalizeServerUrl", () => {
  it("akzeptiert eine vollständige http-Adresse", () => {
    expect(normalizeServerUrl("http://localhost")).toEqual({ ok: true, url: "http://localhost" });
  });

  it("akzeptiert https mit Port", () => {
    expect(normalizeServerUrl("https://orca.example.ch:8443")).toEqual({
      ok: true,
      url: "https://orca.example.ch:8443",
    });
  });

  it("ergänzt http:// ohne Schema und trimmt Leerzeichen", () => {
    expect(normalizeServerUrl("  localhost:3000  ")).toEqual({ ok: true, url: "http://localhost:3000" });
    expect(normalizeServerUrl("orca.example.ch")).toEqual({ ok: true, url: "http://orca.example.ch" });
  });

  it("verwirft Pfad, Query und Hash", () => {
    expect(normalizeServerUrl("https://orca.example.ch/workspaces/1?x=1#top")).toEqual({
      ok: true,
      url: "https://orca.example.ch",
    });
  });

  it("lehnt ftp und andere Schemata ab", () => {
    const result = normalizeServerUrl("ftp://orca.example.ch");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toBe("Nur http- und https-Adressen sind erlaubt.");
    }
  });

  it("lehnt leere Eingaben ab", () => {
    expect(normalizeServerUrl("   ").ok).toBe(false);
  });

  it("lehnt unbrauchbare Eingaben ab", () => {
    expect(normalizeServerUrl("http://").ok).toBe(false);
  });

  it("verwendet im Fehlertext kein ß", () => {
    const result = normalizeServerUrl("ftp://x");
    expect(result.ok ? "" : result.error).not.toContain("ß");
  });

  it("hat als Standard http://localhost", () => {
    expect(DEFAULT_SERVER_URL).toBe("http://localhost");
  });
});

describe("loadConfig und saveConfig", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "orca-desktop-config-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("speichert und lädt die Konfiguration (Roundtrip, mit angelegtem Ordner)", () => {
    const file = join(dir, "nested", "deeper", "config.json");
    saveConfig(file, { serverUrl: "https://orca.example.ch" });
    expect(loadConfig(file)).toEqual({ serverUrl: "https://orca.example.ch" });
    expect(readFileSync(file, "utf8")).toContain("https://orca.example.ch");
  });

  it("liefert null, wenn die Datei fehlt", () => {
    expect(loadConfig(join(dir, "missing.json"))).toBeNull();
  });

  it("liefert null bei ungültigem JSON", () => {
    const file = join(dir, "config.json");
    writeFileSync(file, "{ kaputt", "utf8");
    expect(loadConfig(file)).toBeNull();
  });

  it("liefert null, wenn das Feld serverUrl fehlt oder ungültig ist", () => {
    const file = join(dir, "config.json");
    writeFileSync(file, JSON.stringify({ server: "http://localhost" }), "utf8");
    expect(loadConfig(file)).toBeNull();
    writeFileSync(file, JSON.stringify({ serverUrl: "ftp://x" }), "utf8");
    expect(loadConfig(file)).toBeNull();
  });

  it("legt keine Datei an, wenn der Ordner anders heisst", () => {
    mkdirSync(join(dir, "sub"));
    expect(loadConfig(join(dir, "sub"))).toBeNull();
  });
});

describe("resolveServerUrl", () => {
  it("nimmt die gespeicherte Adresse ohne Umgebungsvariable", () => {
    expect(resolveServerUrl("https://orca.example.ch", undefined)).toBe("https://orca.example.ch");
  });

  it("gibt null zurück, wenn nichts gespeichert ist", () => {
    expect(resolveServerUrl(null, undefined)).toBeNull();
    expect(resolveServerUrl(null, "  ")).toBeNull();
  });

  it("überschreibt mit einer gültigen ORCA_SERVER_URL", () => {
    expect(resolveServerUrl("https://orca.example.ch", "http://localhost:8080/pfad")).toBe("http://localhost:8080");
  });

  it("ignoriert eine ungültige ORCA_SERVER_URL", () => {
    expect(resolveServerUrl("https://orca.example.ch", "ftp://x")).toBe("https://orca.example.ch");
  });
});
