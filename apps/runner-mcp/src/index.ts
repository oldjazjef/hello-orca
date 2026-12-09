#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createRunnerMcpServer, parseToolGroups } from "./server.js";
import { AgentSocketClient } from "./socket-client.js";

// Einstiegspunkt: Claude startet diesen Prozess über `--mcp-config` (siehe orca-host). Der Socket des Jobs kommt aus
// ORCA_MCP_SOCKET, der Bereitstellungsordner der Ablage aus ORCA_MCP_FILES_DIR. stdout gehört dem MCP-Protokoll; Meldungen gehen nach stderr.
const socketPath = process.env["ORCA_MCP_SOCKET"];
if (socketPath === undefined || socketPath.trim() === "") {
  process.stderr.write("orca-runner-mcp: ORCA_MCP_SOCKET ist nicht gesetzt.\n");
  process.exit(2);
}

const client = new AgentSocketClient(socketPath);
const filesDir = process.env["ORCA_MCP_FILES_DIR"];
const server = createRunnerMcpServer(client, { groups: parseToolGroups(process.env["ORCA_MCP_GROUPS"]), filesDir: filesDir === undefined || filesDir.trim() === "" ? undefined : filesDir });
await server.connect(new StdioServerTransport());
