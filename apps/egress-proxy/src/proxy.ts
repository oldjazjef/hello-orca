import { Agent, type IncomingHttpHeaders, type IncomingMessage, request as httpRequest, type Server, createServer, type ServerResponse } from "node:http";
import { isIP, type Socket } from "node:net";
import type { Duplex } from "node:stream";
import { hostAllowed, isHostname, normalizeHost } from "./allowlist.js";

// Egress-Proxy eines Runners: HTTP-Forward-Proxy für `http://`-Anfragen (Port 80) und `CONNECT host:443` (Tunnel ohne
// TLS-Abfangen). Der Runner hängt nur in einem internen Docker-Netzwerk und erreicht das Netz allein über diesen Proxy.
//
// Regeln je Anfrage: Der Host muss auf der Allowlist stehen (Name aus der Anfrage); IP-Literale sind verboten; der Name
// wird im Proxy aufgelöst, und ist eine der Adressen intern (Loopback, privat, Link-Local, CGNAT, Multicast …), wird die
// Anfrage abgelehnt. Verbunden wird mit der geprüften Adresse, nicht erneut mit dem Namen (kein DNS-Rebinding zwischen
// Prüfung und Verbindung). Jede Entscheidung ergibt eine JSON-Zeile.

/** Grund einer Ablehnung (Teil der Logzeile). */
export type DenyReason = "not_allowed" | "ip_literal" | "bad_host" | "bad_port" | "private_address" | "dns_failed";

/** Eine Logzeile je Entscheidung; `event: "deny"` zählt der Host für den Hinweis am Jobende. */
export interface Decision {
  readonly ts: string;
  readonly event: "allow" | "deny";
  readonly method: string;
  readonly host: string;
  readonly port: number | null;
  readonly reason?: DenyReason;
}

export interface ProxyDeps {
  /** Erlaubte Hosts (Namen und `*.suffix`). */
  readonly allow: readonly string[];
  /** Löst einen Namen zu allen Adressen auf. */
  readonly lookup: (host: string) => Promise<readonly string[]>;
  /** Ob zu einer Adresse nie verbunden wird. In Tests austauschbar; im Betrieb `isForbiddenAddress`. */
  readonly isForbidden: (address: string) => boolean;
  /** Verbindet mit einer bereits geprüften Adresse. */
  readonly connect: (address: string, port: number) => Promise<Socket>;
  readonly log: (decision: Decision) => void;
  /** Ports, die der Proxy zulässt (Vorgabe 80 für `http://`, 443 für CONNECT). */
  readonly ports?: { readonly http: number; readonly tunnel: number };
  readonly now?: () => Date;
  /** Verbindungen ohne Datenverkehr werden nach dieser Zeit getrennt. */
  readonly idleTimeoutMs?: number;
}

