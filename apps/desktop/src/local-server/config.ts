import { z } from "zod";
import { t } from "../i18n/index.js";

export const DEFAULT_HTTP_PORT = 80;
export const DEFAULT_HTTPS_PORT = 443;
export const DEFAULT_HOST = "localhost";

const HOST_PATTERN = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/;
const VERSION_PATTERN = /^(latest|\d+\.\d+\.\d+)$/;

export const TLS_MODES = ["off", "internal", "auto"] as const;
export const TlsMode = z.enum(TLS_MODES, { error: () => t("localConfig.tlsMode") });
export type TlsMode = z.infer<typeof TlsMode>;

/** Removes scheme, path, query and hash and lowercases the host name (like orca-server.ps1 `-Url`). */
export function normalizeHost(input: string): string {
  return input
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/[/?#].*$/, "")
    .toLowerCase();
}

/** `v1.2.3` becomes `1.2.3`, `LATEST` becomes `latest`. */
export function normalizeVersion(input: string): string {
  return input.trim().replace(/^v/i, "").toLowerCase();
}

/**
 * The image version that matches the app: the app version, or `latest` for development and
 * placeholder versions (`dev`, `0.0.0`, empty, not x.y.z).
 */
export function resolveImageVersion(appVersion: string): string {
  const version = normalizeVersion(appVersion);
  if (!/^\d+\.\d+\.\d+$/.test(version) || version === "0.0.0") {
    return "latest";
  }
  return version;
}

const Port = z
  .number({ error: () => t("localConfig.portNumber") })
  .int({ error: () => t("localConfig.portInteger") })
  .min(1, { error: () => t("localConfig.portRange") })
  .max(65535, { error: () => t("localConfig.portRange") });

/** The settings of the local server; the input is normalized and validated. */
export const LocalServerConfig = z.object({
  host: z
    .string()
    .max(253, { error: () => t("localConfig.hostTooLong") })
    .transform(normalizeHost)
    .pipe(
      z
        .string()
        .regex(HOST_PATTERN, { error: () => t("localConfig.hostInvalid") }),
    ),
  tlsMode: TlsMode,
  version: z
    .string()
    .max(32, { error: () => t("localConfig.versionTooLong") })
    .transform(normalizeVersion)
    .pipe(z.string().regex(VERSION_PATTERN, { error: () => t("localConfig.versionInvalid") })),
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

/** The address the server is reachable at (scheme by TLS mode, port only if not the default). */
export function buildPublicUrl(config: LocalServerConfig): string {
  const plain = config.tlsMode === "off";
  const port = plain ? config.httpPort : config.httpsPort;
  const defaultPort = plain ? DEFAULT_HTTP_PORT : DEFAULT_HTTPS_PORT;
  const suffix = port === defaultPort ? "" : `:${String(port)}`;
  return `${plain ? "http" : "https"}://${config.host}${suffix}`;
}
