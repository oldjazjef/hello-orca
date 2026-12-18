#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createRunnerMcpServer, parseToolGroups } from "./server.js";
import { AgentSocketClient } from "./socket-client.js";

// Entry point: Claude starts this process via `--mcp-config` (see orca-host). The job's socket comes from
// ORCA_MCP_SOCKET, the Files staging folder from ORCA_MCP_FILES_DIR. stdout belongs to the MCP protocol; messages go to stderr.
const socketPath = process.env["ORCA_MCP_SOCKET"];
if (socketPath === undefined || socketPath.trim() === "") {
  process.stderr.write("orca-runner-mcp: ORCA_MCP_SOCKET is not set.\n");
  process.exit(2);
}

const client = new AgentSocketClient(socketPath);
const filesDir = process.env["ORCA_MCP_FILES_DIR"];
const jobNumber = Number.parseInt(process.env["ORCA_MCP_JOB"] ?? "", 10);
const server = createRunnerMcpServer(client, {
  groups: parseToolGroups(process.env["ORCA_MCP_GROUPS"]),
  filesDir: filesDir === undefined || filesDir.trim() === "" ? undefined : filesDir,
  jobNumber: Number.isSafeInteger(jobNumber) && jobNumber > 0 ? jobNumber : undefined,
});
await server.connect(new StdioServerTransport());
