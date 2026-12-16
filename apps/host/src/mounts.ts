import { chmodSync, cpSync, existsSync, mkdirSync, renameSync, rmSync, statSync, utimesSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { BindMount } from "./docker.js";

// Two separate sets of credentials that never end up in the same container:
//
// 1. CLI logins (Claude, Codex) for the agent's container. The CLIs need their login to work. This residual risk
//    remains: the agent can read its own Claude/Codex login. But only what the entrypoint needs is visible, not
//    the rest of `~/.claude` (e.g. `projects/` with all session histories) or `~/.codex`.
// 2. Git, SSH and GitHub credentials only for the git sidecar (`git-sidecar.ts`), never for the agent.

/** Folder in the container under which the host's logins appear read-only. */
export const HOST_LOGIN_DIR = "/orca/host-login";

/** Files and folders of `~/.claude` that the agent gets (credentials, settings, custom commands); not the history. */
export const CLAUDE_LOGIN_ITEMS: readonly string[] = [".credentials.json", "settings.json", "settings.local.json", "CLAUDE.md", "commands", "agents"];
/** Files of `~/.codex` that the agent gets (login and settings); not sessions or logs. */
export const CODEX_LOGIN_ITEMS: readonly string[] = ["auth.json", "config.toml"];

interface StagedItem {
  /** Path relative to the host's home. */
  readonly source: string;
  /** Path relative to the staging folder (and thus to `HOST_LOGIN_DIR`). */
  readonly target: string;
}

/** All entries the agent may see. Nothing more ends up in the staging folder. */
export function stagedItems(): readonly StagedItem[] {
  return [
    ...CLAUDE_LOGIN_ITEMS.map((item) => ({ source: join(".claude", item), target: join("claude", item) })),
    { source: ".claude.json", target: "claude.json" },
    ...CODEX_LOGIN_ITEMS.map((item) => ({ source: join(".codex", item), target: join("codex", item) })),
  ];
}

/**
 * Staging folder of the CLI logins. Instead of mounting `~/.claude` and `~/.codex` entirely, the host copies only the allowed
 * entries (`stagedItems`) into a folder of its own and mounts it read-only at `/orca/host-login`. A folder instead of
 * individual file mounts, because a file that the host replaces atomically (token renewal by the CLI) would otherwise point to the
 * old state in the container. `refresh` runs before every runner start and before every job; modification times are preserved (the
 * sync in the container compares them, see `login-sync.ts`). Symbolic links are resolved, only files end up in the
 * folder.
 */
export class LoginStaging {
  constructor(
    private readonly dir: string,
    private readonly home: string = homedir(),
  ) {}

  /** The read-only mount of the staging folder. */
  mount(): BindMount {
    return { hostPath: this.dir, containerPath: HOST_LOGIN_DIR, readOnly: true };
  }

  /** Syncs the staging folder with the host's home: copy what is new, delete what was removed. Errors of individual entries are reported. */
  refresh(): string[] {
    const problems: string[] = [];
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    for (const item of stagedItems()) {
      const from = join(this.home, item.source);
      const to = join(this.dir, item.target);
      try {
        if (!existsSync(from)) {
          rmSync(to, { recursive: true, force: true });
          continue;
        }
        mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
        copyEntry(from, to);
      } catch (error: unknown) {
        problems.push(`${item.source}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return problems;
  }
}

/** Copies a file atomically (via a temporary file) or a folder; the source's modification time is preserved. */
function copyEntry(from: string, to: string): void {
  const info = statSync(from);
  if (info.isDirectory()) {
    rmSync(to, { recursive: true, force: true });
    cpSync(from, to, { recursive: true, dereference: true, preserveTimestamps: true });
    return;
  }
  const temporary = `${to}.orca-tmp`;
  cpSync(from, temporary, { dereference: true });
  chmodSync(temporary, 0o600);
  utimesSync(temporary, info.atime, info.mtime);
  if (existsSync(to) && statSync(to).isDirectory()) {
    rmSync(to, { recursive: true, force: true });
  }
  renameSync(temporary, to);
}

interface CredentialSource {
  /** Path relative to the host's home. */
  readonly source: string;
  /** Name under `HOST_LOGIN_DIR` in the sidecar (must match `images/runner/orca-git.sh`). */
  readonly target: string;
}

/** Target of the gh login under `HOST_LOGIN_DIR`. */
const GH_TARGET = "gh";

/**
 * Git, SSH and GitHub credentials for the git sidecar (FR-REPO-03, FR-MERGE-01). Deliberately without `~/.gitconfig`: the
 * commit identity is supplied by the host as environment variables (`git-identity.ts`), and a foreign git configuration would have
 * no business in the sidecar. The agent's container never gets these mounts.
 */
export const CREDENTIAL_SOURCES: readonly CredentialSource[] = [
  { source: ".git-credentials", target: "git-credentials" },
  { source: ".ssh", target: "ssh" },
  { source: ".config/gh", target: GH_TARGET },
];

/**
 * Bind mounts of the existing credentials for the git sidecar. The gh login is where `GH_CONFIG_DIR` points (as with
 * `gh` itself), otherwise in `~/.config/gh`. On Windows `orca-host.ps1` sets `GH_CONFIG_DIR` to `%APPDATA%\GitHub CLI`, as the
 * Docker daemon sees it: a path under `~/.config/gh` does not exist there, the sidecar would otherwise get an empty folder.
 */
export function credentialMounts(
  home: string = homedir(),
  exists: (path: string) => boolean = existsSync,
  ghConfigDir: string | undefined = process.env["GH_CONFIG_DIR"],
): BindMount[] {
  return CREDENTIAL_SOURCES.flatMap((entry) => {
    const hostPath = entry.target === GH_TARGET && ghConfigDir !== undefined && ghConfigDir !== "" ? ghConfigDir : join(home, entry.source);
    return exists(hostPath) ? [{ hostPath, containerPath: `${HOST_LOGIN_DIR}/${entry.target}`, readOnly: true }] : [];
  });
}
