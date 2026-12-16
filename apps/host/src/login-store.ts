import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { type AgentLoginStatus, LOGIN_EXPIRING_DAYS, type LoginProvider, LoginProvider as LoginProviderSchema, type LoginSource } from "@orca/protocol";
import { z } from "zod";

// hello-orca's own sign-ins on this host ("hello-orca login"): independent of the CLIs' login in the terminal so that
// host and runner do not invalidate each other's session. Lives in the configuration folder of `orca-host`
// (`agent-logins/`, folder 0700, files 0600) and never leaves the host. Whoever is not signed in within hello-orca works as
// before with the CLI's login on the machine; the runner picks that up fresh before every job.

/** Validity of a token from `claude setup-token` (one year according to the CLI). */
export const CLAUDE_TOKEN_LIFETIME_MS = 365 * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Credential files per provider in the `agent-logins/` folder. */
export const SECRET_FILES: Readonly<Record<LoginProvider, string>> = {
  claude: "claude-token",
  codex: "codex-auth.json",
  github: "gh-hosts.yml",
};

const Meta = z.object({
  savedAt: z.iso.datetime(),
  account: z.string().max(200).optional(),
  expiresAt: z.iso.datetime().optional(),
});
type Meta = z.infer<typeof Meta>;

const Rejection = z.object({
  at: z.iso.datetime(),
  source: z.enum(["orca", "host"]),
  detail: z.string().max(500),
});
type Rejection = z.infer<typeof Rejection>;

const StateFile = z.object({
  version: z.literal(1),
  meta: z.partialRecord(LoginProviderSchema, Meta).default({}),
  rejections: z.partialRecord(LoginProviderSchema, Rejection).default({}),
});
type StateFile = z.infer<typeof StateFile>;

/** What is known about the CLI's login on the machine (only existence and modification time, never the content). */
export interface HostLoginFile {
  readonly exists: boolean;
  /** Last change (ms since 1970); 0 if unknown. */
  readonly modifiedMs: number;
}

/** Where the CLIs' logins are on the machine (the same paths that are also mounted into the runner). */
export function hostLoginPaths(home: string = homedir(), ghConfigDir: string | undefined = process.env["GH_CONFIG_DIR"]): Readonly<Record<LoginProvider, string>> {
  return {
    claude: join(home, ".claude", ".credentials.json"),
    codex: join(home, ".codex", "auth.json"),
    github: join(ghConfigDir !== undefined && ghConfigDir !== "" ? ghConfigDir : join(home, ".config", "gh"), "hosts.yml"),
  };
}

function fileInfo(path: string): HostLoginFile {
  try {
    const stat = statSync(path);
    return { exists: stat.isFile(), modifiedMs: stat.mtimeMs };
  } catch {
    return { exists: false, modifiedMs: 0 };
  }
}

/** Inputs for `computeStatuses`; pure so that the rules are testable without a file system. */
export interface StatusInput {
  readonly now: Date;
  readonly orca: Readonly<Partial<Record<LoginProvider, Meta>>>;
  readonly host: Readonly<Record<LoginProvider, HostLoginFile>>;
  readonly rejections: Readonly<Partial<Record<LoginProvider, Rejection>>>;
}

const PROVIDERS: readonly LoginProvider[] = ["claude", "codex", "github"];

/** Which source the runner takes for the provider: the hello-orca login takes precedence over the login on the machine. */
export function sourceOf(input: Pick<StatusInput, "orca" | "host">, provider: LoginProvider): LoginSource {
  if (input.orca[provider] !== undefined) {
    return "orca";
  }
  return input.host[provider].exists ? "host" : "none";
}

