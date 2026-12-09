import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LoginStaging, stagedItems } from "../src/mounts.js";

/** Alle Dateien unter `dir` als relative Pfade (sortiert). */
function listing(dir: string, prefix = ""): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) => (entry.isDirectory() ? listing(join(dir, entry.name), `${prefix}${entry.name}/`) : [`${prefix}${entry.name}`]))
    .sort();
}

function homeWithSecrets(): string {
  const home = mkdtempSync(join(tmpdir(), "orca-home-"));
  mkdirSync(join(home, ".claude", "projects", "p"), { recursive: true });
  mkdirSync(join(home, ".claude", "commands"));
  mkdirSync(join(home, ".codex", "sessions"), { recursive: true });
  mkdirSync(join(home, ".ssh"));
  writeFileSync(join(home, ".claude", ".credentials.json"), '{"claudeAiOauth":{}}');
  writeFileSync(join(home, ".claude", "settings.json"), "{}");
  writeFileSync(join(home, ".claude", "history.jsonl"), "geheim");
  writeFileSync(join(home, ".claude", "projects", "p", "session.jsonl"), "Verlauf");
  writeFileSync(join(home, ".claude", "commands", "review.md"), "Befehl");
  writeFileSync(join(home, ".claude.json"), "{}");
  writeFileSync(join(home, ".codex", "auth.json"), "{}");
  writeFileSync(join(home, ".codex", "config.toml"), "model = 'x'");
  writeFileSync(join(home, ".codex", "sessions", "s.jsonl"), "Verlauf");
  writeFileSync(join(home, ".ssh", "id_ed25519"), "PRIVATE KEY");
  writeFileSync(join(home, ".git-credentials"), "https://u:t@github.com");
  writeFileSync(join(home, ".gitconfig"), "[user]");
  return home;
}

describe("LoginStaging: nur die erlaubten CLI-Logins", () => {
  it("kopiert Claude- und Codex-Dateien, aber nie Verläufe, SSH-Schlüssel, Git-Zugangsdaten oder .gitconfig", () => {
    const home = homeWithSecrets();
    const dir = join(mkdtempSync(join(tmpdir(), "orca-stage-")), "host-login");
    const staging = new LoginStaging(dir, home);
    expect(staging.refresh()).toEqual([]);
    expect(listing(dir)).toEqual(["claude.json", "claude/.credentials.json", "claude/commands/review.md", "claude/settings.json", "codex/auth.json", "codex/config.toml"]);
    expect(staging.mount()).toEqual({ hostPath: dir, containerPath: "/orca/host-login", readOnly: true });
  });

  it("behält die Änderungszeit der Quelle (der Abgleich im Container vergleicht sie) und übernimmt Erneuerungen", () => {
    const home = homeWithSecrets();
    const dir = join(mkdtempSync(join(tmpdir(), "orca-stage-")), "host-login");
    const staging = new LoginStaging(dir, home);
    const credentials = join(home, ".claude", ".credentials.json");
    utimesSync(credentials, new Date("2026-12-01T10:00:00Z"), new Date("2026-12-01T10:00:00Z"));
    staging.refresh();
    expect(statSync(join(dir, "claude", ".credentials.json")).mtimeMs).toBe(Date.parse("2026-12-01T10:00:00Z"));
    writeFileSync(credentials, '{"neu":true}');
    utimesSync(credentials, new Date("2026-12-05T10:00:00Z"), new Date("2026-12-05T10:00:00Z"));
    staging.refresh();
    expect(readFileSync(join(dir, "claude", ".credentials.json"), "utf8")).toBe('{"neu":true}');
    expect(statSync(join(dir, "claude", ".credentials.json")).mtimeMs).toBe(Date.parse("2026-12-05T10:00:00Z"));
  });

  it("entfernt Einträge, die auf dem Host nicht mehr existieren (Abmeldung)", () => {
    const home = homeWithSecrets();
    const dir = join(mkdtempSync(join(tmpdir(), "orca-stage-")), "host-login");
    const staging = new LoginStaging(dir, home);
    staging.refresh();
    expect(existsSync(join(dir, "codex", "auth.json"))).toBe(true);
    rmSync(join(home, ".codex", "auth.json"));
    staging.refresh();
    expect(existsSync(join(dir, "codex", "auth.json"))).toBe(false);
  });

  it("löst Symlinks in erlaubten Ordnern zu Dateien auf, statt auf den Host zu verweisen", () => {
    const home = homeWithSecrets();
    symlinkSync(join(home, ".claude", "settings.json"), join(home, ".claude", "commands", "link.md"));
    const dir = join(mkdtempSync(join(tmpdir(), "orca-stage-")), "host-login");
    new LoginStaging(dir, home).refresh();
    const copy = join(dir, "claude", "commands", "link.md");
    expect(statSync(copy).isFile()).toBe(true);
    expect(readFileSync(copy, "utf8")).toBe("{}");
  });

  it("nennt nur Claude- und Codex-Einträge", () => {
    for (const item of stagedItems()) {
      expect(item.source).toMatch(/^\.(claude|codex)/);
      expect(item.source).not.toMatch(/ssh|git|gh/);
    }
  });
});
