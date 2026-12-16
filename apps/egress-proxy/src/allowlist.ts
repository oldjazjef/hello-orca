import { isIP } from "node:net";

// Allowlist of the egress proxy: entries are hostnames (`api.example.com`) or `*.suffix` (every subdomain, not the
// suffix itself; the suffix is allowed only by an entry of its own). The comparison applies to the name from the request; DNS is
// checked separately afterwards (see address.ts).

const HOSTNAME = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/;

/** Brings a hostname from a request into comparison form: lowercase, without the trailing dot. */
export function normalizeHost(host: string): string {
  const lower = host.toLowerCase();
  return lower.endsWith(".") ? lower.slice(0, -1) : lower;
}

/** `true` if `host` is a valid hostname (no IP literal, no wildcard, no special characters). */
export function isHostname(host: string): boolean {
  return host.length <= 253 && isIP(host) === 0 && HOSTNAME.test(host);
}

/** Whether `host` (normalized, valid hostname) is allowed by one of the entries. */
export function hostAllowed(allow: readonly string[], host: string): boolean {
  return allow.some((entry) => (entry.startsWith("*.") ? host.endsWith(entry.slice(1)) && host.length > entry.length - 1 : host === entry));
}

/** Reads the allowlist from a JSON list (environment of the proxy); invalid entries are discarded. */
export function parseAllowlist(text: string | undefined): string[] {
  if (text === undefined || text.trim() === "") {
    return [];
  }
  const parsed: unknown = JSON.parse(text);
  if (!Array.isArray(parsed)) {
    throw new Error("ORCA_EGRESS_ALLOW must be a JSON list.");
  }
  return parsed.filter((entry): entry is string => typeof entry === "string" && isHostname(entry.startsWith("*.") ? entry.slice(2) : entry));
}
