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
  it("accepts a complete http address", () => {
    expect(normalizeServerUrl("http://localhost")).toEqual({ ok: true, url: "http://localhost" });
  });

  it("accepts https with a port", () => {
    expect(normalizeServerUrl("https://orca.example.ch:8443")).toEqual({
      ok: true,
      url: "https://orca.example.ch:8443",
    });
  });

  it("adds http:// when the scheme is missing and trims whitespace", () => {
    expect(normalizeServerUrl("  localhost:3000  ")).toEqual({ ok: true, url: "http://localhost:3000" });
    expect(normalizeServerUrl("orca.example.ch")).toEqual({ ok: true, url: "http://orca.example.ch" });
  });

  it("discards path, query and hash", () => {
    expect(normalizeServerUrl("https://orca.example.ch/workspaces/1?x=1#top")).toEqual({
      ok: true,
      url: "https://orca.example.ch",
    });
  });

  it("rejects ftp and other schemes", () => {
    const result = normalizeServerUrl("ftp://orca.example.ch");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toBe("Only http and https addresses are allowed.");
    }
  });

  it("rejects empty input", () => {
    expect(normalizeServerUrl("   ").ok).toBe(false);
  });

  it("rejects unusable input", () => {
    expect(normalizeServerUrl("http://").ok).toBe(false);
  });

  it("defaults to http://localhost", () => {
    expect(DEFAULT_SERVER_URL).toBe("http://localhost");
  });
});

describe("loadConfig and saveConfig", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "orca-desktop-config-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("saves and loads the configuration (round trip, creating the folder)", () => {
    const file = join(dir, "nested", "deeper", "config.json");
    saveConfig(file, { serverUrl: "https://orca.example.ch" });
    expect(loadConfig(file)).toEqual({ serverUrl: "https://orca.example.ch" });
    expect(readFileSync(file, "utf8")).toContain("https://orca.example.ch");
  });

  it("returns null when the file is missing", () => {
    expect(loadConfig(join(dir, "missing.json"))).toBeNull();
  });

  it("returns null for invalid JSON", () => {
    const file = join(dir, "config.json");
    writeFileSync(file, "{ kaputt", "utf8");
    expect(loadConfig(file)).toBeNull();
  });

  it("returns null when the serverUrl field is missing or invalid", () => {
    const file = join(dir, "config.json");
    writeFileSync(file, JSON.stringify({ server: "http://localhost" }), "utf8");
    expect(loadConfig(file)).toBeNull();
    writeFileSync(file, JSON.stringify({ serverUrl: "ftp://x" }), "utf8");
    expect(loadConfig(file)).toBeNull();
  });

  it("does not create a file when the folder is named differently", () => {
    mkdirSync(join(dir, "sub"));
    expect(loadConfig(join(dir, "sub"))).toBeNull();
  });
});

describe("resolveServerUrl", () => {
  it("uses the stored address without an environment variable", () => {
    expect(resolveServerUrl("https://orca.example.ch", undefined)).toBe("https://orca.example.ch");
  });

  it("returns null when nothing is stored", () => {
    expect(resolveServerUrl(null, undefined)).toBeNull();
    expect(resolveServerUrl(null, "  ")).toBeNull();
  });

  it("overrides with a valid ORCA_SERVER_URL", () => {
    expect(resolveServerUrl("https://orca.example.ch", "http://localhost:8080/pfad")).toBe("http://localhost:8080");
  });

  it("ignores an invalid ORCA_SERVER_URL", () => {
    expect(resolveServerUrl("https://orca.example.ch", "ftp://x")).toBe("https://orca.example.ch");
  });
});
