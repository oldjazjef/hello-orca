import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LoginStaging, stagedItems } from "../src/mounts.js";

/** All files under `dir` as relative paths (sorted). */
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
  writeFileSync(join(home, ".claude", "history.jsonl"), "secret");
  writeFileSync(join(home, ".claude", "projects", "p", "session.jsonl"), "History");
  writeFileSync(join(home, ".claude", "commands", "review.md"), "Command");
  writeFileSync(join(home, ".claude.json"), "{}");
  writeFileSync(join(home, ".codex", "auth.json"), "{}");
  writeFileSync(join(home, ".codex", "config.toml"), "model = 'x'");
  writeFileSync(join(home, ".codex", "sessions", "s.jsonl"), "History");
  writeFileSync(join(home, ".ssh", "id_ed25519"), "PRIVATE KEY");
  writeFileSync(join(home, ".git-credentials"), "https://u:t@github.com");
  writeFileSync(join(home, ".gitconfig"), "[user]");
  return home;
}

describe("LoginStaging: only the allowed CLI logins", () => {
  it("copies Claude and Codex files, but never histories, SSH keys, git credentials or .gitconfig", () => {
    const home = homeWithSecrets();
    const dir = join(mkdtempSync(join(tmpdir(), "orca-stage-")), "host-login");
    const staging = new LoginStaging(dir, home);
    expect(staging.refresh()).toEqual([]);
    expect(listing(dir)).toEqual(["claude.json", "claude/.credentials.json", "claude/commands/review.md", "claude/settings.json", "codex/auth.json", "codex/config.toml"]);
    expect(staging.mount()).toEqual({ hostPath: dir, containerPath: "/orca/host-login", readOnly: true });
  });

  it("keeps the source's modification time (the sync in the container compares it) and adopts renewals", () => {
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

  it("removes entries that no longer exist on the host (sign-out)", () => {
    const home = homeWithSecrets();
    const dir = join(mkdtempSync(join(tmpdir(), "orca-stage-")), "host-login");
    const staging = new LoginStaging(dir, home);
    staging.refresh();
    expect(existsSync(join(dir, "codex", "auth.json"))).toBe(true);
    rmSync(join(home, ".codex", "auth.json"));
    staging.refresh();
    expect(existsSync(join(dir, "codex", "auth.json"))).toBe(false);
  });

  it("resolves symlinks in allowed folders to files instead of pointing to the host", () => {
    const home = homeWithSecrets();
    symlinkSync(join(home, ".claude", "settings.json"), join(home, ".claude", "commands", "link.md"));
    const dir = join(mkdtempSync(join(tmpdir(), "orca-stage-")), "host-login");
    new LoginStaging(dir, home).refresh();
    const copy = join(dir, "claude", "commands", "link.md");
    expect(statSync(copy).isFile()).toBe(true);
    expect(readFileSync(copy, "utf8")).toBe("{}");
  });

  it("names only Claude and Codex entries", () => {
    for (const item of stagedItems()) {
      expect(item.source).toMatch(/^\.(claude|codex)/);
      expect(item.source).not.toMatch(/ssh|git|gh/);
    }
  });
});
