import { chmodSync, cpSync, existsSync, mkdirSync, renameSync, rmSync, statSync, utimesSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { BindMount } from "./docker.js";

// Zwei getrennte Mengen von Zugangsdaten, die nie im selben Container landen:
//
// 1. CLI-Logins (Claude, Codex) für den Container des Agents. Die CLIs brauchen ihren Login, um zu arbeiten. Dieses Restrisiko
//    bleibt: Der Agent kann seinen eigenen Claude-/Codex-Login lesen. Sichtbar ist aber nur, was der Entrypoint braucht, nicht
//    der übrige Inhalt von `~/.claude` (z. B. `projects/` mit allen Sitzungsverläufen) oder `~/.codex`.
// 2. Git-, SSH- und GitHub-Zugangsdaten nur für den Git-Sidecar (`git-sidecar.ts`), nie für den Agent.

/** Ordner im Container, unter dem die Logins des Hosts read-only erscheinen. */
export const HOST_LOGIN_DIR = "/orca/host-login";

/** Dateien und Ordner von `~/.claude`, die der Agent bekommt (Zugangsdaten, Einstellungen, eigene Befehle); nicht der Verlauf. */
export const CLAUDE_LOGIN_ITEMS: readonly string[] = [".credentials.json", "settings.json", "settings.local.json", "CLAUDE.md", "commands", "agents"];
/** Dateien von `~/.codex`, die der Agent bekommt (Login und Einstellungen); nicht Sitzungen oder Logs. */
export const CODEX_LOGIN_ITEMS: readonly string[] = ["auth.json", "config.toml"];

interface StagedItem {
  /** Pfad relativ zum Home des Hosts. */
  readonly source: string;
  /** Pfad relativ zum Staging-Ordner (und damit zu `HOST_LOGIN_DIR`). */
  readonly target: string;
}

/** Alle Einträge, die der Agent sehen darf. Mehr landet nicht im Staging-Ordner. */
export function stagedItems(): readonly StagedItem[] {
  return [
    ...CLAUDE_LOGIN_ITEMS.map((item) => ({ source: join(".claude", item), target: join("claude", item) })),
    { source: ".claude.json", target: "claude.json" },
    ...CODEX_LOGIN_ITEMS.map((item) => ({ source: join(".codex", item), target: join("codex", item) })),
  ];
}

/**
 * Staging-Ordner der CLI-Logins. Statt `~/.claude` und `~/.codex` ganz zu mounten, kopiert der Host nur die erlaubten
 * Einträge (`stagedItems`) in einen eigenen Ordner und mountet diesen read-only nach `/orca/host-login`. Ein Ordner statt
 * einzelner Datei-Mounts, weil eine Datei, die der Host atomar ersetzt (Token-Erneuerung der CLI), im Container sonst auf den
 * alten Stand zeigt. `refresh` läuft vor jedem Runner-Start und vor jedem Job; Änderungszeiten bleiben erhalten (der
 * Abgleich im Container vergleicht sie, siehe `login-sync.ts`). Symbolische Links werden aufgelöst, es landen nur Dateien im
 * Ordner.
 */
export class LoginStaging {
  constructor(
    private readonly dir: string,
    private readonly home: string = homedir(),
  ) {}

  /** Der read-only Mount des Staging-Ordners. */
  mount(): BindMount {
    return { hostPath: this.dir, containerPath: HOST_LOGIN_DIR, readOnly: true };
  }

  /** Gleicht den Staging-Ordner mit dem Home des Hosts ab: Neues kopieren, Entferntes löschen. Fehler einzelner Einträge werden gemeldet. */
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

/** Kopiert eine Datei atomar (über eine temporäre Datei) oder einen Ordner; die Änderungszeit der Quelle bleibt erhalten. */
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
  /** Pfad relativ zum Home des Hosts. */
  readonly source: string;
  /** Name unter `HOST_LOGIN_DIR` im Sidecar (muss zu `images/runner/orca-git.sh` passen). */
  readonly target: string;
}

/** Ziel des gh-Logins unter `HOST_LOGIN_DIR`. */
const GH_TARGET = "gh";

/**
 * Git-, SSH- und GitHub-Zugangsdaten für den Git-Sidecar (FR-REPO-03, FR-MERGE-01). Bewusst ohne `~/.gitconfig`: Die
 * Commit-Identität liefert der Host als Umgebungsvariablen (`git-identity.ts`), und eine fremde Git-Konfiguration hätte im
 * Sidecar nichts zu suchen. Diese Mounts bekommt nie der Container des Agents.
 */
export const CREDENTIAL_SOURCES: readonly CredentialSource[] = [
  { source: ".git-credentials", target: "git-credentials" },
  { source: ".ssh", target: "ssh" },
  { source: ".config/gh", target: GH_TARGET },
];

/**
 * Bind-Mounts der vorhandenen Zugangsdaten für den Git-Sidecar. Der gh-Login liegt dort, wohin `GH_CONFIG_DIR` zeigt (wie bei
 * `gh` selbst), sonst in `~/.config/gh`. Unter Windows setzt `orca-host.ps1` `GH_CONFIG_DIR` auf `%APPDATA%\GitHub CLI`, wie der
 * Docker-Daemon es sieht: Ein Pfad unter `~/.config/gh` gibt es dort nicht, der Sidecar bekäme sonst einen leeren Ordner.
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
