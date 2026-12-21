import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { mcpConnector, parseEnvLines, readMcp } from "../src/connectors/mcp.js";
import type { ConnectorDocument } from "@orca/protocol";
import { collect, context } from "./helpers.js";

async function connected(): Promise<Client> {
  const server = new McpServer({ name: "fixture", version: "1.0.0" });
  server.registerResource("handbook", "doc://handbook", { title: "Team handbook", mimeType: "text/markdown", description: "How we work" }, (uri) => ({ contents: [{ uri: uri.href, mimeType: "text/markdown", text: "# Handbook\nWe review every change." }] }));
  server.registerResource("empty", "doc://empty", {}, (uri) => ({ contents: [{ uri: uri.href, text: "   " }] }));
  server.registerResource("faq", new ResourceTemplate("doc://faq/{n}", { list: () => ({ resources: [{ uri: "doc://faq/1", name: "FAQ 1" }, { uri: "doc://faq/2", name: "FAQ 2" }] }) }), {}, (uri) => ({ contents: [{ uri: uri.href, text: `Answer for ${uri.href}` }] }));
  server.registerTool("search", { description: "search", inputSchema: { query: z.string() } }, ({ query }) => ({ content: [{ type: "text", text: `Result for ${query}` }] }));
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(clientTransport);
  return client;
}

async function drain(generator: AsyncGenerator<ConnectorDocument, { cursor: string | null; complete: boolean }>): Promise<{ documents: ConnectorDocument[]; complete: boolean }> {
  const documents: ConnectorDocument[] = [];
  for (;;) {
    const next = await generator.next();
    if (next.done === true) {
      return { documents, complete: next.value.complete };
    }
    documents.push(next.value);
  }
}

describe("mcp connector", () => {
  it("lists and reads resources, skipping empty ones", async () => {
    const client = await connected();
    const result = await drain(readMcp(client, { limit: 100, searchTool: undefined, queries: [] }));
    expect(result.documents.map((document) => document.externalId)).toEqual(["doc://handbook", "doc://faq/1", "doc://faq/2"]);
    const handbook = result.documents[0];
    expect(handbook?.title).toBe("Team handbook");
    expect(handbook?.content).toContain("We review every change.");
    expect(handbook?.metadata.extra["description"]).toBe("How we work");
    expect(result.complete).toBe(true);
  });

  it("stops at the limit and runs the optional search tool for each query", async () => {
    const client = await connected();
    const limited = await drain(readMcp(client, { limit: 2, searchTool: undefined, queries: [] }));
    expect(limited.documents.length).toBe(2);
    expect(limited.complete).toBe(false);
    const searched = await drain(readMcp(await connected(), { limit: 100, searchTool: "search", queries: ["onboarding", "deploys"] }));
    const hits = searched.documents.filter((document) => document.externalId.startsWith("search:"));
    expect(hits.map((document) => document.title)).toEqual(["Search: onboarding", "Search: deploys"]);
    expect(hits[0]?.content).toBe("Result for onboarding");
  });

  it("validates the settings of a real run before connecting", async () => {
    await expect(collect(mcpConnector, context({ settings: { transport: "http" } }))).rejects.toThrow(/Server address/);
    await expect(collect(mcpConnector, context({ settings: { transport: "stdio" } }))).rejects.toThrow(/Command/);
  });

  it("parses KEY=VALUE lines", () => {
    expect(parseEnvLines("A=1\nbad line\n=x\nB_2 = two words \n")).toEqual({ A: "1", B_2: "two words" });
  });
});
