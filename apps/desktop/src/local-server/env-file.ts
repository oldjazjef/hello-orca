// Lesen und Schreiben der `.env` des Server-Bundles. Das Format entspricht dem von orca-server.ps1 /
// orca-server.sh (Zeilen `KEY=VALUE`, UTF-8 ohne BOM, LF), damit beide Werkzeuge denselben Ordner verwalten können.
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

/** Wert der letzten Zeile `KEY=…`, oder `null`. Auskommentierte Zeilen zählen nicht. */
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
 * Setzt `KEY=VALUE`: ersetzt die erste Zeile `KEY=…` oder `# KEY=…`, entfernt weitere Zeilen dieses
 * Schlüssels, sonst wird angehängt (wie `Set-EnvValue` in orca-server.ps1).
 */
export function setEnvValue(content: string, key: string, value: string): string {
  if (/[\r\n]/.test(value)) {
    throw new Error(`Der Wert für ${key} darf keinen Zeilenumbruch enthalten.`);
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

/** Schreibt die Einstellungen (ohne Passwort) in den Inhalt einer `.env`. */
export function applyConfig(content: string, config: LocalServerConfig): string {
  let result = content;
  result = setEnvValue(result, "ORCA_VERSION", config.version);
  result = setEnvValue(result, "ORCA_PUBLIC_URL", config.host);
  result = setEnvValue(result, "ORCA_TLS_MODE", config.tlsMode);
  result = setEnvValue(result, "ORCA_HTTP_PORT", String(config.httpPort));
  result = setEnvValue(result, "ORCA_HTTPS_PORT", String(config.httpsPort));
  return result;
}

/** Mindestlänge des Setup-Codes (wie `ORCA_SETUP_TOKEN` im Server). */
const SETUP_TOKEN_MIN_LENGTH = 16;

/**
 * Erzeugt eine neue `.env` aus der Vorlage `.env.example`, mit Passwort und passender `DATABASE_URL`. Mit `setupToken`
 * steht der Setup-Code in `ORCA_SETUP_TOKEN` (er schützt die Ersteinrichtung im Browser).
 */
export function buildEnv(template: string, config: LocalServerConfig, password: string, setupToken?: string): string {
  if (!/^[A-Za-z0-9]+$/.test(password)) {
    throw new Error("Das Datenbank-Passwort darf nur Buchstaben und Ziffern enthalten (sonst müsste es in der URL kodiert werden).");
  }
  if (setupToken !== undefined && (!/^[A-Za-z0-9]+$/.test(setupToken) || setupToken.length < SETUP_TOKEN_MIN_LENGTH)) {
    throw new Error(`Der Setup-Code muss aus mindestens ${String(SETUP_TOKEN_MIN_LENGTH)} Buchstaben und Ziffern bestehen.`);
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

/** Liest die Einstellungen aus einer `.env`. Fehlende Werte erhalten dieselben Standardwerte wie in docker-compose.yml. */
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
