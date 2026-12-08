import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeHost } from "./fake-host.js";

// Der echte Prozess, wie Claude ihn über `--mcp-config` startet: `node dist/index.js` mit ORCA_MCP_SOCKET.
const ENTRY = join(dirname(fileURLToPath(import.meta.url)), "..", "dist", "index.js");

describe("Runner-MCP als Prozess (stdio)", () => {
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

  it("startet über stdio, listet die Werkzeuge und reicht post_message über den Socket an den Host weiter", async () => {
    if (!existsSync(ENTRY)) {
      throw new Error("dist/index.js fehlt: zuerst pnpm build ausführen");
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
    expect(tools.map((tool) => tool.name)).toEqual(["post_message", "post_image", "ask_human", "read_messages", "request_job", "propose_plan", "retry_job", "release_job", "close_job", "close_plan", "merge_change_set", "board_read", "board_view", "board_edit", "list_files", "read_file", "write_file"]);

    const pending = client.callTool({ name: "post_message", arguments: { text: "Hallo aus dem Runner" } });
    const incoming = await host.nextRequest();
    expect(incoming.request.call).toEqual({ tool: "post_message", input: { text: "Hallo aus dem Runner" } });
    incoming.respond({ ok: true, result: { tool: "post_message", messageId: "6c1a8b1f-9a1f-4d64-9a7e-2e3f4a5b6c7d" } });
    const result = await pending;
    expect(result.content).toEqual([{ type: "text", text: "Nachricht gespeichert (ID 6c1a8b1f-9a1f-4d64-9a7e-2e3f4a5b6c7d)." }]);
  });
});
