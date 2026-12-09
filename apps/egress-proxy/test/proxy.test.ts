import { createServer, request, type IncomingHttpHeaders, type Server } from "node:http";
import { connect, createServer as createTcpServer, type Server as TcpServer, type Socket } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isForbiddenAddress } from "../src/address.js";
import { createProxy, type Decision, parseConnectTarget, type ProxyDeps } from "../src/proxy.js";

interface Harness {
  readonly proxyPort: number;
  readonly decisions: Decision[];
  readonly connects: { address: string; port: number }[];
  readonly lookups: string[];
  readonly upstreamHeaders: IncomingHttpHeaders[];
}

const servers: (Server | TcpServer)[] = [];

function listen(server: Server | TcpServer): Promise<number> {
  servers.push(server);
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve(address !== null && typeof address === "object" ? address.port : 0);
    });
  });
}

/** Startet Upstream (HTTP und TCP-Echo) und den Proxy; DNS und Verbindung sind ersetzt, die Adressprüfung ist wahlweise echt. */
async function setup(options: { allow?: string[]; resolves?: Record<string, string[]>; isForbidden?: ProxyDeps["isForbidden"] } = {}): Promise<Harness> {
  const upstreamHeaders: IncomingHttpHeaders[] = [];
  const http = createServer((req, res) => {
    upstreamHeaders.push(req.headers);
    res.writeHead(200, { "content-type": "text/plain", "proxy-authenticate": "x" });
    res.end(`hallo ${req.url ?? ""}`);
  });
  const httpPort = await listen(http);
  const echo = createTcpServer((socket) => {
    socket.pipe(socket);
  });
  const echoPort = await listen(echo);
  const decisions: Decision[] = [];
  const connects: { address: string; port: number }[] = [];
  const lookups: string[] = [];
  const resolves = options.resolves ?? { "api.example.com": ["198.51.100.7"] };
  const proxy = createProxy({
    allow: options.allow ?? ["api.example.com", "*.cdn.example.org"],
    lookup: (host) => {
      lookups.push(host);
      return Promise.resolve(resolves[host] ?? []);
    },
    isForbidden: options.isForbidden ?? (() => false),
    // Die geprüfte Adresse wird festgehalten; verbunden wird mit dem lokalen Testserver (Port 80 → HTTP, 443 → Echo).
    connect: (address, port) =>
      new Promise<Socket>((resolve, reject) => {
        connects.push({ address, port });
        const socket = connect({ host: "127.0.0.1", port: port === 80 ? httpPort : echoPort });
        socket.once("connect", () => {
          resolve(socket);
        });
        socket.once("error", reject);
      }),
    log: (decision) => decisions.push(decision),
  });
  const proxyPort = await listen(proxy);
  return { proxyPort, decisions, connects, lookups, upstreamHeaders };
}

function get(harness: Harness, url: string, headers: Record<string, string> = {}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port: harness.proxyPort, method: "GET", path: url, headers: { host: url.startsWith("/") ? "x" : new URL(url).host, ...headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => {
        resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") });
      });
    });
    req.on("error", reject);
    req.end();
  });
}

function tunnel(harness: Harness, target: string): Promise<{ status: number; body: string; echo?: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port: harness.proxyPort, method: "CONNECT", path: target });
    req.on("connect", (res, socket) => {
      if (res.statusCode !== 200) {
        resolve({ status: res.statusCode ?? 0, body: "" });
        socket.destroy();
        return;
      }
      socket.write("ping");
      socket.once("data", (data: Buffer) => {
        resolve({ status: 200, body: "", echo: data.toString("utf8") });
        socket.destroy();
      });
    });
    req.on("response", (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => {
        resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") });
      });
    });
    req.on("error", reject);
    req.end();
  });
}

let harness: Harness;

afterEach(() => {
  for (const server of servers.splice(0)) {
    server.close();
    if ("closeAllConnections" in server) {
      server.closeAllConnections();
    }
  }
});

describe("Egress-Proxy: erlaubte Ziele", () => {
  beforeEach(async () => {
    harness = await setup();
  });

  it("leitet http:// an einen erlaubten Host weiter und verbindet mit der geprüften Adresse", async () => {
    const result = await get(harness, "http://api.example.com/pfad?x=1", { "proxy-authorization": "Basic abc", "proxy-connection": "keep-alive" });
    expect(result).toEqual({ status: 200, body: "hallo /pfad?x=1" });
    expect(harness.connects).toEqual([{ address: "198.51.100.7", port: 80 }]);
    expect(harness.lookups).toEqual(["api.example.com"]); // einmal aufgelöst, keine zweite Auflösung beim Verbinden
    expect(harness.decisions).toMatchObject([{ event: "allow", method: "GET", host: "api.example.com", port: 80 }]);
    // Header, die nur dem Proxy gelten, gehen nicht an den Server.
    expect(harness.upstreamHeaders[0]).toMatchObject({ host: "api.example.com" });
    expect(harness.upstreamHeaders[0]?.["proxy-authorization"]).toBeUndefined();
    expect(harness.upstreamHeaders[0]?.["proxy-connection"]).toBeUndefined();
  });

  it("tunnelt CONNECT host:443 ohne den Inhalt zu lesen", async () => {
    harness.lookups.length = 0;
    const result = await tunnel(harness, "API.example.com:443");
    expect(result).toMatchObject({ status: 200, echo: "ping" });
    expect(harness.connects).toEqual([{ address: "198.51.100.7", port: 443 }]);
    expect(harness.decisions).toMatchObject([{ event: "allow", method: "CONNECT", host: "api.example.com", port: 443 }]);
  });
});

