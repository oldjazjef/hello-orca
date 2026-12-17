import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { networkInterfaces, homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isForbiddenAddress } from "../../egress-proxy/src/address.js";
import { createProxy } from "../../egress-proxy/src/proxy.js";
import { BROWSER_MCP_COMMAND, browserMcpArgs } from "../../host/src/job-plan.js";

// The runner's built-in browser (real Playwright MCP + Chromium headless shell) behind the real egress proxy: an agent's own
// dev server on the runner's loopback must be reachable and screenshot-able, while everything else the proxy refuses
// (hosts that are not allowed, IP addresses outside loopback) stays blocked. Skipped when no Chromium headless shell is installed
// (`pnpm --filter @orca/e2e exec playwright-mcp install-browser --only-shell chromium`, or set ORCA_E2E_BROWSER).

function findBrowser(): string | undefined {
  const fromEnv = process.env["ORCA_E2E_BROWSER"];
  if (fromEnv !== undefined && existsSync(fromEnv)) {
    return fromEnv;
  }
  const roots = [process.env["PLAYWRIGHT_BROWSERS_PATH"], "/opt/pw-browsers", join(homedir(), ".cache", "ms-playwright")].filter((root): root is string => root !== undefined && existsSync(root));
  for (const root of roots) {
    for (const entry of readdirSync(root).filter((name) => name.startsWith("chromium_headless_shell"))) {
      const candidate = join(root, entry, "chrome-headless-shell-linux64", "chrome-headless-shell");
      if (existsSync(candidate)) {
        return candidate;
      }
    }
  }
  return undefined;
}

const browser = findBrowser();

const RpcMessage = z.object({ id: z.number().optional(), result: z.unknown().optional(), error: z.unknown().optional() });
const ToolResult = z.object({ content: z.array(z.object({ type: z.string(), text: z.string().optional() })).default([]) });

/** Minimal MCP client over stdio (newline-delimited JSON-RPC). */
class McpClient {
  private nextId = 1;
  private buffer = "";
  private readonly pending = new Map<number, (value: unknown) => void>();

  constructor(private readonly child: ChildProcessWithoutNullStreams) {
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      this.buffer += chunk;
      for (let newline = this.buffer.indexOf("\n"); newline >= 0; newline = this.buffer.indexOf("\n")) {
        const line = this.buffer.slice(0, newline).trim();
        this.buffer = this.buffer.slice(newline + 1);
        if (line === "") {
          continue;
        }
        const message = RpcMessage.parse(JSON.parse(line));
        if (message.id !== undefined) {
          this.pending.get(message.id)?.(message.result ?? message.error);
        }
      }
    });
  }

  request(method: string, params: unknown): Promise<unknown> {
    const id = this.nextId++;
    return new Promise((resolve) => {
      this.pending.set(id, resolve);
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  }

  notify(method: string): void {
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method })}\n`);
  }

  async tool(name: string, args: Record<string, unknown>): Promise<string> {
    const result = ToolResult.parse(await this.request("tools/call", { name, arguments: args }));
    return result.content.map((part) => part.text ?? "").join("\n");
  }
}

function listen(server: Server, host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    server.listen(0, host, () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        reject(new Error("no TCP address"));
        return;
      }
      resolve(address.port);
    });
  });
}

describe.skipIf(browser === undefined)("runner browser: dev server on loopback behind the egress proxy", () => {
  const outputDir = mkdtempSync(join(tmpdir(), "orca-browser-e2e-"));
  const page = createServer((_request, response) => {
    response.setHeader("content-type", "text/html");
    response.end("<!doctype html><title>Dev server</title><h1>Hello from the runner</h1>");
  });
  const proxy = createProxy({
    allow: [],
    lookup: () => Promise.resolve([]),
    isForbidden: isForbiddenAddress,
    connect: () => Promise.reject(new Error("not reachable")),
    log: () => undefined,
  });
  let child: ChildProcessWithoutNullStreams;
  let client: McpClient;
  let pagePort = 0;

  beforeAll(async () => {
    pagePort = await listen(page, "0.0.0.0");
    const proxyPort = await listen(proxy, "127.0.0.1");
    // The real argument list of the runner, only with this machine's browser and a scratch output folder.
    const args = browserMcpArgs(1, `http://127.0.0.1:${String(proxyPort)}`).map((arg, index, all) => {
      if (all[index - 1] === "--executable-path") {
        return browser ?? arg;
      }
      return all[index - 1] === "--output-dir" ? outputDir : arg;
    });
    const binary = join(import.meta.dirname, "..", "node_modules", ".bin", BROWSER_MCP_COMMAND);
    child = spawn(binary, args, { stdio: ["pipe", "pipe", "pipe"] });
    client = new McpClient(child);
    await client.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "orca-e2e", version: "0" } });
    client.notify("notifications/initialized");
  });

  afterAll(() => {
    child.kill();
    page.close();
    proxy.close();
    rmSync(outputDir, { recursive: true, force: true });
  });

  it("opens and screenshots a server on localhost and on 127.0.0.1", async () => {
    for (const host of ["localhost", "127.0.0.1"]) {
      const text = await client.tool("browser_navigate", { url: `http://${host}:${String(pagePort)}/` });
      expect(text, host).toContain("Page Title: Dev server");
    }
    await client.tool("browser_take_screenshot", { type: "png" });
    const shots = readdirSync(outputDir).filter((name) => name.endsWith(".png"));
    expect(shots.length).toBeGreaterThan(0);
    expect(statSync(join(outputDir, shots[0] ?? "")).size).toBeGreaterThan(1000);
  });

  it("still blocks other addresses: a non-loopback IP of the machine, and hosts that are not allowed", async () => {
    const lan = Object.values(networkInterfaces())
      .flat()
      .find((entry) => entry?.family === "IPv4" && !entry.internal)?.address;
    if (lan !== undefined) {
      const text = await client.tool("browser_navigate", { url: `http://${lan}:${String(pagePort)}/` });
      expect(text).not.toContain("Page Title: Dev server");
    }
    const outside = await client.tool("browser_navigate", { url: "http://example.com/" });
    expect(outside).not.toContain("Example Domain");
  });
});
