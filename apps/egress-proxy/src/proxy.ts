import { Agent, type IncomingHttpHeaders, type IncomingMessage, request as httpRequest, type Server, createServer, type ServerResponse } from "node:http";
import { isIP, type Socket } from "node:net";
import type { Duplex } from "node:stream";
import { hostAllowed, isHostname, normalizeHost } from "./allowlist.js";

// Egress proxy of a runner: HTTP forward proxy for `http://` requests (port 80) and `CONNECT host:443` (tunnel without
// TLS interception). The runner is attached only to an internal Docker network and reaches the network solely through this proxy.
//
// Rules per request: the host must be on the allowlist (name from the request); IP literals are forbidden; the name
// is resolved in the proxy, and if one of the addresses is internal (loopback, private, link-local, CGNAT, multicast …), the
// request is rejected. The connection is made to the checked address, not again to the name (no DNS rebinding between
// check and connection). Every decision produces a JSON line.

/** Reason for a rejection (part of the log line). */
export type DenyReason = "not_allowed" | "ip_literal" | "bad_host" | "bad_port" | "private_address" | "dns_failed";

/** One log line per decision; the host counts `event: "deny"` for the note at the end of the job. */
export interface Decision {
  readonly ts: string;
  readonly event: "allow" | "deny";
  readonly method: string;
  readonly host: string;
  readonly port: number | null;
  readonly reason?: DenyReason;
}

export interface ProxyDeps {
  /** Allowed hosts (names and `*.suffix`). */
  readonly allow: readonly string[];
  /** Resolves a name to all addresses. */
  readonly lookup: (host: string) => Promise<readonly string[]>;
  /** Whether a connection to an address is never made. Replaceable in tests; in operation `isForbiddenAddress`. */
  readonly isForbidden: (address: string) => boolean;
  /** Connects to an already checked address. */
  readonly connect: (address: string, port: number) => Promise<Socket>;
  readonly log: (decision: Decision) => void;
  /** Ports the proxy permits (default 80 for `http://`, 443 for CONNECT). */
  readonly ports?: { readonly http: number; readonly tunnel: number };
  readonly now?: () => Date;
  /** Connections without traffic are closed after this time. */
  readonly idleTimeoutMs?: number;
}

const DEFAULT_PORTS = { http: 80, tunnel: 443 } as const;
const DEFAULT_IDLE_MS = 5 * 60 * 1000;
const MAX_CONNECTIONS = 512;
/** Headers that apply only between client and proxy (RFC 9110) or belong to the proxy. */
const HOP_BY_HOP = new Set(["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "proxy-connection", "te", "trailer", "transfer-encoding", "upgrade"]);

interface Target {
  readonly host: string;
  readonly port: number;
}

type Verdict = { readonly ok: true; readonly addresses: readonly string[] } | { readonly ok: false; readonly reason: DenyReason };

function denyText(host: string, reason: DenyReason): string {
  switch (reason) {
    case "not_allowed":
      return `hello-orca network: The host "${host}" is not approved for this runner. Approve it in the project's "Network" plugin.\n`;
    case "ip_literal":
      return "hello-orca network: Connections to IP addresses are blocked; please use a hostname.\n";
    case "bad_port":
      return "hello-orca network: Only http (port 80) and https (port 443) are allowed.\n";
    case "private_address":
      return `hello-orca network: The host "${host}" points to an internal address and is blocked.\n`;
    case "dns_failed":
      return `hello-orca network: The host "${host}" could not be resolved.\n`;
    case "bad_host":
      return "hello-orca network: Invalid hostname.\n";
  }
}

/** Splits the target of a CONNECT request (`host:port`, IPv6 in square brackets). */
export function parseConnectTarget(text: string): Target | undefined {
  const match = /^(?:\[([^\]]+)\]|([^:[\]]+)):(\d{1,5})$/.exec(text);
  const host = match?.[1] ?? match?.[2];
  if (match === null || host === undefined) {
    return undefined;
  }
  return { host: normalizeHost(host), port: Number(match[3]) };
}

/** Splits the address of a proxy request (`http://host[:port]/path`); `undefined` if it is not of this form. */
function parseProxyUrl(text: string): { readonly target: Target; readonly path: string; readonly scheme: string } | undefined {
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    return undefined;
  }
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return undefined;
  }
  const scheme = url.protocol.slice(0, -1);
  const defaultPort = scheme === "http" ? 80 : scheme === "https" ? 443 : 0;
  // `URL` converts decimal and hex notations of IPv4 into dotted form; IPv6 is in square brackets.
  const host = normalizeHost(url.hostname.startsWith("[") ? url.hostname.slice(1, -1) : url.hostname);
  return { target: { host, port: url.port === "" ? defaultPort : Number(url.port) }, path: `${url.pathname}${url.search}`, scheme };
}

