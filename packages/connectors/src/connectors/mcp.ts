import { createHash } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { ConnectorDocument, ConnectorManifest } from "@orca/protocol";
import { z } from "zod";
import { listOf, OptionalText, parseSettings, takeLimit } from "../settings.js";
import { type Connector, type ConnectorContext, ConnectorError, type RunSummary } from "../types.js";

export const mcpManifest: ConnectorManifest = {
  id: "mcp",
  name: "MCP server",
  version: "1.0.0",
  description: "Any MCP server, by stdio command or HTTP URL: its resources are listed and read as documents; an optional search tool is called with the given queries.",
  capabilities: ["list", "fetch"],
  webhook: false,
  network: { hostFields: ["url"], hosts: [] },
  settings: [
    { key: "transport", label: "Connection", kind: "select", secret: false, required: true, default: "http", options: [{ value: "http", label: "HTTP (streamable)" }, { value: "stdio", label: "Command (stdio)" }] },
    { key: "url", label: "Server address", kind: "url", secret: false, required: false, placeholder: "https://mcp.example.com/mcp" },
    { key: "authorization", label: "Authorization header", kind: "text", secret: true, required: false, placeholder: "Bearer …", description: "Sent as the Authorization header of every request." },
    { key: "command", label: "Command", kind: "text", secret: false, required: false, placeholder: "npx", description: "Started in the connector container; it needs a network that lets it install and reach its sources (see the source's network setting)." },
    { key: "args", label: "Arguments", kind: "textarea", secret: false, required: false, placeholder: "-y\n@modelcontextprotocol/server-everything", description: "One argument per line." },
    { key: "env", label: "Environment variables", kind: "textarea", secret: true, required: false, placeholder: "API_KEY=…", description: "One KEY=VALUE per line, for the command." },
    { key: "searchTool", label: "Search tool (optional)", kind: "text", secret: false, required: false, placeholder: "search", description: "Name of a tool that takes a `query` and returns text; its answers become documents." },
    { key: "searchQueries", label: "Search queries", kind: "textarea", secret: false, required: false, description: "One query per line; each is sent to the search tool." },
  ],
};

const Settings = z.object({
  transport: z.enum(["http", "stdio"]).default("http"),
  url: OptionalText,
  authorization: OptionalText,
  command: OptionalText,
  args: z.string().optional(),
  env: z.string().optional(),
  searchTool: OptionalText,
  searchQueries: z.string().optional(),
});
const LABELS = { transport: "Connection", url: "Server address", authorization: "Authorization header", command: "Command", args: "Arguments", env: "Environment variables", searchTool: "Search tool", searchQueries: "Search queries" };

const MAX_PAGES = 50;

/** `KEY=VALUE` lines to an environment record; lines without `=` are ignored. */
export function parseEnvLines(text: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  for (const line of (text ?? "").split(/\r?\n/)) {
    const separator = line.indexOf("=");
    const key = line.slice(0, separator).trim();
    if (separator > 0 && /^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      result[key] = line.slice(separator + 1).trim();
    }
  }
  return result;
}

