import type { LoginProvider } from "@orca/protocol";
import type { ContainerExec, ExecResult } from "./container-exec.js";
import { errorText } from "./errors.js";
import { codexLastRefresh, type LoginStore } from "./login-store.js";
import type { Logger } from "./runner-manager.js";

// Logins vor jedem Job frisch in den Runner bringen. Bisher kopierte der Entrypoint die Logins nur einmal beim Start des
// Containers; erneuerte die CLI auf dem Rechner danach ihre Sitzung (Claude rotiert dabei das Refresh-Token), war die
// Kopie im Runner tot («OAuth session expired and could not be refreshed»).
//
// - hello-orca-Login (in hello-orca angemeldet): Der Host schreibt die Zugangsdaten per Standardeingabe in den Container (nie in eine
//   Argumentliste). Claude bekommt sein Token beim Start als CLAUDE_CODE_OAUTH_TOKEN (aus einer Datei im Container).
//   Codex erneuert sein Token selbst; ein neuerer Stand im Container wird nach dem Job zurück auf den Host übernommen.
// - Login auf dem Rechner: Der Container kopiert ihn aus dem read-only Mount `/orca/host-login`, sobald er dort neuer ist
//   als die letzte Übernahme. Erneuert der Runner selbst, bleibt sein Stand, bis der Rechner wieder erneuert.

/** Ordner im Container (unter `$HOME`) für hello-orca-Logins und Zeitstempel der Übernahmen. */
export const CONTAINER_LOGIN_DIR = ".orca-login";
/** Datei im Container mit dem Claude-Token des hello-orca-Logins. */
export const CLAUDE_TOKEN_FILE = `${CONTAINER_LOGIN_DIR}/claude-token`;

/**
 * Übernimmt Logins vom Rechner, die neuer sind als die letzte Übernahme. Argumente: je Anbieter `1` (übernehmen) oder
 * `0` (hello-orca-Login hat Vorrang). `touch -r` gibt dem Zeitstempel die Zeit der Quelle, `-nt` vergleicht damit.
 */
export const HOST_LOGIN_SYNC_SCRIPT = [
  'set -u; L=/orca/host-login; O="$HOME/.orca-login"; mkdir -p "$O"; chmod 700 "$O"',
  'take() { src="$1"; dst="$2"; stamp="$O/$3.stamp"; [ -f "$src" ] || return 0; if [ ! -f "$stamp" ] || [ "$src" -nt "$stamp" ]; then mkdir -p "$(dirname "$dst")"; cp "$src" "$dst.orca-tmp" && chmod 600 "$dst.orca-tmp" && mv -f "$dst.orca-tmp" "$dst" && touch -r "$src" "$stamp"; fi; }',
  'if [ "$1" = 1 ]; then take "$L/claude/.credentials.json" "$HOME/.claude/.credentials.json" claude; rm -f "$O/claude-token"; fi',
  'if [ "$2" = 1 ]; then take "$L/codex/auth.json" "$HOME/.codex/auth.json" codex; fi',
  'if [ "$3" = 1 ]; then take "$L/gh/hosts.yml" "$HOME/.config/gh/hosts.yml" gh; fi',
].join("\n");

/** Schreibt die Standardeingabe atomar nach `$HOME/<pfad>` (Modus 0600). */
export const WRITE_FILE_SCRIPT = 'umask 077; f="$HOME/$1"; mkdir -p "$(dirname "$f")"; cat > "$f.orca-tmp" && mv -f "$f.orca-tmp" "$f"';

/** Gibt `$HOME/<pfad>` aus, falls vorhanden (sonst nichts, Exit-Code 0). */
export const READ_FILE_SCRIPT = 'f="$HOME/$1"; if [ -f "$f" ]; then cat "$f"; fi';

/** Setzt CLAUDE_CODE_OAUTH_TOKEN aus der Datei des hello-orca-Logins (falls vorhanden) und startet dann den Befehl. */
export const CLAUDE_TOKEN_WRAPPER = `t="$HOME/${CLAUDE_TOKEN_FILE}"; if [ -s "$t" ]; then CLAUDE_CODE_OAUTH_TOKEN="$(cat "$t")"; export CLAUDE_CODE_OAUTH_TOKEN; fi; exec "$@"`;

/** Startbefehl von Claude mit dem Token des hello-orca-Logins. */
export function withClaudeToken(argv: readonly string[]): string[] {
  return ["sh", "-c", CLAUDE_TOKEN_WRAPPER, "orca-claude", ...argv];
}

/** Was ein Job über die Logins wissen muss. */
export interface JobLogins {
  /** Bringt die Logins vor dem Job in den Container. Fehler werden protokolliert, der Job läuft trotzdem. */
  prepare(container: string): Promise<void>;
  /** Übernimmt nach dem Job, was die CLI im Container erneuert hat (Codex). */
  collect(container: string): Promise<void>;
  /** Die CLI wurde abgewiesen: Status `expired`, bis neu angemeldet wird. */
  reject(provider: LoginProvider, detail: string): void;
}