function forwardHeaders(headers: IncomingHttpHeaders, host: string, port: number): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  // Additionally remove the headers named in `Connection`.
  const named = new Set((headers.connection ?? "").split(",").map((name) => name.trim().toLowerCase()));
  for (const [name, value] of Object.entries(headers)) {
    if (value !== undefined && !HOP_BY_HOP.has(name) && !named.has(name) && name !== "host") {
      out[name] = value;
    }
  }
  out["host"] = port === 80 ? host : `${host}:${String(port)}`;
  out["connection"] = "close";
  return out;
}

/** Agent for exactly one request that runs over an already connected (and checked) socket. */
class FixedSocketAgent extends Agent {
  constructor(private readonly fixed: Socket) {
    super({ keepAlive: false });
  }

  override createConnection(): Socket {
    return this.fixed;
  }
}

/** Creates the proxy server (without starting it). */
export function createProxy(deps: ProxyDeps): Server {
  const ports = deps.ports ?? DEFAULT_PORTS;
  const now = deps.now ?? (() => new Date());
  const idleMs = deps.idleTimeoutMs ?? DEFAULT_IDLE_MS;

  const record = (event: "allow" | "deny", method: string, host: string, port: number | null, reason?: DenyReason): void => {
    deps.log({ ts: now().toISOString(), event, method, host: host.slice(0, 253), port, ...(reason === undefined ? {} : { reason }) });
  };

  /** Checks host and address; returns the checked addresses or the rejection reason. */
  const vet = async (target: Target, expectedPort: number): Promise<Verdict> => {
    if (isIP(target.host) !== 0) {
      return { ok: false, reason: "ip_literal" };
    }
    if (!isHostname(target.host)) {
      return { ok: false, reason: "bad_host" };
    }
    if (target.port !== expectedPort) {
      return { ok: false, reason: "bad_port" };
    }
    if (!hostAllowed(deps.allow, target.host)) {
      return { ok: false, reason: "not_allowed" };
    }
    let addresses: readonly string[];
    try {
      addresses = await deps.lookup(target.host);
    } catch {
      return { ok: false, reason: "dns_failed" };
    }
    if (addresses.length === 0) {
      return { ok: false, reason: "dns_failed" };
    }
    // A single internal address suffices for rejection: the name must not be able to switch between public and internal.
    if (addresses.some((address) => deps.isForbidden(address))) {
      return { ok: false, reason: "private_address" };
    }
    return { ok: true, addresses };
  };

  /** Connects to the checked addresses in turn. */
  const dial = async (addresses: readonly string[], port: number): Promise<Socket> => {
    let last: unknown;
    for (const address of addresses) {
      try {
        return await deps.connect(address, port);
      } catch (error) {
        last = error;
      }
    }
    throw last instanceof Error ? last : new Error("Connection failed");
  };

  const refuse = (response: ServerResponse, status: number, text: string): void => {
    if (response.headersSent) {
      response.destroy();
      return;
    }
    response.writeHead(status, { "content-type": "text/plain; charset=utf-8", "content-length": Buffer.byteLength(text), connection: "close" });
    response.end(text);
  };

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    void handleRequest(req, res);
  });
  server.maxConnections = MAX_CONNECTIONS;
  server.headersTimeout = 30_000;

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = req.method ?? "GET";
    const parsed = parseProxyUrl(req.url ?? "");
    if (parsed === undefined) {
      refuse(res, 400, "hello-orca network: This is a proxy for runners; requests need an absolute http:// address.\n");
      return;
    }
    const { target, path, scheme } = parsed;
    if (scheme !== "http") {
      record("deny", method, target.host, target.port, "bad_port");
      refuse(res, 403, denyText(target.host, "bad_port"));
      return;
    }
    const verdict = await vet(target, ports.http);
    if (!verdict.ok) {
      record("deny", method, target.host, target.port, verdict.reason);
      refuse(res, 403, denyText(target.host, verdict.reason));
      return;
    }
    let socket: Socket;
    try {
      socket = await dial(verdict.addresses, target.port);
    } catch {
      record("allow", method, target.host, target.port);
      refuse(res, 502, `hello-orca network: No connection to "${target.host}".\n`);
      return;
    }
    record("allow", method, target.host, target.port);
    socket.setTimeout(idleMs, () => {
      socket.destroy();
    });
    const upstream = httpRequest(
      { method, path, headers: forwardHeaders(req.headers, target.host, target.port), agent: new FixedSocketAgent(socket) },
      (response) => {
        const headers = Object.fromEntries(Object.entries(response.headers).filter(([name, value]) => value !== undefined && !HOP_BY_HOP.has(name)));
        res.writeHead(response.statusCode ?? 502, response.statusMessage, headers);
        response.pipe(res);
      },
    );
    upstream.on("error", () => {
      refuse(res, 502, `hello-orca network: Error connecting to "${target.host}".\n`);
    });
    res.on("close", () => {
      upstream.destroy();
    });
    req.pipe(upstream);
  }

  server.on("connect", (req: IncomingMessage, client: Duplex, head: Buffer) => {
    void handleConnect(req, client, head);
  });

  async function handleConnect(req: IncomingMessage, client: Duplex, head: Buffer): Promise<void> {
    client.on("error", () => {
      client.destroy();
    });
    const target = parseConnectTarget(req.url ?? "");
    const reject = (status: string, text: string): void => {
      client.end(`HTTP/1.1 ${status}\r\ncontent-type: text/plain; charset=utf-8\r\ncontent-length: ${String(Buffer.byteLength(text))}\r\nconnection: close\r\n\r\n${text}`);
    };
    if (target === undefined) {
      record("deny", "CONNECT", req.url ?? "", null, "bad_host");
      reject("400 Bad Request", denyText("", "bad_host"));
      return;
    }
    const verdict = await vet(target, ports.tunnel);
    if (!verdict.ok) {
      record("deny", "CONNECT", target.host, target.port, verdict.reason);
      reject("403 Forbidden", denyText(target.host, verdict.reason));
      return;
    }
    let upstream: Socket;
    try {
      upstream = await dial(verdict.addresses, target.port);
    } catch {
      record("allow", "CONNECT", target.host, target.port);
      reject("502 Bad Gateway", `hello-orca network: No connection to "${target.host}".\n`);
      return;
    }
    record("allow", "CONNECT", target.host, target.port);
    upstream.setTimeout(idleMs, () => {
      upstream.destroy();
      client.destroy();
    });
    upstream.on("error", () => {
      client.destroy();
    });
    client.on("close", () => {
      upstream.destroy();
    });
    upstream.on("close", () => {
      client.destroy();
    });
    client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    if (head.length > 0) {
      upstream.write(head);
    }
    client.pipe(upstream);
    upstream.pipe(client);
  }

  server.on("clientError", (_error, socket) => {
    socket.destroy();
  });
  return server;
}
