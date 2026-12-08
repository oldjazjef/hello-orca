import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { type AgentLoginStatus, LOGIN_EXPIRING_DAYS, type LoginProvider, LoginProvider as LoginProviderSchema, type LoginSource } from "@orca/protocol";
import { z } from "zod";

// Eigene Anmeldungen von hello-orca auf diesem Host («hello-orca-Login»): unabhängig vom Login der CLIs im Terminal, damit sich
// Host und Runner nicht gegenseitig die Sitzung entwerten. Liegt im Konfigurationsordner von `orca-host`
// (`agent-logins/`, Ordner 0700, Dateien 0600) und verlässt den Host nie. Wer nicht in hello-orca angemeldet ist, arbeitet wie
// bisher mit dem Login der CLI auf dem Rechner; den übernimmt der Runner vor jedem Job frisch.

/** Gültigkeit eines Tokens aus `claude setup-token` (laut CLI ein Jahr). */
export const CLAUDE_TOKEN_LIFETIME_MS = 365 * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Dateien der Zugangsdaten je Anbieter im Ordner `agent-logins/`. */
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

/** Was über den Login der CLI auf dem Rechner bekannt ist (nur Existenz und Änderungszeit, nie der Inhalt). */
export interface HostLoginFile {
  readonly exists: boolean;
  /** Letzte Änderung (ms seit 1970); 0, wenn unbekannt. */
  readonly modifiedMs: number;
}

/** Wo die Logins der CLIs auf dem Rechner liegen (dieselben Pfade, die auch in den Runner gemountet werden). */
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

/** Eingaben für `computeStatuses`; rein, damit die Regeln ohne Dateisystem testbar sind. */
export interface StatusInput {
  readonly now: Date;
  readonly orca: Readonly<Partial<Record<LoginProvider, Meta>>>;
  readonly host: Readonly<Record<LoginProvider, HostLoginFile>>;
  readonly rejections: Readonly<Partial<Record<LoginProvider, Rejection>>>;
}

const PROVIDERS: readonly LoginProvider[] = ["claude", "codex", "github"];

/** Welche Quelle der Runner für den Anbieter nimmt: der hello-orca-Login hat Vorrang vor dem Login auf dem Rechner. */
export function sourceOf(input: Pick<StatusInput, "orca" | "host">, provider: LoginProvider): LoginSource {
  if (input.orca[provider] !== undefined) {
    return "orca";
  }
  return input.host[provider].exists ? "host" : "none";
}

/** Status je Anbieter (FR-HOST-08): angemeldet, läuft bald ab, abgelaufen bzw. abgewiesen oder fehlt. */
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
        return { ...base, state: "expired", detail: "Der Login ist abgelaufen." };
      }
      if (remaining <= LOGIN_EXPIRING_DAYS * DAY_MS) {
        return { ...base, state: "expiring" };
      }
    }
    return source === "host" ? { ...base, detail: "Login der CLI auf diesem Rechner; wird vor jedem Job frisch übernommen." } : base;
  });
}

/**
 * Abweisungen, die nicht mehr gelten: Die Quelle hat gewechselt (z. B. neu in hello-orca angemeldet) oder der Login auf dem
 * Rechner wurde nach der Abweisung erneuert (Datei jünger).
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

/** Konto aus der `auth.json` der Codex-CLI (E-Mail im `id_token`); `undefined`, wenn sie nicht lesbar ist. */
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

/** Zeitpunkt der letzten Erneuerung in einer Codex-`auth.json` (ms); 0, wenn unbekannt. */
export function codexLastRefresh(authJson: string): number {
  const parsed = z.object({ last_refresh: z.string() }).safeParse(safeJson(authJson));
  const time = parsed.success ? Date.parse(parsed.data.last_refresh) : Number.NaN;
  return Number.isNaN(time) ? 0 : time;
}

/** GitHub-Benutzer aus der `hosts.yml` der GitHub-CLI (`user:` unter `github.com`). */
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

/** Liest und schreibt die hello-orca-Logins dieses Hosts. Meldet jede Änderung des Status über `onChange`. */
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

  /** Aktueller Status; vergisst dabei Abweisungen, die nicht mehr gelten. */
  statuses(): AgentLoginStatus[] {
    const state = this.load();
    const input = this.input(state);
    const stale = staleRejections(input);
    if (stale.length > 0) {
      this.save({ ...state, rejections: withoutKeys(state.rejections, stale) });
    }
    return computeStatuses(this.input(this.load()));
  }

  /** Quelle, aus der ein Job den Login nimmt. */
  source(provider: LoginProvider): LoginSource {
    return sourceOf(this.input(this.load()), provider);
  }

  /** Zugangsdaten des hello-orca-Logins (nur für die Übergabe in den Runner); `undefined` ohne hello-orca-Login. */
  secret(provider: LoginProvider): string | undefined {
    const path = join(this.dir, SECRET_FILES[provider]);
    if (this.load().meta[provider] === undefined || !existsSync(path)) {
      return undefined;
    }
    return readFileSync(path, "utf8");
  }

  /** Speichert einen neuen hello-orca-Login; eine frühere Abweisung dieses Anbieters ist damit erledigt. */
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
   * Übernimmt Zugangsdaten, die die CLI im Runner selbst erneuert hat (Codex rotiert sein Refresh-Token), ohne den
   * Zeitpunkt der Anmeldung zu ändern.
   */
  updateSecret(provider: LoginProvider, secret: string): void {
    if (this.load().meta[provider] !== undefined) {
      this.writeSecret(provider, secret);
    }
  }

  /** Die CLI wurde abgewiesen: Jobs dieser Capability warten, bis neu angemeldet wird. */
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

  /** Alle Abweisungen vergessen (z. B. nach einer Anmeldung im Terminal): der nächste Job versucht es wieder. */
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

  /** Schreibt atomar mit Modus 0600 in den Ordner (0700). */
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
