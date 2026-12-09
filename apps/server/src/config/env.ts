import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_FILE_MAX_BYTES, DEFAULT_HEARTBEAT_INTERVAL_MS, DEFAULT_HOST_OFFLINE_TIMEOUT_MS, DEFAULT_JOB_LIMITS, DEFAULT_PROJECT_FILES_MAX_BYTES } from "@orca/protocol";
import { z } from "zod";

/** Paketwurzel des Servers (`apps/server`, im Docker-Image `/app`), unabhängig von `src/` oder `dist/`. */
const serverRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/** Lokaler Standard: Ausgabe des Angular-Builds von `apps/web`. */
const defaultWebDistDir = resolve(serverRoot, "../web/dist/web/browser");

/** Lokaler Standard für Dateien des Servers (im Docker-Image `/data`, das Volume orca-data). */
const defaultDataDir = resolve(serverRoot, "data");

/** Intervall in Millisekunden; die Untergrenze erlaubt schnelle Tests, die Vorgaben stehen in `@orca/protocol`. */
const intervalMs = (fallback: number) => z.coerce.number().int().min(50).default(fallback);

/** `ORCA_PUBLIC_URL` mit Schema: ein angegebenes Schema bleibt, sonst `http://` bei `ORCA_TLS_MODE=off` und `https://` sonst. */
export function defaultBaseUrl(publicUrl: string, tlsMode: "auto" | "internal" | "off"): string {
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(publicUrl) ? publicUrl : `${tlsMode === "off" ? "http" : "https"}://${publicUrl}`;
  return withScheme.replace(/\/+$/, "");
}

