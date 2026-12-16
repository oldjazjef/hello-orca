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

/** Starts upstream (HTTP and TCP echo) and the proxy; DNS and connection are replaced, the address check is optionally real. */
async function setup(options: { allow?: string[]; resolves?: Record<string, string[]>; isForbidden?: ProxyDeps["isForbidden"] } = {}): Promise<Harness> {
  const upstreamHeaders: IncomingHttpHeaders[] = [];
  const http = createServer((req, res) => {
    upstreamHeaders.push(req.headers);
    res.writeHead(200, { "content-type": "text/plain", "proxy-authenticate": "x" });
    res.end(`hello ${req.url ?? ""}`);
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
    // The checked address is recorded; the connection goes to the local test server (port 80 → HTTP, 443 → echo).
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

describe("Egress proxy: allowed targets", () => {
  beforeEach(async () => {
    harness = await setup();
  });

  it("forwards http:// to an allowed host and connects to the checked address", async () => {
    const result = await get(harness, "http://api.example.com/path?x=1", { "proxy-authorization": "Basic abc", "proxy-connection": "keep-alive" });
    expect(result).toEqual({ status: 200, body: "hello /path?x=1" });
    expect(harness.connects).toEqual([{ address: "198.51.100.7", port: 80 }]);
    expect(harness.lookups).toEqual(["api.example.com"]); // resolved once, no second resolution on connecting
    expect(harness.decisions).toMatchObject([{ event: "allow", method: "GET", host: "api.example.com", port: 80 }]);
    // Headers that apply only to the proxy do not go to the server.
    expect(harness.upstreamHeaders[0]).toMatchObject({ host: "api.example.com" });
    expect(harness.upstreamHeaders[0]?.["proxy-authorization"]).toBeUndefined();
    expect(harness.upstreamHeaders[0]?.["proxy-connection"]).toBeUndefined();
  });

  it("tunnels CONNECT host:443 without reading the content", async () => {
    harness.lookups.length = 0;
    const result = await tunnel(harness, "API.example.com:443");
    expect(result).toMatchObject({ status: 200, echo: "ping" });
    expect(harness.connects).toEqual([{ address: "198.51.100.7", port: 443 }]);
    expect(harness.decisions).toMatchObject([{ event: "allow", method: "CONNECT", host: "api.example.com", port: 443 }]);
  });
});

describe("Egress proxy: rejected targets", () => {
  beforeEach(async () => {
    harness = await setup({ isForbidden: isForbiddenAddress, resolves: { "api.example.com": ["198.51.100.7"], "a.cdn.example.org": ["8.8.8.8"], "evil.example.com": ["1.2.3.4"], "rebind.example.org": ["10.0.0.5"] } });
  });

  it("responds with 403, an English reason and a log line for a host that is not allowed", async () => {
    const result = await get(harness, "http://evil.example.com/");
    expect(result.status).toBe(403);
    expect(result.body).toContain("evil.example.com");
    expect(result.body).toContain("not approved");
    expect(harness.decisions).toMatchObject([{ event: "deny", host: "evil.example.com", reason: "not_allowed" }]);
    expect(harness.lookups).toEqual([]); // names that are not allowed are not even resolved
    expect((await tunnel(harness, "evil.example.com:443")).status).toBe(403);
  });

  it("rejects IP literals (dotted form, decimal form, IPv6, CONNECT)", async () => {
    for (const url of ["http://127.0.0.1/", "http://169.254.169.254/latest/meta-data/", "http://2130706433/", "http://0x7f.1/", "http://[::1]/", "http://[::ffff:10.0.0.1]/"]) {
      expect((await get(harness, url)).status, url).toBe(403);
    }
    for (const target of ["10.0.0.1:443", "169.254.169.254:443", "[::1]:443", "[fd00::1]:443"]) {
      expect((await tunnel(harness, target)).status, target).toBe(403);
    }
    expect(harness.decisions.every((decision) => decision.event === "deny" && decision.reason === "ip_literal")).toBe(true);
    expect(harness.connects).toEqual([]);
  });

  it("rejects an allowed name that points to an internal address (DNS rebinding)", async () => {
    harness = await setup({ allow: ["rebind.example.org"], isForbidden: isForbiddenAddress, resolves: { "rebind.example.org": ["10.0.0.5"] } });
    const result = await get(harness, "http://rebind.example.org/");
    expect(result.status).toBe(403);
    expect(result.body).toContain("internal address");
    expect(harness.connects).toEqual([]);
    expect(harness.decisions).toMatchObject([{ event: "deny", reason: "private_address" }]);
  });

  it("rejects if only one of several addresses is internal", async () => {
    harness = await setup({ allow: ["mixed.example.org"], isForbidden: isForbiddenAddress, resolves: { "mixed.example.org": ["8.8.8.8", "169.254.169.254"] } });
    expect((await tunnel(harness, "mixed.example.org:443")).status).toBe(403);
    expect(harness.connects).toEqual([]);
  });

  it("permits only port 80 (http) and 443 (CONNECT)", async () => {
    expect((await get(harness, "http://api.example.com:8080/")).status).toBe(403);
    expect((await get(harness, "https://api.example.com/")).status).toBe(403);
    expect((await tunnel(harness, "api.example.com:22")).status).toBe(403);
    expect((await tunnel(harness, "api.example.com:80")).status).toBe(403);
    expect(harness.decisions.every((decision) => decision.reason === "bad_port")).toBe(true);
  });

  it("responds with 400 to requests without an absolute address and with 403 to unknown names", async () => {
    expect((await get(harness, "/path-only")).status).toBe(400);
    harness = await setup({ allow: ["nodns.example.org"], resolves: {} });
    expect((await get(harness, "http://nodns.example.org/")).status).toBe(403);
    expect(harness.decisions).toMatchObject([{ event: "deny", reason: "dns_failed" }]);
  });

  it("allows *.suffix for subdomains, not for the suffix", async () => {
    expect((await tunnel(harness, "a.cdn.example.org:443")).status).toBe(200);
    expect((await tunnel(harness, "cdn.example.org:443")).status).toBe(403);
  });
});

describe("parseConnectTarget", () => {
  it("splits host and port", () => {
    expect(parseConnectTarget("Example.com.:443")).toEqual({ host: "example.com", port: 443 });
    expect(parseConnectTarget("[::1]:443")).toEqual({ host: "::1", port: 443 });
    expect(parseConnectTarget("example.com")).toBeUndefined();
    expect(parseConnectTarget("a:b:443")).toBeUndefined();
  });
});