/** Lists and reads the resources of a connected MCP client (and runs the search tool); exported for tests with an in-process server. */
export async function* readMcp(client: Pick<Client, "listResources" | "readResource" | "callTool">, options: { limit: number; searchTool: string | undefined; queries: readonly string[] }): AsyncGenerator<ConnectorDocument, RunSummary> {
  let delivered = 0;
  let cursor: string | undefined;
  let truncated = false;
  try {
    for (let page = 0; page < MAX_PAGES && delivered < options.limit; page += 1) {
      const listing = await client.listResources(cursor === undefined ? {} : { cursor });
      for (const resource of listing.resources) {
        if (delivered >= options.limit) {
          truncated = true;
          break;
        }
        const contents = await client.readResource({ uri: resource.uri });
        const text = contents.contents.flatMap((part) => ("text" in part && typeof part.text === "string" ? [part.text] : [])).join("\n\n");
        if (text.trim() === "") {
          continue;
        }
        const mime = contents.contents.find((part) => part.mimeType !== undefined)?.mimeType ?? resource.mimeType ?? "text/plain";
        yield {
          externalId: resource.uri,
          title: (resource.title ?? resource.name).slice(0, 500),
          url: /^https?:\/\//.test(resource.uri) ? resource.uri : null,
          updatedAt: null,
          mime: mime.slice(0, 100),
          content: text.slice(0, 399_000),
          metadata: { links: [], labels: [], requirementHint: false, extra: resource.description === undefined ? {} : { description: resource.description.slice(0, 2000) } },
          deleted: false,
        };
        delivered += 1;
      }
      cursor = listing.nextCursor;
      if (cursor === undefined) {
        break;
      }
      truncated = truncated || delivered >= options.limit;
    }
  } catch (error: unknown) {
    // A server without resources answers "method not found": that is fine when only the search tool is used.
    if (options.searchTool === undefined || !/method not found|not supported/i.test(error instanceof Error ? error.message : "")) {
      throw error;
    }
  }
  if (options.searchTool !== undefined) {
    for (const query of options.queries) {
      if (delivered >= options.limit) {
        truncated = true;
        break;
      }
      const result = await client.callTool({ name: options.searchTool, arguments: { query } });
      const parsed = z.object({ content: z.array(z.object({ type: z.string(), text: z.string().optional() })).default([]), isError: z.boolean().optional() }).safeParse(result);
      const text = parsed.success ? parsed.data.content.flatMap((part) => (part.type === "text" && part.text !== undefined ? [part.text] : [])).join("\n\n") : "";
      if (parsed.success && parsed.data.isError === true) {
        throw new ConnectorError(`The search tool failed for "${query}": ${text.slice(0, 300)}`);
      }
      if (text.trim() === "") {
        continue;
      }
      yield {
        externalId: `search:${createHash("sha256").update(query).digest("hex").slice(0, 16)}`,
        title: `Search: ${query}`.slice(0, 500),
        url: null,
        updatedAt: null,
        mime: "text/markdown",
        content: text.slice(0, 399_000),
        metadata: { links: [], labels: [], requirementHint: false, extra: { query: query.slice(0, 500), tool: options.searchTool } },
        deleted: false,
      };
      delivered += 1;
    }
  }
  return { cursor: null, complete: !truncated };
}

function transportFor(ctx: ConnectorContext, settings: z.output<typeof Settings>): Transport {
  if (settings.transport === "stdio") {
    if (settings.command === undefined) {
      throw new ConnectorError('Please give a "Command".');
    }
    return new StdioClientTransport({ command: settings.command, args: (settings.args ?? "").split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== ""), env: { ...getDefaultEnvironment(), ...parseEnvLines(settings.env) }, stderr: "ignore" });
  }
  if (settings.url === undefined || !URL.canParse(settings.url)) {
    throw new ConnectorError('Please give a valid "Server address".');
  }
  return new StreamableHTTPClientTransport(new URL(settings.url), {
    fetch: ctx.fetch,
    ...(settings.authorization === undefined ? {} : { requestInit: { headers: { authorization: settings.authorization } } }),
  });
}

export const mcpConnector: Connector = {
  manifest: mcpManifest,

  async *run(ctx: ConnectorContext): AsyncGenerator<ConnectorDocument, RunSummary> {
    const settings = parseSettings(ctx, Settings, LABELS);
    const client = new Client({ name: "hello-orca-connector", version: "1.0.0" });
    try {
      await client.connect(transportFor(ctx, settings));
    } catch (error: unknown) {
      throw new ConnectorError(`The MCP server could not be reached: ${error instanceof Error ? error.message : String(error)}`);
    }
    try {
      return yield* readMcp(client, { limit: takeLimit(ctx), searchTool: settings.searchTool, queries: listOf(settings.searchQueries) });
    } finally {
      await client.close().catch(() => undefined);
    }
  },
};
