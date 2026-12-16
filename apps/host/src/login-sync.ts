import type { LoginProvider } from "@orca/protocol";
import type { ContainerExec, ExecResult } from "./container-exec.js";
import { errorText } from "./errors.js";
import { codexLastRefresh, type LoginStore } from "./login-store.js";
import type { Logger } from "./runner-manager.js";

// Bring logins fresh into the runner before every job. Previously the entrypoint copied the logins only once at container
// start; if the CLI on the machine renewed its session afterwards (Claude rotates the refresh token in the process), the
// copy in the runner was dead ("OAuth session expired and could not be refreshed").
//
// - hello-orca login (signed in within hello-orca): the host writes the credentials via standard input into the container (never into an
//   argument list). Claude gets its token at start as CLAUDE_CODE_OAUTH_TOKEN (from a file in the container).
//   Codex renews its token itself; a newer state in the container is adopted back to the host after the job.
// - Login on the machine: the host copies only the allowed files into the staging folder (`LoginStaging`, `mounts.ts`),
//   which lies read-only as `/orca/host-login` in the container. The container adopts them as soon as they are newer there
//   than the last adoption. If the runner renews itself, its state stays until the machine renews again.
// - GitHub login: does not belong in the agent's container. It lives only in the git sidecar (`git-sidecar.ts`).

/** Folder in the container (under `$HOME`) for hello-orca logins and timestamps of the adoptions. */
export const CONTAINER_LOGIN_DIR = ".orca-login";
/** File in the container with the Claude token of the hello-orca login. */
export const CLAUDE_TOKEN_FILE = `${CONTAINER_LOGIN_DIR}/claude-token`;

/**
 * Adopts logins from the machine that are newer than the last adoption. Arguments: per provider (Claude, Codex) `1`
 * (adopt) or `0` (hello-orca login takes precedence). `touch -r` gives the timestamp the time of the source, `-nt` compares with it.
 */
export const HOST_LOGIN_SYNC_SCRIPT = [
  'set -u; L=/orca/host-login; O="$HOME/.orca-login"; mkdir -p "$O"; chmod 700 "$O"',
  'take() { src="$1"; dst="$2"; stamp="$O/$3.stamp"; [ -f "$src" ] || return 0; if [ ! -f "$stamp" ] || [ "$src" -nt "$stamp" ]; then mkdir -p "$(dirname "$dst")"; cp "$src" "$dst.orca-tmp" && chmod 600 "$dst.orca-tmp" && mv -f "$dst.orca-tmp" "$dst" && touch -r "$src" "$stamp"; fi; }',
  'if [ "$1" = 1 ]; then take "$L/claude/.credentials.json" "$HOME/.claude/.credentials.json" claude; rm -f "$O/claude-token"; fi',
  'if [ "$2" = 1 ]; then take "$L/codex/auth.json" "$HOME/.codex/auth.json" codex; fi',
].join("\n");

/** Writes standard input atomically to `$HOME/<path>` (mode 0600). */
export const WRITE_FILE_SCRIPT = 'umask 077; f="$HOME/$1"; mkdir -p "$(dirname "$f")"; cat > "$f.orca-tmp" && mv -f "$f.orca-tmp" "$f"';

/** Prints `$HOME/<path>` if present (otherwise nothing, exit code 0). */
export const READ_FILE_SCRIPT = 'f="$HOME/$1"; if [ -f "$f" ]; then cat "$f"; fi';

/** Sets CLAUDE_CODE_OAUTH_TOKEN from the hello-orca login's file (if present) and then starts the command. */
export const CLAUDE_TOKEN_WRAPPER = `t="$HOME/${CLAUDE_TOKEN_FILE}"; if [ -s "$t" ]; then CLAUDE_CODE_OAUTH_TOKEN="$(cat "$t")"; export CLAUDE_CODE_OAUTH_TOKEN; fi; exec "$@"`;

/** Start command of Claude with the hello-orca login's token. */
export function withClaudeToken(argv: readonly string[]): string[] {
  return ["sh", "-c", CLAUDE_TOKEN_WRAPPER, "orca-claude", ...argv];
}

/** What a job needs to know about the logins. */
export interface JobLogins {
  /** Brings the logins into the container before the job. Errors are logged, the job runs anyway. */
  prepare(container: string): Promise<void>;
  /** Adopts after the job what the CLI renewed in the container (Codex). */
  collect(container: string): Promise<void>;
  /** The CLI was rejected: status `expired` until signed in again. */
  reject(provider: LoginProvider, detail: string): void;
}

export class RunnerLoginSync implements JobLogins {
  constructor(
    private readonly store: LoginStore,
    private readonly exec: ContainerExec,
    private readonly logger: Logger,
    /** Before every job syncs the staging folder of the CLI logins with the host's home (`LoginStaging.refresh`). */
    private readonly refreshStaging: () => readonly string[] = () => [],
  ) {}

  async prepare(container: string): Promise<void> {
    try {
      for (const problem of this.refreshStaging()) {
        this.logger.warn(`CLI login not adopted (${problem}).`);
      }
      const fromHost = (provider: LoginProvider): string => (this.store.source(provider) === "orca" ? "0" : "1");
      await this.must(container, ["sh", "-c", HOST_LOGIN_SYNC_SCRIPT, "orca-login", fromHost("claude"), fromHost("codex")]);
      const claude = this.store.secret("claude");
      if (claude !== undefined) {
        await this.write(container, CLAUDE_TOKEN_FILE, claude.trim());
      }
      await this.syncCodex(container);
    } catch (error) {
      this.logger.warn(`Logins could not be adopted into the runner: ${errorText(error)}`);
    }
  }

  async collect(container: string): Promise<void> {
    try {
      await this.syncCodex(container);
    } catch (error) {
      this.logger.warn(`Codex login from the runner not adopted: ${errorText(error)}`);
    }
  }

  reject(provider: LoginProvider, detail: string): void {
    this.store.reject(provider, detail);
  }

  /** Codex rotates its refresh token: the newer state (host or container) wins and is copied to the other side. */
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
      throw new Error(`${argv.slice(0, 3).join(" ")} ended with code ${String(result.exitCode)}${result.stderr.trim() === "" ? "" : `: ${result.stderr.trim().slice(0, 300)}`}`);
    }
    return result;
  }
}

/** Messages with which the CLIs acknowledge an expired or invalid login (against the pinned versions). */
const LOGIN_FAILURE_PATTERNS: Readonly<Record<"claude" | "codex", RegExp>> = {
  claude:
    /failed to authenticate|oauth (session|token) (has )?(expired|been revoked)|oauth session expired|authentication_error|invalid api key|invalid bearer token|please run \/login|not logged in|\b401\b[^\n]*(unauthori[sz]ed|auth)/i,
  codex:
    /\b401 unauthorized\b|refresh_token_reused|refresh token (was|has) (already )?been used|access token could not be refreshed|please (log|sign) ?in again|not logged in|token_expired|authentication token (is|has) expired|provided authentication token is expired/i,
};

/**
 * Whether a failed run failed because of the sign-in; then returns the line with the reason. Only for Claude and
 * Codex (the capabilities with their own CLI).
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
