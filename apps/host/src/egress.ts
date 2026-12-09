import { z } from "zod";

// Netzwerk-Allowlist: Hinweis auf blockierte Hosts am Jobende. Der Egress-Proxy (apps/egress-proxy) schreibt je Entscheidung
// eine JSON-Zeile auf die Standardausgabe; der Host liest die Ablehnungen seit dem Start des Jobs aus `docker logs --since`.

/** Eine Logzeile des Proxys, soweit der Host sie braucht. */
const ProxyDecision = z.object({
  event: z.string(),
  host: z.string().max(253),
  reason: z.string().optional(),
});

export interface DeniedHost {
  readonly host: string;
  readonly count: number;
  /** `true`, wenn ein Eintrag im Plugin «Netzwerk» den Host freigeben würde (Grund `not_allowed`); sonst gesperrt aus Prinzip (IP-Adresse, interne Adresse, Port). */
  readonly allowable: boolean;
}

/** Wie viele Hosts der Hinweis höchstens nennt. */
const MAX_HOSTS = 8;

/** Zählt die abgelehnten Hosts in der Ausgabe des Proxys; Zeilen, die keine Entscheidung sind, werden übergangen. Häufigste zuerst. */
export function parseDeniedHosts(logs: string): DeniedHost[] {
  const counts = new Map<string, { count: number; allowable: boolean }>();
  for (const line of logs.split("\n")) {
    if (!line.startsWith("{")) {
      continue;
    }
    let json: unknown;
    try {
      json = JSON.parse(line);
    } catch {
      continue;
    }
    const parsed = ProxyDecision.safeParse(json);
    if (!parsed.success || parsed.data.event !== "deny" || parsed.data.reason === "dns_failed") {
      continue;
    }
    const host = parsed.data.host;
    const entry = counts.get(host) ?? { count: 0, allowable: parsed.data.reason === "not_allowed" };
    entry.count += 1;
    counts.set(host, entry);
  }
  return [...counts].map(([host, entry]) => ({ host, ...entry })).sort((a, b) => b.count - a.count || a.host.localeCompare(b.host));
}

/** Zeichen, die in der Jobausgabe nichts zu suchen haben (Steuerzeichen aus einem manipulierten Hostnamen). */
function printable(host: string): string {
  return host.replace(/[^\x21-\x7e]/g, "?");
}

function list(hosts: readonly DeniedHost[]): string {
  const shown = hosts.slice(0, MAX_HOSTS).map((entry) => `${printable(entry.host)} (${String(entry.count)}×)`);
  const rest = hosts.length - MAX_HOSTS;
  return `${shown.join(", ")}${rest > 0 ? ` und ${String(rest)} weitere` : ""}`;
}

/** Der Hinweis für die Jobausgabe; `undefined`, wenn nichts blockiert wurde. */
export function deniedHostsNote(hosts: readonly DeniedHost[]): string | undefined {
  if (hosts.length === 0) {
    return undefined;
  }
  const allowable = hosts.filter((entry) => entry.allowable);
  const fixed = hosts.filter((entry) => !entry.allowable);
  const parts: string[] = [];
  if (allowable.length > 0) {
    parts.push(`blockiert wurden ${list(allowable)} — im Plugin «Netzwerk» freigeben`);
  }
  if (fixed.length > 0) {
    parts.push(`gesperrt (IP-Adressen, interne Adressen, andere Ports): ${list(fixed)}`);
  }
  return `Netzwerk: ${parts.join("; ")}`;
}

/** Was der Job-Executor vom Netzwerk-Allowlist-Teil des Runner-Managers braucht. */
export interface EgressView {
  /** Adresse des Proxys, wenn der Runner in der Allowlist-Betriebsart läuft; sonst `undefined`. */
  proxyUrlOf(runnerId: string): string | undefined;
  /** Zeitmarke vor dem Job (Uhr des Docker-Daemons); `undefined` ohne Proxy. */
  mark(runnerId: string): Promise<Date | undefined>;
  /** Die seit `since` abgelehnten Hosts; leer ohne Proxy oder bei einem Fehler. */
  deniedSince(runnerId: string, since: Date): Promise<readonly DeniedHost[]>;
}