export class RunnerLoginSync implements JobLogins {
  constructor(
    private readonly store: LoginStore,
    private readonly exec: ContainerExec,
    private readonly logger: Logger,
  ) {}

  async prepare(container: string): Promise<void> {
    try {
      const fromHost = (provider: LoginProvider): string => (this.store.source(provider) === "orca" ? "0" : "1");
      await this.must(container, ["sh", "-c", HOST_LOGIN_SYNC_SCRIPT, "orca-login", fromHost("claude"), fromHost("codex"), fromHost("github")]);
      const claude = this.store.secret("claude");
      if (claude !== undefined) {
        await this.write(container, CLAUDE_TOKEN_FILE, claude.trim());
      }
      await this.syncCodex(container);
      const github = this.store.secret("github");
      if (github !== undefined) {
        const current = await this.read(container, ".config/gh/hosts.yml");
        if (current !== github) {
          await this.write(container, ".config/gh/hosts.yml", github);
          // gh als Git-Credential-Helper für github.com (Push per HTTPS), auch wenn beim Start kein gh-Login da war.
          await this.must(container, ["gh", "auth", "setup-git", "--hostname", "github.com"]);
        }
      }
    } catch (error) {
      this.logger.warn(`Logins konnten nicht in den Runner übernommen werden: ${errorText(error)}`);
    }
  }

  async collect(container: string): Promise<void> {
    try {
      await this.syncCodex(container);
    } catch (error) {
      this.logger.warn(`Codex-Login aus dem Runner nicht übernommen: ${errorText(error)}`);
    }
  }

  reject(provider: LoginProvider, detail: string): void {
    this.store.reject(provider, detail);
  }

  /** Codex rotiert sein Refresh-Token: Der neuere Stand (Host oder Container) gewinnt und wird auf die andere Seite kopiert. */
  private async syncCodex(container: string): Promise<void> {
    const stored = this.store.secret("codex");
    if (stored === undefined) {
      return;
    }
    const current = await this.read(container, ".codex/auth.json");
    if (current === stored) {
      return;
    }
    if (current !== "" && codexLastRefresh(current) > codexLastRefresh(stored)) {
      this.store.updateSecret("codex", current);
      return;
    }
    await this.write(container, ".codex/auth.json", stored);
  }

  private async read(container: string, path: string): Promise<string> {
    return (await this.must(container, ["sh", "-c", READ_FILE_SCRIPT, "orca-login", path])).stdout;
  }

  private async write(container: string, path: string, content: string): Promise<void> {
    await this.must(container, ["sh", "-c", WRITE_FILE_SCRIPT, "orca-login", path], content);
  }

  private async must(container: string, argv: readonly string[], stdin?: string): Promise<ExecResult> {
    const result = await this.exec.start(container, argv, stdin === undefined ? {} : { stdin }).finished;
    if (result.exitCode !== 0) {
      throw new Error(`${argv.slice(0, 3).join(" ")} endete mit Code ${String(result.exitCode)}${result.stderr.trim() === "" ? "" : `: ${result.stderr.trim().slice(0, 300)}`}`);
    }
    return result;
  }
}

/** Meldungen, mit denen die CLIs einen abgelaufenen oder ungültigen Login quittieren (an den gepinnten Versionen). */
const LOGIN_FAILURE_PATTERNS: Readonly<Record<"claude" | "codex", RegExp>> = {
  claude:
    /failed to authenticate|oauth (session|token) (has )?(expired|been revoked)|oauth session expired|authentication_error|invalid api key|invalid bearer token|please run \/login|not logged in|\b401\b[^\n]*(unauthori[sz]ed|auth)/i,
  codex:
    /\b401 unauthorized\b|refresh_token_reused|refresh token (was|has) (already )?been used|access token could not be refreshed|please (log|sign) ?in again|not logged in|token_expired|authentication token (is|has) expired|provided authentication token is expired/i,
};

/**
 * Ob ein fehlgeschlagener Lauf an der Anmeldung gescheitert ist; liefert dann die Zeile mit dem Grund. Nur für Claude und
 * Codex (die Capabilities mit eigener CLI).
 */
export function detectLoginFailure(provider: "claude" | "codex", texts: readonly (string | undefined)[]): string | undefined {
  for (const text of texts) {
    if (text === undefined) {
      continue;
    }
    for (const line of text.split("\n")) {
      if (LOGIN_FAILURE_PATTERNS[provider].test(line)) {
        return line.trim().slice(0, 300);
      }
    }
  }
  return undefined;
}
