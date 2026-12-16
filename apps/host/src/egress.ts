import { z } from "zod";

// Network allowlist: note about blocked hosts at the end of the job. The egress proxy (apps/egress-proxy) writes one JSON line
// per decision to standard output; the host reads the rejections since the start of the job from `docker logs --since`.

/** A log line of the proxy, as far as the host needs it. */
const ProxyDecision = z.object({
  event: z.string(),
  host: z.string().max(253),
  reason: z.string().optional(),
});

export interface DeniedHost {
  readonly host: string;
  readonly count: number;
  /** `true` if an entry in the "Network" plugin would approve the host (reason `not_allowed`); otherwise blocked on principle (IP address, internal address, port). */
  readonly allowable: boolean;
}

/** How many hosts the note names at most. */
const MAX_HOSTS = 8;

/** Counts the rejected hosts in the proxy's output; lines that are not a decision are skipped. Most frequent first. */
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

/** Characters that do not belong in the job output (control characters from a manipulated hostname). */
function printable(host: string): string {
  return host.replace(/[^\x21-\x7e]/g, "?");
}

function list(hosts: readonly DeniedHost[]): string {
  const shown = hosts.slice(0, MAX_HOSTS).map((entry) => `${printable(entry.host)} (${String(entry.count)}×)`);
  const rest = hosts.length - MAX_HOSTS;
  return `${shown.join(", ")}${rest > 0 ? ` and ${String(rest)} more` : ""}`;
}

/** The note for the job output; `undefined` if nothing was blocked. */
export function deniedHostsNote(hosts: readonly DeniedHost[]): string | undefined {
  if (hosts.length === 0) {
    return undefined;
  }
  const allowable = hosts.filter((entry) => entry.allowable);
  const fixed = hosts.filter((entry) => !entry.allowable);
  const parts: string[] = [];
  if (allowable.length > 0) {
    parts.push(`blocked: ${list(allowable)} — approve in the "Network" plugin`);
  }
  if (fixed.length > 0) {
    parts.push(`blocked (IP addresses, internal addresses, other ports): ${list(fixed)}`);
  }
  return `Network: ${parts.join("; ")}`;
}

/** What the job executor needs from the network allowlist part of the runner manager. */
export interface EgressView {
  /** Address of the proxy if the runner runs in allowlist mode; otherwise `undefined`. */
  proxyUrlOf(runnerId: string): string | undefined;
  /** Timestamp before the job (clock of the Docker daemon); `undefined` without a proxy. */
  mark(runnerId: string): Promise<Date | undefined>;
  /** The hosts rejected since `since`; empty without a proxy or on an error. */
  deniedSince(runnerId: string, since: Date): Promise<readonly DeniedHost[]>;
}