describe("Egress-Proxy: abgelehnte Ziele", () => {
  beforeEach(async () => {
    harness = await setup({ isForbidden: isForbiddenAddress, resolves: { "api.example.com": ["198.51.100.7"], "a.cdn.example.org": ["8.8.8.8"], "evil.example.com": ["1.2.3.4"], "rebind.example.org": ["10.0.0.5"] } });
  });

  it("antwortet für einen nicht erlaubten Host mit 403, deutschem Grund und Logzeile", async () => {
    const result = await get(harness, "http://evil.example.com/");
    expect(result.status).toBe(403);
    expect(result.body).toContain("evil.example.com");
    expect(result.body).toContain("nicht freigegeben");
    expect(harness.decisions).toMatchObject([{ event: "deny", host: "evil.example.com", reason: "not_allowed" }]);
    expect(harness.lookups).toEqual([]); // nicht erlaubte Namen werden gar nicht erst aufgelöst
    expect((await tunnel(harness, "evil.example.com:443")).status).toBe(403);
  });

  it("lehnt IP-Literale ab (Punktform, Dezimalform, IPv6, CONNECT)", async () => {
    for (const url of ["http://127.0.0.1/", "http://169.254.169.254/latest/meta-data/", "http://2130706433/", "http://0x7f.1/", "http://[::1]/", "http://[::ffff:10.0.0.1]/"]) {
      expect((await get(harness, url)).status, url).toBe(403);
    }
    for (const target of ["10.0.0.1:443", "169.254.169.254:443", "[::1]:443", "[fd00::1]:443"]) {
      expect((await tunnel(harness, target)).status, target).toBe(403);
    }
    expect(harness.decisions.every((decision) => decision.event === "deny" && decision.reason === "ip_literal")).toBe(true);
    expect(harness.connects).toEqual([]);
  });

  it("lehnt einen erlaubten Namen ab, der auf eine interne Adresse zeigt (DNS-Rebinding)", async () => {
    harness = await setup({ allow: ["rebind.example.org"], isForbidden: isForbiddenAddress, resolves: { "rebind.example.org": ["10.0.0.5"] } });
    const result = await get(harness, "http://rebind.example.org/");
    expect(result.status).toBe(403);
    expect(result.body).toContain("interne Adresse");
    expect(harness.connects).toEqual([]);
    expect(harness.decisions).toMatchObject([{ event: "deny", reason: "private_address" }]);
  });

  it("lehnt ab, wenn nur eine von mehreren Adressen intern ist", async () => {
    harness = await setup({ allow: ["mixed.example.org"], isForbidden: isForbiddenAddress, resolves: { "mixed.example.org": ["8.8.8.8", "169.254.169.254"] } });
    expect((await tunnel(harness, "mixed.example.org:443")).status).toBe(403);
    expect(harness.connects).toEqual([]);
  });

  it("lässt nur Port 80 (http) und 443 (CONNECT) zu", async () => {
    expect((await get(harness, "http://api.example.com:8080/")).status).toBe(403);
    expect((await get(harness, "https://api.example.com/")).status).toBe(403);
    expect((await tunnel(harness, "api.example.com:22")).status).toBe(403);
    expect((await tunnel(harness, "api.example.com:80")).status).toBe(403);
    expect(harness.decisions.every((decision) => decision.reason === "bad_port")).toBe(true);
  });

  it("antwortet auf Anfragen ohne absolute Adresse mit 400 und auf unbekannte Namen mit 403", async () => {
    expect((await get(harness, "/nur-pfad")).status).toBe(400);
    harness = await setup({ allow: ["nodns.example.org"], resolves: {} });
    expect((await get(harness, "http://nodns.example.org/")).status).toBe(403);
    expect(harness.decisions).toMatchObject([{ event: "deny", reason: "dns_failed" }]);
  });

  it("erlaubt *.suffix für Subdomains, nicht für den Suffix", async () => {
    expect((await tunnel(harness, "a.cdn.example.org:443")).status).toBe(200);
    expect((await tunnel(harness, "cdn.example.org:443")).status).toBe(403);
  });
});

describe("parseConnectTarget", () => {
  it("zerlegt Host und Port", () => {
    expect(parseConnectTarget("Example.com.:443")).toEqual({ host: "example.com", port: 443 });
    expect(parseConnectTarget("[::1]:443")).toEqual({ host: "::1", port: 443 });
    expect(parseConnectTarget("example.com")).toBeUndefined();
    expect(parseConnectTarget("a:b:443")).toBeUndefined();
  });
});