const DEFAULT_PORTS = { http: 80, tunnel: 443 } as const;
const DEFAULT_IDLE_MS = 5 * 60 * 1000;
const MAX_CONNECTIONS = 512;
/** Header, die nur zwischen Client und Proxy gelten (RFC 9110) oder dem Proxy gehören. */
const HOP_BY_HOP = new Set(["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "proxy-connection", "te", "trailer", "transfer-encoding", "upgrade"]);

interface Target {
  readonly host: string;
  readonly port: number;
}

type Verdict = { readonly ok: true; readonly addresses: readonly string[] } | { readonly ok: false; readonly reason: DenyReason };

function denyText(host: string, reason: DenyReason): string {
  switch (reason) {
    case "not_allowed":
      return `hello-orca Netzwerk: Der Host «${host}» ist für diesen Runner nicht freigegeben. Freigeben im Plugin «Netzwerk» des Projekts.\n`;
    case "ip_literal":
      return "hello-orca Netzwerk: Verbindungen zu IP-Adressen sind gesperrt; bitte einen Hostnamen verwenden.\n";
    case "bad_port":
      return "hello-orca Netzwerk: Erlaubt sind nur http (Port 80) und https (Port 443).\n";
    case "private_address":
      return `hello-orca Netzwerk: Der Host «${host}» zeigt auf eine interne Adresse und ist gesperrt.\n`;
    case "dns_failed":
      return `hello-orca Netzwerk: Der Host «${host}» konnte nicht aufgelöst werden.\n`;
    case "bad_host":
      return "hello-orca Netzwerk: Ungültiger Hostname.\n";
  }
}

/** Zerlegt das Ziel einer CONNECT-Anfrage (`host:port`, IPv6 in eckigen Klammern). */
export function parseConnectTarget(text: string): Target | undefined {
  const match = /^(?:\[([^\]]+)\]|([^:[\]]+)):(\d{1,5})$/.exec(text);
  const host = match?.[1] ?? match?.[2];
  if (match === null || host === undefined) {
    return undefined;
  }
  return { host: normalizeHost(host), port: Number(match[3]) };
}

/** Zerlegt die Adresse einer Proxy-Anfrage (`http://host[:port]/pfad`); `undefined`, wenn sie nicht von dieser Form ist. */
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
  // `URL` wandelt Dezimal- und Hex-Schreibweisen von IPv4 in die Punktform um; IPv6 steht in eckigen Klammern.
  const host = normalizeHost(url.hostname.startsWith("[") ? url.hostname.slice(1, -1) : url.hostname);
  return { target: { host, port: url.port === "" ? defaultPort : Number(url.port) }, path: `${url.pathname}${url.search}`, scheme };
}

function forwardHeaders(headers: IncomingHttpHeaders, host: string, port: number): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  // Zusätzlich die in `Connection` genannten Header entfernen.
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

/** Agent für genau eine Anfrage, die über einen schon verbundenen (und geprüften) Socket läuft. */
class FixedSocketAgent extends Agent {
  constructor(private readonly fixed: Socket) {
    super({ keepAlive: false });
  }

  override createConnection(): Socket {
    return this.fixed;
  }
}

/** Erzeugt den Proxy-Server (ohne ihn zu starten). */
export function createProxy(deps: ProxyDeps): Server {
  const ports = deps.ports ?? DEFAULT_PORTS;
  const now = deps.now ?? (() => new Date());
  const idleMs = deps.idleTimeoutMs ?? DEFAULT_IDLE_MS;

  const record = (event: "allow" | "deny", method: string, host: string, port: number | null, reason?: DenyReason): void => {
    deps.log({ ts: now().toISOString(), event, method, host: host.slice(0, 253), port, ...(reason === undefined ? {} : { reason }) });
  };

  /** Prüft Host und Adresse; liefert die geprüften Adressen oder den Ablehnungsgrund. */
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
    // Eine einzige interne Adresse genügt zur Ablehnung: Der Name soll nicht zwischen öffentlich und intern wechseln können.
    if (addresses.some((address) => deps.isForbidden(address))) {
      return { ok: false, reason: "private_address" };
    }
    return { ok: true, addresses };
  };

  /** Verbindet der Reihe nach mit den geprüften Adressen. */
  const dial = async (addresses: readonly string[], port: number): Promise<Socket> => {
    let last: unknown;
    for (const address of addresses) {
      try {
        return await deps.connect(address, port);
      } catch (error) {
        last = error;
      }
    }
    throw last instanceof Error ? last : new Error("Verbindung fehlgeschlagen");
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
      refuse(res, 400, "hello-orca Netzwerk: Das ist ein Proxy für Runner; Anfragen brauchen eine absolute http://-Adresse.\n");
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
      refuse(res, 502, `hello-orca Netzwerk: Keine Verbindung zu «${target.host}».\n`);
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
      refuse(res, 502, `hello-orca Netzwerk: Fehler bei der Verbindung zu «${target.host}».\n`);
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
      reject("502 Bad Gateway", `hello-orca Netzwerk: Keine Verbindung zu «${target.host}».\n`);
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