/** Status per provider (FR-HOST-08): signed in, expires soon, expired or rejected, or missing. */
export function computeStatuses(input: StatusInput): AgentLoginStatus[] {
  return PROVIDERS.map((provider): AgentLoginStatus => {
    const source = sourceOf(input, provider);
    const meta = input.orca[provider];
    const rejection = input.rejections[provider];
    const base: AgentLoginStatus = {
      provider,
      source,
      state: "ok",
      ...(source === "orca" && meta?.account !== undefined ? { account: meta.account } : {}),
      ...(source === "orca" && meta?.expiresAt !== undefined ? { expiresAt: meta.expiresAt } : {}),
    };
    if (source === "none") {
      return { ...base, state: "missing" };
    }
    if (rejection?.source === source) {
      return { ...base, state: "expired", rejectedAt: rejection.at, detail: rejection.detail };
    }
    if (source === "orca" && meta?.expiresAt !== undefined) {
      const remaining = Date.parse(meta.expiresAt) - input.now.getTime();
      if (remaining <= 0) {
        return { ...base, state: "expired", detail: "The login has expired." };
      }
      if (remaining <= LOGIN_EXPIRING_DAYS * DAY_MS) {
        return { ...base, state: "expiring" };
      }
    }
    return source === "host" ? { ...base, detail: "CLI login on this machine; picked up fresh before every job." } : base;
  });
}

/**
 * Rejections that no longer apply: the source has changed (e.g. newly signed in within hello-orca) or the login on the
 * machine was renewed after the rejection (file newer).
 */
export function staleRejections(input: Pick<StatusInput, "orca" | "host" | "rejections">): LoginProvider[] {
  return PROVIDERS.filter((provider) => {
    const rejection = input.rejections[provider];
    if (rejection === undefined) {
      return false;
    }
    const source = sourceOf(input, provider);
    if (source !== rejection.source) {
      return true;
    }
    return source === "host" && input.host[provider].modifiedMs > Date.parse(rejection.at);
  });
}

/** Account from the `auth.json` of the Codex CLI (email in the `id_token`); `undefined` if it is not readable. */
export function codexAccount(authJson: string): string | undefined {
  const parsed = z
    .object({ tokens: z.object({ id_token: z.string() }).nullable().optional() })
    .safeParse(safeJson(authJson));
  const token = parsed.success ? parsed.data.tokens?.id_token : undefined;
  const payload = token?.split(".")[1];
  if (payload === undefined) {
    return undefined;
  }
  const claims = z.object({ email: z.string().max(200) }).safeParse(safeJson(Buffer.from(payload, "base64url").toString("utf8")));
  return claims.success ? claims.data.email : undefined;
}

/** Time of the last renewal in a Codex `auth.json` (ms); 0 if unknown. */
export function codexLastRefresh(authJson: string): number {
  const parsed = z.object({ last_refresh: z.string() }).safeParse(safeJson(authJson));
  const time = parsed.success ? Date.parse(parsed.data.last_refresh) : Number.NaN;
  return Number.isNaN(time) ? 0 : time;
}

/** GitHub user from the `hosts.yml` of the GitHub CLI (`user:` under `github.com`). */
export function githubAccount(hostsYml: string): string | undefined {
  const match = /^\s+user:\s*([A-Za-z0-9-]{1,39})\s*$/m.exec(hostsYml);
  return match?.[1];
}

