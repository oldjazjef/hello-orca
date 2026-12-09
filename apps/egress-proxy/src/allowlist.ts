import { isIP } from "node:net";

// Allowlist des Egress-Proxys: Einträge sind Hostnamen (`api.example.com`) oder `*.suffix` (jede Subdomain, nicht der
// Suffix selbst; den Suffix erlaubt nur ein eigener Eintrag). Der Vergleich gilt dem Namen aus der Anfrage; DNS wird
// danach getrennt geprüft (siehe address.ts).

const HOSTNAME = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/;

/** Bringt einen Hostnamen aus einer Anfrage in die Vergleichsform: klein geschrieben, ohne den Punkt am Ende. */
export function normalizeHost(host: string): string {
  const lower = host.toLowerCase();
  return lower.endsWith(".") ? lower.slice(0, -1) : lower;
}

/** `true`, wenn `host` ein gültiger Hostname ist (kein IP-Literal, kein Platzhalter, keine Sonderzeichen). */
export function isHostname(host: string): boolean {
  return host.length <= 253 && isIP(host) === 0 && HOSTNAME.test(host);
}

/** Ob `host` (normalisiert, gültiger Hostname) von einem der Einträge erlaubt wird. */
export function hostAllowed(allow: readonly string[], host: string): boolean {
  return allow.some((entry) => (entry.startsWith("*.") ? host.endsWith(entry.slice(1)) && host.length > entry.length - 1 : host === entry));
}

/** Liest die Allowlist aus einer JSON-Liste (Umgebung des Proxys); ungültige Einträge werden verworfen. */
export function parseAllowlist(text: string | undefined): string[] {
  if (text === undefined || text.trim() === "") {
    return [];
  }
  const parsed: unknown = JSON.parse(text);
  if (!Array.isArray(parsed)) {
    throw new Error("ORCA_EGRESS_ALLOW muss eine JSON-Liste sein.");
  }
  return parsed.filter((entry): entry is string => typeof entry === "string" && isHostname(entry.startsWith("*.") ? entry.slice(2) : entry));
}
