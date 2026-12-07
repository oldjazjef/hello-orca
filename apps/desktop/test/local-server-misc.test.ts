import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LocalServerRequest, LocalServerResponse } from "../src/ipc.js";
import { resolveServerPaths } from "../src/local-server/paths.js";
import { NodeCommandRunner } from "../src/local-server/runner.js";
import { loadSettings, saveSettings } from "../src/local-server/settings.js";

describe("LocalServerRequest", () => {
  const config = { host: "localhost", tlsMode: "off", version: "latest", httpPort: 80, httpsPort: 443 };

  it("akzeptiert gültige Anfragen und normalisiert die Einstellungen", () => {
    expect(LocalServerRequest.safeParse({ action: "status" }).success).toBe(true);
    expect(LocalServerRequest.safeParse({ action: "pick-image" }).success).toBe(true);
    expect(LocalServerRequest.safeParse({ action: "load-image", file: "C:\\x\\orca-server-image-1.2.3.tar.gz" }).success).toBe(true);
    expect(LocalServerRequest.safeParse({ action: "update", file: "/tmp/orca-server-image-1.2.3.tar.gz" }).success).toBe(true);
    const parsed = LocalServerRequest.safeParse({ action: "install", config: { ...config, host: "HTTP://Orca.ch/" } });
    expect(parsed.success && parsed.data.action === "install" && parsed.data.config.host).toBe("orca.ch");
  });

  it("lehnt unbekannte Aktionen, falsche Typen und Grenzverletzungen ab", () => {
    expect(LocalServerRequest.safeParse({ action: "rm-rf" }).success).toBe(false);
    expect(LocalServerRequest.safeParse({ action: "logs", lines: 0 }).success).toBe(false);
    expect(LocalServerRequest.safeParse({ action: "logs", lines: 5000 }).success).toBe(false);
    expect(LocalServerRequest.safeParse({ action: "uninstall", purge: "ja" }).success).toBe(false);
    expect(LocalServerRequest.safeParse({ action: "login", user: "a", token: "x" }).success).toBe(false);
    expect(LocalServerRequest.safeParse({ action: "update", file: "" }).success).toBe(false);
    expect(LocalServerRequest.safeParse({ action: "update", version: "1.2.3" }).success).toBe(false);
    expect(LocalServerRequest.safeParse({ action: "load-image", file: "x".repeat(5000) }).success).toBe(false);
    expect(LocalServerRequest.safeParse("start").success).toBe(false);
  });
});

describe("LocalServerResponse", () => {
  it("unterscheidet die Antworten über kind", () => {
    expect(LocalServerResponse.safeParse({ kind: "done", message: "ok" }).success).toBe(true);
    expect(LocalServerResponse.safeParse({ kind: "error", error: "x" }).success).toBe(true);
    expect(LocalServerResponse.safeParse({ kind: "file", path: null }).success).toBe(true);
    expect(LocalServerResponse.safeParse({ kind: "image-loaded", message: "ok", version: "1.2.3" }).success).toBe(true);
    expect(LocalServerResponse.safeParse({ kind: "done" }).success).toBe(false);
    expect(LocalServerResponse.safeParse({ kind: "nope" }).success).toBe(false);
  });
});

describe("resolveServerPaths", () => {
  it("nimmt im Paket resources/server, sonst dist/server-bundle", () => {
    const base = { resourcesPath: join("res"), distDir: join("dist"), userDataDir: join("data") };
    expect(resolveServerPaths({ ...base, isPackaged: true })).toEqual({ bundleDir: join("res", "server"), serverDir: join("data", "server") });
    expect(resolveServerPaths({ ...base, isPackaged: false }).bundleDir).toBe(join("dist", "server-bundle"));
  });
});

describe("Einstellungen", () => {
  it("Standard: Autostart aus; speichert und liest zurück", () => {
    const dir = mkdtempSync(join(tmpdir(), "orca-desktop-settings-"));
    try {
      const file = join(dir, "local-server.json");
      expect(loadSettings(file)).toEqual({ autostart: false });
      saveSettings(file, { autostart: true });
      expect(loadSettings(file)).toEqual({ autostart: true });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("NodeCommandRunner", () => {
  const runner = new NodeCommandRunner();

  it("führt Programme ohne Shell aus, liest stdin und liefert Zeilen", async () => {
    const seen: string[] = [];
    const script = "process.stdin.on('data', (d) => { process.stdout.write('ein:' + d + '\\n'); process.stderr.write('$HOME;|\\n'); });";
    const result = await runner.run(process.execPath, ["-e", script], { cwd: tmpdir(), input: "geheim", onLine: (l) => seen.push(l) });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("ein:geheim");
    expect(result.stderr).toContain("$HOME;|");
    expect(seen).toEqual(expect.arrayContaining(["ein:geheim", "$HOME;|"]));
  });

  it("meldet ein fehlendes Programm", async () => {
    const result = await runner.run("orca-gibt-es-nicht", [], { cwd: tmpdir() });
    expect(result).toMatchObject({ exitCode: null, failure: "not-found" });
  });

  it("bricht nach dem Zeitlimit ab", async () => {
    const result = await runner.run(process.execPath, ["-e", "setTimeout(() => undefined, 10000)"], { cwd: tmpdir(), timeoutMs: 200 });
    expect(result.failure).toBe("timeout");
  });
});
