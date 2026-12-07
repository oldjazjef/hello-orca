import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";

export const DEFAULT_SERVER_URL = "http://localhost";

export const DesktopConfig = z.object({
  serverUrl: z.string(),
});
export type DesktopConfig = z.infer<typeof DesktopConfig>;

export type NormalizeResult = { ok: true; url: string } | { ok: false; error: string };

/**
 * Macht aus einer Eingabe eine Server-Origin wie `http://localhost` oder `https://orca.example.ch`.
 * Fehlt das Schema, wird `http://` ergänzt. Pfad, Query und Hash werden verworfen.
 */
export function normalizeServerUrl(input: string): NormalizeResult {
  const trimmed = input.trim();
  if (trimmed === "") {
    return { ok: false, error: "Bitte eine Server-Adresse eingeben." };
  }
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    return { ok: false, error: "Die Server-Adresse ist ungültig." };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: "Nur http- und https-Adressen sind erlaubt." };
  }
  if (parsed.hostname === "") {
    return { ok: false, error: "Die Server-Adresse enthält keinen Servernamen." };
  }
  return { ok: true, url: parsed.origin };
}

/** Liest die Konfigurationsdatei. Fehlt sie oder ist sie ungültig, gibt es `null`. */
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
 * Die Adresse, mit der die App verbindet: die Umgebungsvariable `ORCA_SERVER_URL`, falls sie
 * gültig ist, sonst die gespeicherte Adresse.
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
