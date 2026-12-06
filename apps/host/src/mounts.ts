import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { BindMount } from "./docker.js";

/** Ordner im Container, unter dem die Logins des Hosts read-only erscheinen; der Entrypoint kopiert sie nach `$HOME`. */
export const HOST_LOGIN_DIR = "/orca/host-login";

interface LoginSource {
  /** Pfad relativ zum Home-Verzeichnis des Hosts. */
  readonly source: string;
  /** Name unter `HOST_LOGIN_DIR` (muss zum Entrypoint des Runner-Images passen). */
  readonly target: string;
}

/**
 * Logins und Git-Zugangsdaten, die (falls vorhanden) read-only in den Runner gemountet werden:
 * Claude-Login und Codex-Login (FR-RUN-03, FR-HOST-08; der Entrypoint übernimmt von Codex nur `auth.json` und `config.toml`),
 * Git-Konfiguration/Schlüssel für das Klonen und Push (FR-REPO-03) sowie das
 * GitHub-CLI-Login für Pull Requests (FR-MERGE-01).
 * Sie bleiben auf dem Host und werden nie an den Server übertragen.
 */
export const LOGIN_SOURCES: readonly LoginSource[] = [
  { source: ".claude", target: "claude" },
  { source: ".claude.json", target: "claude.json" },
  { source: ".codex", target: "codex" },
  { source: ".gitconfig", target: "gitconfig" },
  { source: ".git-credentials", target: "git-credentials" },
  { source: ".ssh", target: "ssh" },
  { source: ".config/gh", target: "gh" },
];

export function loginMounts(home: string = homedir(), exists: (path: string) => boolean = existsSync): BindMount[] {
  return LOGIN_SOURCES.flatMap((entry) => {
    const hostPath = join(home, entry.source);
    return exists(hostPath) ? [{ hostPath, containerPath: `${HOST_LOGIN_DIR}/${entry.target}`, readOnly: true }] : [];
  });
}