const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
    ORCA_PUBLIC_URL: z.string().min(1).default("localhost"),
    ORCA_TLS_MODE: z.enum(["auto", "internal", "off"]).default("auto"),
    ORCA_ADMIN_EMAIL: z.email().optional(),
    /** Optionaler Setup-Code: schützt die Ersteinrichtung, solange die Instanz öffentlich erreichbar ist. */
    ORCA_SETUP_TOKEN: z.string().trim().min(16, { error: "Der Setup-Code muss mindestens 16 Zeichen lang sein." }).optional(),
    /** Version dieser Instanz (z. B. vom Release-Build gesetzt); wird im Server-Status angezeigt. */
    ORCA_VERSION: z.string().min(1).default("dev"),
    WEB_DIST_DIR: z.string().min(1).default(defaultWebDistDir),
    ORCA_LOGIN_RATE_LIMIT: z.coerce.number().int().min(1).default(10),
    ORCA_HOST_HEARTBEAT_INTERVAL_MS: intervalMs(DEFAULT_HEARTBEAT_INTERVAL_MS),
    ORCA_HOST_OFFLINE_TIMEOUT_MS: intervalMs(DEFAULT_HOST_OFFLINE_TIMEOUT_MS),
    ORCA_HOST_SWEEP_INTERVAL_MS: intervalMs(5_000),
    /** So lange gilt die letzte Prüfung von Session und Mitgliedschaft eines offenen Browser-Streams, bevor sie vor der nächsten Zustellung wiederholt wird. */
    ORCA_STREAM_REVALIDATE_MS: intervalMs(30_000),
    ORCA_RUNNER_MAX_CONCURRENT_JOBS: z.coerce.number().int().min(1).max(32).default(8),
    /** Zeitlimit je Job in Millisekunden (FR-JOB-09); die Untergrenze entspricht dem Protokoll (`JobLimits`). */
    ORCA_JOB_TIMEOUT_MS: z.coerce.number().int().min(60_000).max(24 * 60 * 60 * 1000).default(DEFAULT_JOB_LIMITS.timeoutMs),
    /** Rundenlimit je Job (FR-JOB-09). */
    ORCA_JOB_MAX_TURNS: z.coerce.number().int().min(1).max(1000).default(DEFAULT_JOB_LIMITS.maxTurns),
    /** Nachfrist nach dem Zeitlimit, bevor der Server einen Job ohne Ergebnis als fehlgeschlagen markiert. */
    ORCA_JOB_WATCHDOG_GRACE_MS: z.coerce.number().int().min(0).default(60_000),
    ORCA_JOB_WATCHDOG_INTERVAL_MS: intervalMs(5_000),
    /** Wartezeit, wenn eine CLI ihr Nutzungslimit meldet, ohne zu sagen, wann es zurückgesetzt wird. */
    ORCA_USAGE_LIMIT_FALLBACK_MS: z.coerce.number().int().min(1_000).default(30 * 60_000),
    /** Intervall, in dem hello-orca Change Sets mit Auto-Merge, die auf Checks warten, beim Runner neu abfragen lässt. */
    ORCA_AUTO_MERGE_INTERVAL_MS: intervalMs(30_000),
    /** Ordner für Dateien des Servers (Ablage der Projekte unter `files/`). */
    ORCA_DATA_DIR: z.string().min(1).default(defaultDataDir),
    /** Schlüssel für Geheimnisse in der Datenbank (32 Byte, base64). Ohne Angabe legt der Server `secret.key` im Datenordner an. */
    ORCA_SECRET_KEY: z.string().optional(),
    /** Grösste Datei in der Ablage eines Projekts, in Byte. */
    ORCA_FILE_MAX_BYTES: z.coerce.number().int().min(1).max(2 ** 40).default(DEFAULT_FILE_MAX_BYTES),
    /** Obergrenze aller Dateien der Ablage eines Projekts, in Byte. */
    ORCA_PROJECT_FILES_MAX_BYTES: z.coerce.number().int().min(1).max(2 ** 50).default(DEFAULT_PROJECT_FILES_MAX_BYTES),
  })
  .transform((env) => ({
    nodeEnv: env.NODE_ENV,
    port: env.PORT,
    databaseUrl: env.DATABASE_URL,
    publicUrl: env.ORCA_PUBLIC_URL,
    tlsMode: env.ORCA_TLS_MODE,
    /** Adresse für Links (Einladung, Host-Beitritt), solange im Setup keine eigene hinterlegt ist. */
    defaultBaseUrl: defaultBaseUrl(env.ORCA_PUBLIC_URL, env.ORCA_TLS_MODE),
    adminEmail: env.ORCA_ADMIN_EMAIL,
    setupToken: env.ORCA_SETUP_TOKEN,
    version: env.ORCA_VERSION,
    webDistDir: resolve(env.WEB_DIST_DIR),
    loginRateLimit: env.ORCA_LOGIN_RATE_LIMIT,
    hostHeartbeatIntervalMs: env.ORCA_HOST_HEARTBEAT_INTERVAL_MS,
    hostOfflineTimeoutMs: env.ORCA_HOST_OFFLINE_TIMEOUT_MS,
    hostSweepIntervalMs: env.ORCA_HOST_SWEEP_INTERVAL_MS,
    streamRevalidateMs: env.ORCA_STREAM_REVALIDATE_MS,
    /** Gleichzeitige Jobs pro Runner (FR-JOB-03, freie Kapazität). */
    runnerMaxConcurrentJobs: env.ORCA_RUNNER_MAX_CONCURRENT_JOBS,
    /** Limits, die jeder neue Job übernimmt (FR-JOB-09). */
    jobLimits: { timeoutMs: env.ORCA_JOB_TIMEOUT_MS, maxTurns: env.ORCA_JOB_MAX_TURNS },
    jobWatchdogGraceMs: env.ORCA_JOB_WATCHDOG_GRACE_MS,
    jobWatchdogIntervalMs: env.ORCA_JOB_WATCHDOG_INTERVAL_MS,
    usageLimitFallbackMs: env.ORCA_USAGE_LIMIT_FALLBACK_MS,
    autoMergeIntervalMs: env.ORCA_AUTO_MERGE_INTERVAL_MS,
    dataDir: resolve(env.ORCA_DATA_DIR),
    secretKey: env.ORCA_SECRET_KEY,
    /** Grenzen der Ablage (FR-Ablage). */
    files: { fileMaxBytes: env.ORCA_FILE_MAX_BYTES, projectMaxBytes: env.ORCA_PROJECT_FILES_MAX_BYTES },
  }));

/** Validierte, unveränderliche Konfiguration der Instanz. */
export type AppConfig = Readonly<z.infer<typeof envSchema>>;

export class ConfigError extends Error {
  constructor(public readonly issues: readonly string[]) {
    super(`Ungültige Konfiguration:\n${issues.map((i) => `  - ${i}`).join("\n")}`);
    this.name = "ConfigError";
  }
}

/** Leere Variablen (z. B. `ORCA_ADMIN_EMAIL=` in der .env) gelten als nicht gesetzt. */
function withoutEmptyValues(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined && value.trim() !== "") {
      result[key] = value;
    }
  }
  return result;
}

/** Parst die Umgebungsvariablen einmalig und wirft einen lesbaren `ConfigError`. */
export function parseConfig(env: Readonly<Record<string, string | undefined>>): AppConfig {
  const parsed = envSchema.safeParse(withoutEmptyValues(env));
  if (parsed.success) {
    return Object.freeze(parsed.data);
  }
  throw new ConfigError(
    parsed.error.issues.map((issue) => {
      const name = issue.path.length > 0 ? issue.path.join(".") : "(env)";
      return `${name}: ${issue.message}`;
    }),
  );
}

let cached: AppConfig | undefined;

/** Liest `process.env` genau einmal pro Prozess; `main.ts` ruft das vor dem Nest-Start auf (Fail-fast). */
export function loadConfig(): AppConfig {
  cached ??= parseConfig(process.env);
  return cached;
}
