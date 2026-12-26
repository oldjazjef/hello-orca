import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_FILE_MAX_BYTES, DEFAULT_UPDATE_REPOSITORY, DEFAULT_HEARTBEAT_INTERVAL_MS, DEFAULT_HOST_OFFLINE_TIMEOUT_MS, DEFAULT_HOST_RELEASE_TIMEOUT_MS, DEFAULT_JOB_LIMITS, DEFAULT_PROJECT_FILES_MAX_BYTES } from "@orca/protocol";
import { z } from "zod";

/** Package root of the server (`apps/server`, `/app` in the Docker image), independent of `src/` or `dist/`. */
const serverRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/** Local default: output of the Angular build of `apps/web`. */
const defaultWebDistDir = resolve(serverRoot, "../web/dist/web/browser");

/** Local default for the server's files (`/data` in the Docker image, the volume orca-data). */
const defaultDataDir = resolve(serverRoot, "data");

/** Interval in milliseconds; the lower bound allows fast tests, the defaults are in `@orca/protocol`. */
const intervalMs = (fallback: number) => z.coerce.number().int().min(50).default(fallback);

/** `ORCA_PUBLIC_URL` with scheme: a given scheme stays, otherwise `http://` with `ORCA_TLS_MODE=off` and `https://` otherwise. */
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
    /** Optional setup code: protects the initial setup as long as the instance is publicly reachable. */
    ORCA_SETUP_TOKEN: z.string().trim().min(16, { error: "The setup code must be at least 16 characters long." }).optional(),
    /** Version of this instance (e.g. set by the release build); shown in the server status. */
    ORCA_VERSION: z.string().min(1).default("dev"),
    /** Version baked into the Docker image; wins over `ORCA_VERSION` (which `.env` may set to an image tag such as `latest`). */
    ORCA_BUILD_VERSION: z.string().min(1).optional(),
    /** Update notice for instance admins: reads the latest release from GitHub (`off` switches it off; off in tests). */
    ORCA_UPDATE_CHECK: z.enum(["on", "off", "true", "false", "1", "0"]).optional(),
    /** Repository (`owner/name`) whose GitHub releases the update check reads. */
    ORCA_UPDATE_REPOSITORY: z
      .string()
      .regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, { error: "Expected owner/name." })
      .default(DEFAULT_UPDATE_REPOSITORY),
    /** Interval of the update check (default 6 hours). */
    ORCA_UPDATE_CHECK_INTERVAL_MS: intervalMs(6 * 60 * 60 * 1000),
    WEB_DIST_DIR: z.string().min(1).default(defaultWebDistDir),
    ORCA_LOGIN_RATE_LIMIT: z.coerce.number().int().min(1).default(10),
    /** Requests per minute and client address on the external MCP endpoint. */
    ORCA_MCP_RATE_LIMIT: z.coerce.number().int().min(1).default(300),
    ORCA_HOST_HEARTBEAT_INTERVAL_MS: intervalMs(DEFAULT_HEARTBEAT_INTERVAL_MS),
    ORCA_HOST_OFFLINE_TIMEOUT_MS: intervalMs(DEFAULT_HOST_OFFLINE_TIMEOUT_MS),
    /** How long a host may stay silent before its runners and running jobs are given up. */
    ORCA_HOST_RELEASE_TIMEOUT_MS: intervalMs(DEFAULT_HOST_RELEASE_TIMEOUT_MS),
    ORCA_HOST_SWEEP_INTERVAL_MS: intervalMs(5_000),
    /** How long the last check of session and membership of an open browser stream stays valid before it is repeated ahead of the next delivery. */
    ORCA_STREAM_REVALIDATE_MS: intervalMs(30_000),
    ORCA_RUNNER_MAX_CONCURRENT_JOBS: z.coerce.number().int().min(1).max(32).default(8),
    /** Time limit per job in milliseconds (FR-JOB-09); the lower bound matches the protocol (`JobLimits`). */
    ORCA_JOB_TIMEOUT_MS: z.coerce.number().int().min(60_000).max(24 * 60 * 60 * 1000).default(DEFAULT_JOB_LIMITS.timeoutMs),
    /** Round limit per job (FR-JOB-09). */
    ORCA_JOB_MAX_TURNS: z.coerce.number().int().min(1).max(1000).default(DEFAULT_JOB_LIMITS.maxTurns),
    /** Grace period after the time limit before the server marks a job without a result as failed. */
    ORCA_JOB_WATCHDOG_GRACE_MS: z.coerce.number().int().min(0).default(60_000),
    ORCA_JOB_WATCHDOG_INTERVAL_MS: intervalMs(5_000),
    /** Wait time when a CLI reports its usage limit without saying when it will be reset. */
    ORCA_USAGE_LIMIT_FALLBACK_MS: z.coerce.number().int().min(1_000).default(30 * 60_000),
    /** Interval at which hello-orca has change sets with auto-merge that are waiting for checks re-queried at the runner. */
    ORCA_AUTO_MERGE_INTERVAL_MS: intervalMs(30_000),
    /** Folder for the server's files (Files of the projects under `files/`). */
    ORCA_DATA_DIR: z.string().min(1).default(defaultDataDir),
    /** Key for secrets in the database (32 bytes, base64). Without a value the server creates `secret.key` in the data folder. */
    ORCA_SECRET_KEY: z.string().optional(),
    /** Largest file in a project's Files, in bytes. */
    ORCA_FILE_MAX_BYTES: z.coerce.number().int().min(1).max(2 ** 40).default(DEFAULT_FILE_MAX_BYTES),
    /** Upper limit of all files in a project's Files, in bytes. */
    ORCA_PROJECT_FILES_MAX_BYTES: z.coerce.number().int().min(1).max(2 ** 50).default(DEFAULT_PROJECT_FILES_MAX_BYTES),
  })
  .transform((env) => ({
    nodeEnv: env.NODE_ENV,
    port: env.PORT,
    databaseUrl: env.DATABASE_URL,
    publicUrl: env.ORCA_PUBLIC_URL,
    tlsMode: env.ORCA_TLS_MODE,
    /** Address for links (invitation, host join) as long as none of its own is stored in the setup. */
    defaultBaseUrl: defaultBaseUrl(env.ORCA_PUBLIC_URL, env.ORCA_TLS_MODE),
    adminEmail: env.ORCA_ADMIN_EMAIL,
    setupToken: env.ORCA_SETUP_TOKEN,
    version: env.ORCA_BUILD_VERSION !== undefined && env.ORCA_BUILD_VERSION !== "dev" ? env.ORCA_BUILD_VERSION : env.ORCA_VERSION,
    updateCheck: {
      enabled: env.ORCA_UPDATE_CHECK === undefined ? env.NODE_ENV !== "test" : ["on", "true", "1"].includes(env.ORCA_UPDATE_CHECK),
      repository: env.ORCA_UPDATE_REPOSITORY,
      intervalMs: env.ORCA_UPDATE_CHECK_INTERVAL_MS,
    },
    webDistDir: resolve(env.WEB_DIST_DIR),
    loginRateLimit: env.ORCA_LOGIN_RATE_LIMIT,
    mcpRateLimit: env.ORCA_MCP_RATE_LIMIT,
    hostHeartbeatIntervalMs: env.ORCA_HOST_HEARTBEAT_INTERVAL_MS,
    hostOfflineTimeoutMs: env.ORCA_HOST_OFFLINE_TIMEOUT_MS,
    // Never shorter than the offline timeout: runners are not given up while their host still counts as online.
    hostReleaseTimeoutMs: Math.max(env.ORCA_HOST_RELEASE_TIMEOUT_MS, env.ORCA_HOST_OFFLINE_TIMEOUT_MS),
    hostSweepIntervalMs: env.ORCA_HOST_SWEEP_INTERVAL_MS,
    streamRevalidateMs: env.ORCA_STREAM_REVALIDATE_MS,
    /** Concurrent jobs per runner (FR-JOB-03, free capacity). */
    runnerMaxConcurrentJobs: env.ORCA_RUNNER_MAX_CONCURRENT_JOBS,
    /** Limits that every new job takes over (FR-JOB-09). */
    jobLimits: { timeoutMs: env.ORCA_JOB_TIMEOUT_MS, maxTurns: env.ORCA_JOB_MAX_TURNS },
    jobWatchdogGraceMs: env.ORCA_JOB_WATCHDOG_GRACE_MS,
    jobWatchdogIntervalMs: env.ORCA_JOB_WATCHDOG_INTERVAL_MS,
    usageLimitFallbackMs: env.ORCA_USAGE_LIMIT_FALLBACK_MS,
    autoMergeIntervalMs: env.ORCA_AUTO_MERGE_INTERVAL_MS,
    dataDir: resolve(env.ORCA_DATA_DIR),
    secretKey: env.ORCA_SECRET_KEY,
    /** Limits of Files (FR-Ablage). */
    files: { fileMaxBytes: env.ORCA_FILE_MAX_BYTES, projectMaxBytes: env.ORCA_PROJECT_FILES_MAX_BYTES },
  }));

/** Validated, immutable configuration of the instance. */
export type AppConfig = Readonly<z.infer<typeof envSchema>>;

export class ConfigError extends Error {
  constructor(public readonly issues: readonly string[]) {
    super(`Invalid configuration:\n${issues.map((i) => `  - ${i}`).join("\n")}`);
    this.name = "ConfigError";
  }
}

/** Empty variables (e.g. `ORCA_ADMIN_EMAIL=` in the .env) count as not set. */
function withoutEmptyValues(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined && value.trim() !== "") {
      result[key] = value;
    }
  }
  return result;
}

/** Parses the environment variables once and throws a readable `ConfigError`. */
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

/** Reads `process.env` exactly once per process; `main.ts` calls this before the Nest start (fail-fast). */
export function loadConfig(): AppConfig {
  cached ??= parseConfig(process.env);
  return cached;
}
