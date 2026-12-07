import { z } from "zod";

export const DEFAULT_HTTP_PORT = 80;
export const DEFAULT_HTTPS_PORT = 443;
export const DEFAULT_HOST = "localhost";

const HOST_PATTERN = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/;
const VERSION_PATTERN = /^(latest|\d+\.\d+\.\d+)$/;

export const TLS_MODES = ["off", "internal", "auto"] as const;
export const TlsMode = z.enum(TLS_MODES, { error: "Ungültiger TLS-Modus (off, internal oder auto)." });
export type TlsMode = z.infer<typeof TlsMode>;

/** Entfernt Schema, Pfad, Query und Hash und macht den Hostnamen klein (wie orca-server.ps1 `-Url`). */
export function normalizeHost(input: string): string {
  return input
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/[/?#].*$/, "")
    .toLowerCase();
}

/** `v1.2.3` wird zu `1.2.3`, `LATEST` zu `latest`. */
export function normalizeVersion(input: string): string {
  return input.trim().replace(/^v/i, "").toLowerCase();
}

/**
 * Die Version der Images, die zur App passt: die Version der App, bei Entwicklungs- und
 * Platzhalterversionen (`dev`, `0.0.0`, leer, kein x.y.z) `latest`.
 */
export function resolveImageVersion(appVersion: string): string {
  const version = normalizeVersion(appVersion);
  if (!/^\d+\.\d+\.\d+$/.test(version) || version === "0.0.0") {
    return "latest";
  }
  return version;
}

const Port = z
  .number({ error: "Der Port muss eine Zahl sein." })
  .int("Der Port muss eine ganze Zahl sein.")
  .min(1, "Der Port muss zwischen 1 und 65535 liegen.")
  .max(65535, "Der Port muss zwischen 1 und 65535 liegen.");

/** Die Einstellungen des lokalen Servers; die Eingabe wird normalisiert und geprüft. */
export const LocalServerConfig = z.object({
  host: z
    .string()
    .max(253, "Der Hostname ist zu lang.")
    .transform(normalizeHost)
    .pipe(
      z
        .string()
        .regex(HOST_PATTERN, "Der Hostname ist ungültig (nur Buchstaben, Ziffern, Punkt und Bindestrich; den Port bitte im eigenen Feld angeben)."),
    ),
  tlsMode: TlsMode,
  version: z
    .string()
    .max(32, "Die Version ist zu lang.")
    .transform(normalizeVersion)
    .pipe(z.string().regex(VERSION_PATTERN, "Ungültige Version (erwartet: 1.2.3 oder latest).")),
  httpPort: Port,
  httpsPort: Port,
});
export type LocalServerConfig = z.infer<typeof LocalServerConfig>;

export function defaultConfig(appVersion: string): LocalServerConfig {
  return {
    host: DEFAULT_HOST,
    tlsMode: "off",
    version: resolveImageVersion(appVersion),
    httpPort: DEFAULT_HTTP_PORT,
    httpsPort: DEFAULT_HTTPS_PORT,
  };
}

/** Die Adresse, unter der der Server erreichbar ist (Schema nach TLS-Modus, Port nur wenn nicht Standard). */
export function buildPublicUrl(config: LocalServerConfig): string {
  const plain = config.tlsMode === "off";
  const port = plain ? config.httpPort : config.httpsPort;
  const defaultPort = plain ? DEFAULT_HTTP_PORT : DEFAULT_HTTPS_PORT;
  const suffix = port === defaultPort ? "" : `:${String(port)}`;
  return `${plain ? "http" : "https"}://${config.host}${suffix}`;
}
