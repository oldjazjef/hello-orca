import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import { t } from "./i18n/index.js";

export const DEFAULT_SERVER_URL = "http://localhost";

export const DesktopConfig = z.object({
  serverUrl: z.string(),
});
export type DesktopConfig = z.infer<typeof DesktopConfig>;

export type NormalizeResult = { ok: true; url: string } | { ok: false; error: string };

/**
 * Turns an input into a server origin such as `http://localhost` or `https://orca.example.com`.
 * A missing scheme is completed with `http://`. Path, query and hash are discarded.
 */
export function normalizeServerUrl(input: string): NormalizeResult {
  const trimmed = input.trim();
  if (trimmed === "") {
    return { ok: false, error: t("serverUrl.empty") };
  }
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    return { ok: false, error: t("serverUrl.invalid") };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: t("serverUrl.protocol") };
  }
  if (parsed.hostname === "") {
    return { ok: false, error: t("serverUrl.noHost") };
  }
  return { ok: true, url: parsed.origin };
}

/** Reads the config file. Returns `null` if it is missing or invalid. */
export function loadConfig(file: string): DesktopConfig | null {
  let raw: string;
  try {
    raw = readFileSync(file, "utf8");
  } catch {
    return null;
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }
  const parsed = DesktopConfig.safeParse(json);
  if (!parsed.success) {
    return null;
  }
  const normalized = normalizeServerUrl(parsed.data.serverUrl);
  return normalized.ok ? { serverUrl: normalized.url } : null;
}

export function saveConfig(file: string, config: DesktopConfig): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(DesktopConfig.parse(config), null, 2)}\n`, "utf8");
}

/**
 * The address the app connects to: the environment variable `ORCA_SERVER_URL` if it is
 * valid, otherwise the stored address.
 */
export function resolveServerUrl(stored: string | null, envValue: string | undefined): string | null {
  if (envValue !== undefined && envValue.trim() !== "") {
    const fromEnv = normalizeServerUrl(envValue);
    if (fromEnv.ok) {
      return fromEnv.url;
    }
  }
  return stored;
}
