import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeHost } from "./fake-host.js";

// The real process as Claude starts it via `--mcp-config`: `node dist/index.js` with ORCA_MCP_SOCKET.
const ENTRY = join(dirname(fileURLToPath(import.meta.url)), "..", "dist", "index.js");

describe("Runner MCP as a process (stdio)", () => {
  let host: FakeHost;
  let client: Client | undefined;

  beforeEach(async () => {
    host = await FakeHost.start();
  });

  afterEach(async () => {
    await client?.close();
    client = undefined;
    await host.stop();
  });

  it("starts over stdio, lists the tools and passes post_message on to the host over the socket", async () => {
    if (!existsSync(ENTRY)) {
      throw new Error("dist/index.js is missing: run pnpm build first");
    }
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [ENTRY],
      env: { ORCA_MCP_SOCKET: host.socketPath },
      stderr: "pipe",
    });
    client = new Client({ name: "claude-test", version: "0.0.0" });
    await client.connect(transport);

    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual(["post_message", "post_image", "ask_human", "read_messages", "knowledge_search", "knowledge_get", "knowledge_related", "knowledge_insights", "knowledge_rules", "knowledge_propose", "knowledge_link", "knowledge_documents", "knowledge_document_read", "knowledge_flag", "request_job", "report_blocked", "propose_plan", "retry_job", "release_job", "close_job", "close_plan", "continue_work", "save_schedule", "delete_schedule", "list_pull_requests", "close_pull_request", "merge_change_set", "board_read", "board_view", "board_edit", "board_create", "list_files", "read_file", "write_file", "delete_file", "list_references", "read_reference", "record_reference", "request_review"]);

    const pending = client.callTool({ name: "post_message", arguments: { text: "Hello from the runner" } });
    const incoming = await host.nextRequest();
    expect(incoming.request.call).toEqual({ tool: "post_message", input: { text: "Hello from the runner" } });
    incoming.respond({ ok: true, result: { tool: "post_message", messageId: "6c1a8b1f-9a1f-4d64-9a7e-2e3f4a5b6c7d" } });
    const result = await pending;
    expect(result.content).toEqual([{ type: "text", text: "Message saved (ID 6c1a8b1f-9a1f-4d64-9a7e-2e3f4a5b6c7d)." }]);
  });
});