function withoutKeys<T>(record: Readonly<Partial<Record<LoginProvider, T>>>, keys: readonly LoginProvider[]): Partial<Record<LoginProvider, T>> {
  return Object.fromEntries(Object.entries(record).filter(([key]) => !keys.some((removed) => removed === key)));
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Reads and writes this host's hello-orca logins. Reports every change of the status via `onChange`. */
export class LoginStore {
  private readonly listeners = new Set<() => void>();

  constructor(
    readonly dir: string,
    private readonly hostPaths: Readonly<Record<LoginProvider, string>> = hostLoginPaths(),
    private readonly now: () => Date = () => new Date(),
  ) {}

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Current status; forgets rejections that no longer apply. */
  statuses(): AgentLoginStatus[] {
    const state = this.load();
    const input = this.input(state);
    const stale = staleRejections(input);
    if (stale.length > 0) {
      this.save({ ...state, rejections: withoutKeys(state.rejections, stale) });
    }
    return computeStatuses(this.input(this.load()));
  }

  /** Source from which a job takes the login. */
  source(provider: LoginProvider): LoginSource {
    return sourceOf(this.input(this.load()), provider);
  }

  /** Credentials of the hello-orca login (only for handing over into the runner); `undefined` without a hello-orca login. */
  secret(provider: LoginProvider): string | undefined {
    const path = join(this.dir, SECRET_FILES[provider]);
    if (this.load().meta[provider] === undefined || !existsSync(path)) {
      return undefined;
    }
    return readFileSync(path, "utf8");
  }

  /** Saves a new hello-orca login; an earlier rejection of this provider is thereby settled. */
  saveLogin(provider: LoginProvider, secret: string, meta: { readonly account?: string; readonly expiresAt?: string }): void {
    this.writeSecret(provider, secret);
    const state = this.load();
    state.meta[provider] = {
      savedAt: this.now().toISOString(),
      ...(meta.account === undefined ? {} : { account: meta.account }),
      ...(meta.expiresAt === undefined ? {} : { expiresAt: meta.expiresAt }),
    };
    this.save({ ...state, rejections: withoutKeys(state.rejections, [provider]) });
    this.changed();
  }

  /**
   * Adopts credentials that the CLI renewed itself in the runner (Codex rotates its refresh token), without changing the
   * time of the sign-in.
   */
  updateSecret(provider: LoginProvider, secret: string): void {
    if (this.load().meta[provider] !== undefined) {
      this.writeSecret(provider, secret);
    }
  }

  /** The CLI was rejected: jobs of this capability wait until signed in again. */
  reject(provider: LoginProvider, detail: string): void {
    const state = this.load();
    const source = sourceOf(this.input(state), provider);
    if (source === "none") {
      return;
    }
    state.rejections[provider] = { at: this.now().toISOString(), source, detail: detail.slice(0, 500) };
    this.save(state);
    this.changed();
  }

  /** Forget all rejections (e.g. after a sign-in in the terminal): the next job tries again. */
  clearRejections(): void {
    const state = this.load();
    if (Object.keys(state.rejections).length > 0) {
      state.rejections = {};
      this.save(state);
    }
    this.changed();
  }

  private input(state: StateFile): StatusInput {
    return {
      now: this.now(),
      orca: state.meta,
      host: { claude: fileInfo(this.hostPaths.claude), codex: fileInfo(this.hostPaths.codex), github: fileInfo(this.hostPaths.github) },
      rejections: state.rejections,
    };
  }

  private get statePath(): string {
    return join(this.dir, "state.json");
  }

  private load(): StateFile {
    if (!existsSync(this.statePath)) {
      return { version: 1, meta: {}, rejections: {} };
    }
    const parsed = StateFile.safeParse(safeJson(readFileSync(this.statePath, "utf8")));
    return parsed.success ? parsed.data : { version: 1, meta: {}, rejections: {} };
  }

  private save(state: StateFile): void {
    this.writePrivate(this.statePath, `${JSON.stringify(state, null, 2)}\n`);
  }

  private writeSecret(provider: LoginProvider, secret: string): void {
    this.writePrivate(join(this.dir, SECRET_FILES[provider]), secret);
  }

  /** Writes atomically with mode 0600 into the folder (0700). */
  private writePrivate(path: string, content: string): void {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const temporary = `${path}.${String(process.pid)}.tmp`;
    try {
      writeFileSync(temporary, content, { mode: 0o600 });
      chmodSync(temporary, 0o600);
      renameSync(temporary, path);
    } catch (error) {
      if (existsSync(temporary)) {
        unlinkSync(temporary);
      }
      throw error;
    }
  }

  private changed(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }
}
