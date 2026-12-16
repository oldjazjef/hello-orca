// Reading and writing the `.env` of the server bundle. The format matches orca-server.ps1 /
// orca-server.sh (lines `KEY=VALUE`, UTF-8 without BOM, LF) so both tools can manage the same folder.
import { t } from "../i18n/index.js";
import {
  DEFAULT_HOST,
  DEFAULT_HTTP_PORT,
  DEFAULT_HTTPS_PORT,
  TlsMode,
  normalizeVersion,
  type LocalServerConfig,
} from "./config.js";

function splitLines(content: string): string[] {
  const lines = content.split(/\r?\n/);
  if (lines[lines.length - 1] === "") {
    lines.pop();
  }
  return lines;
}

/** Value of the last line `KEY=…`, or `null`. Commented-out lines do not count. */
export function getEnvValue(content: string, key: string): string | null {
  const prefix = `${key}=`;
  let found: string | null = null;
  for (const line of splitLines(content)) {
    if (line.startsWith(prefix)) {
      found = line.slice(prefix.length);
    }
  }
  return found;
}

/**
 * Sets `KEY=VALUE`: replaces the first line `KEY=…` or `# KEY=…`, removes further lines of this
 * key, otherwise appends (like `Set-EnvValue` in orca-server.ps1).
 */
export function setEnvValue(content: string, key: string, value: string): string {
  if (/[\r\n]/.test(value)) {
    throw new Error(t("env.newlineInValue", { key }));
  }
  const out: string[] = [];
  let done = false;
  for (const line of splitLines(content)) {
    if (line.startsWith(`${key}=`) || line.startsWith(`# ${key}=`)) {
      if (!done) {
        out.push(`${key}=${value}`);
        done = true;
      }
    } else {
      out.push(line);
    }
  }
  if (!done) {
    out.push(`${key}=${value}`);
  }
  return `${out.join("\n")}\n`;
}

/** Writes the settings (without password) into the content of an `.env`. */
export function applyConfig(content: string, config: LocalServerConfig): string {
  let result = content;
  result = setEnvValue(result, "ORCA_VERSION", config.version);
  result = setEnvValue(result, "ORCA_PUBLIC_URL", config.host);
  result = setEnvValue(result, "ORCA_TLS_MODE", config.tlsMode);
  result = setEnvValue(result, "ORCA_HTTP_PORT", String(config.httpPort));
  result = setEnvValue(result, "ORCA_HTTPS_PORT", String(config.httpsPort));
  return result;
}

/** Minimum length of the setup code (like `ORCA_SETUP_TOKEN` in the server). */
const SETUP_TOKEN_MIN_LENGTH = 16;

/**
 * Creates a new `.env` from the `.env.example` template, with a password and a matching `DATABASE_URL`. With `setupToken`
 * the setup code is stored in `ORCA_SETUP_TOKEN` (it protects the first-time setup in the browser).
 */
export function buildEnv(template: string, config: LocalServerConfig, password: string, setupToken?: string): string {
  if (!/^[A-Za-z0-9]+$/.test(password)) {
    throw new Error(t("env.passwordChars"));
  }
  if (setupToken !== undefined && (!/^[A-Za-z0-9]+$/.test(setupToken) || setupToken.length < SETUP_TOKEN_MIN_LENGTH)) {
    throw new Error(t("env.setupCodeFormat", { min: SETUP_TOKEN_MIN_LENGTH }));
  }
  let result = applyConfig(template, config);
  result = setEnvValue(result, "POSTGRES_PASSWORD", password);
  if (setupToken !== undefined) {
    result = setEnvValue(result, "ORCA_SETUP_TOKEN", setupToken);
  }
  const user = getEnvValue(result, "POSTGRES_USER") ?? "orca";
  const db = getEnvValue(result, "POSTGRES_DB") ?? "orca";
  return setEnvValue(result, "DATABASE_URL", `postgres://${user}:${password}@postgres:5432/${db}`);
}

function parsePort(value: string | null, fallback: number): number {
  if (value === null || !/^\d+$/.test(value)) {
    return fallback;
  }
  const port = Number(value);
  return port >= 1 && port <= 65535 ? port : fallback;
}

/** Reads the settings from an `.env`. Missing values get the same defaults as in docker-compose.yml. */
export function readConfig(content: string, fallbackVersion: string): LocalServerConfig {
  const tls = TlsMode.safeParse(getEnvValue(content, "ORCA_TLS_MODE"));
  const host = getEnvValue(content, "ORCA_PUBLIC_URL");
  const version = getEnvValue(content, "ORCA_VERSION");
  return {
    host: host !== null && host !== "" ? host : DEFAULT_HOST,
    // docker-compose.yml: ${ORCA_TLS_MODE:-auto}
    tlsMode: tls.success ? tls.data : "auto",
    version: version !== null && version !== "" ? normalizeVersion(version) : fallbackVersion,
    httpPort: parsePort(getEnvValue(content, "ORCA_HTTP_PORT"), DEFAULT_HTTP_PORT),
    httpsPort: parsePort(getEnvValue(content, "ORCA_HTTPS_PORT"), DEFAULT_HTTPS_PORT),
  };
}
