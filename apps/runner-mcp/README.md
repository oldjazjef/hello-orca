# @orca/runner-mcp

The hello-orca MCP server in the runner container: it provides Claude Code with the tools an agent uses to write to the hello-orca chat, ask a human, and read the chat history (FR-MCP-01 to 05). The server speaks MCP over **stdio** and forwards every tool call over a **Unix socket** to the host; the host passes it on to the server. Node 22, ESM, TypeScript strict, Zod for all messages.

Not included (still open): `report_artifact` (FR-MCP-06). The Coordinator tools `request_job` and `propose_plan` (step 7c) are included.

## Tools

| Tool | Input | Result |
|---|---|---|
| `post_message` | `text` | Message in the job's thread (progress, results) |
| `ask_human` | `question`, optional `mention`, `options` (2–4 × `label`, `description`), `recommended` | asks the question in the thread and in the main chat and waits until a human answers in either place (choose an option and/or write freely); the answer comes back as the result |
| `read_messages` | `scope` (`thread` or `main`), optional `limit` (default 20, at most 100), `before` (cursor for older pages), `mentionsMe` (only mentions of the agent) | Messages and `nextCursor` |
| `post_image` | `path` (absolute or relative to the working directory), optional `caption` | shows an image (PNG, JPEG, GIF, WebP, at most 4 MB) in the thread; the type is detected from the magic bytes, other files are rejected |
| `request_job` | `target` (handle without @), `instruction`, optional `repositories` (aliases), `dependsOnCurrent` (default `false`) | issues a task to another team or agent of the project; result with job number and ID (FR-MCP-04) |
| `propose_plan` | `summary`, `tasks` (each `key`, `target`, `instruction`, optional `repositories` and `dependsOn`) | submits a plan with subtasks and dependencies; cycles and duplicate keys are rejected (FR-KOOR-03) |
| `list_files` | optional `prefix` (e.g. `drafts/`) | Files in the project's Files area (path, size, type, who wrote last) |
| `read_file` | `path`, optional `target` (target in the container, default `/tmp/orca-ablage/<path>`) | fetches a file from Files into the container |
| `write_file` | `path` (path in Files), `source` (file in the container, absolute or relative to the working directory) | stores the file in Files; an existing path is replaced |

Claude sees the tools as `mcp__orca__post_message`, `mcp__orca__post_image`, `mcp__orca__ask_human`, `mcp__orca__read_messages`, `mcp__orca__request_job`, `mcp__orca__propose_plan`, `mcp__orca__list_files`, `mcp__orca__read_file`, and `mcp__orca__write_file`. The host allows exactly these tools via `--allowedTools` and starts the server with `--strict-mcp-config`, so no further MCP servers are added.

Errors of the server or rejections by hello-orca come back to Claude as a tool result with `isError` and a message, for example "The hello-orca host is unreachable. The tool call was not executed.", or, for a second open question in the same job, a message that a question is already waiting for an answer. The server checks `request_job` and `propose_plan`: only the Coordinator may submit a plan, and a job may issue at most 10 tasks (depth at most 3); violations come back as a message.

### Files

Files is a shared file store per project on the hello-orca server: all agents of the project (also on different hosts) and the humans ("Files" tab in the project) see the same files. The bytes do not go through the socket. The MCP server copies the file into the staging folder `ORCA_MCP_FILES_DIR` (`/orca/files`, a separate bind mount of the host per runner) and sends only the random name over the socket. The host uploads it via HTTP with its host token (`PUT /api/host/jobs/:jobId/files/content?path=...`) or, for a read file, places it there; the MCP server copies it to the target. The host opens staged files without following symlinks. Runners started before this version do not have the mount; the tools then report that the runner must be restarted.

## Start

The host sets the environment variable `ORCA_MCP_SOCKET` to the job's socket in the container (`/orca/jobs/<random>/agent.sock`) and `ORCA_MCP_FILES_DIR` to Files' staging folder, and starts the server via the `mcp.json` it wrote:

```bash
ORCA_MCP_SOCKET=/orca/jobs/<token>/agent.sock node /opt/orca/runner-mcp/dist/index.js
```

If `ORCA_MCP_SOCKET` is missing, the process exits with code 2 and a message on stderr. stdout belongs exclusively to the MCP protocol; messages go to stderr.

The image builds the server in the build stage of `images/runner/Dockerfile` (`pnpm deploy --prod` to `/opt/orca/runner-mcp`). The path to it is in `apps/host/src/job-plan.ts` (`ORCA_MCP_ENTRY`).

## Socket protocol

The socket accepts JSON lines. The client sends `AgentSocketRequest` (`requestId`, `call{tool, input}`) and gets an `AgentSocketResponse` (`requestId`, `outcome`) with the same `requestId` back. The schemas are in `packages/protocol/src/agent.ts`. The client generates the `requestId` anew for each call. If the host resends an open request (e.g. after a connection drop between host and server), the server uses the stored result, so nothing appears twice in the chat.

If the connection to the host drops before a response arrives, the client reports an error. There is no timeout timer in the client: if a call is waiting for a human's answer, the waiting is bounded by the passage of time (the server's watchdog) and the CLI's tool time limit `MCP_TOOL_TIMEOUT` (one hour, see `apps/host`).

## Checks

| Script | Description |
|---|---|
| `build` | builds `@orca/protocol` and compiles to `dist/` |
| `typecheck`, `lint` | `tsc --noEmit`, ESLint (`strictTypeChecked`) |
| `test` | builds first (the stdio test starts `dist/index.js`) and runs Vitest: socket client against a fake host, tools and schemas over an in-memory transport, start over stdio with the MCP SDK client library |

## Layout

```
src/
├── index.ts          Entry point (shebang, check ORCA_MCP_SOCKET, stdio)
├── server.ts         MCP server: the tools, schemas, conversion of results
└── socket-client.ts  Unix socket: JSON lines, matching by requestId, error messages
test/
├── fake-host.ts      Fake host on a Unix socket for the tests
├── socket-client.test.ts
├── server.test.ts
└── stdio.test.ts
```
