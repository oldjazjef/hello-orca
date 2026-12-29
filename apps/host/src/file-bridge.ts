import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { open, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  type AgentSocketOutcome,
  BOARD_REGION_HEADER,
  BOARD_SELECTOR_PARAM,
  type BoardEditInput,
  BoardListResponse,
  BoardOpsResponse,
  BoardRegion,
  BoardResponse,
  BoardSummary,
  type BoardViewInput,
  HOST_ID_HEADER,
  type ProjectFile,
  ProjectFile as ProjectFileSchema,
  ProjectFileListResponse,
  UPLOAD_HEADER,
} from "@orca/protocol";
import { z } from "zod";
import type { HostToolCall } from "./agent-relay.js";

/** Folder in the runner container in which the MCP server and host stage Files files (own bind mount per runner). */
export const CONTAINER_FILES_DIR = "/orca/files";

export interface FileBridgeOptions {
  readonly serverUrl: string;
  readonly hostId: string;
  readonly hostToken: string;
  /** Replaceable for tests. */
  readonly fetch?: typeof fetch;
}

/** Error response of the server (Nest), e.g. `{ message, issues: [{ path, message }] }`. */
const ErrorBody = z.object({
  message: z.string().min(1),
  issues: z.array(z.object({ message: z.string() })).optional(),
});

/** An error whose message Claude should see as the tool's response. */
class FileToolError extends Error {}

/**
 * Executes the Files tools (`list_files`, `read_file`, `write_file`, `delete_file`) for a job: over HTTP against the server,
 * with the host token. The bytes are in the runner's staging folder (`stagingDir`, `/orca/files`
 * in the container); they never go through the job socket or the WebSocket.
 *
 * The container can create arbitrary entries in its staging folder. The host therefore opens a staged
 * file only without following symlinks and only if it is a regular file; it creates new files exclusively under a
 * random name. The folder itself is a mount point in the container and cannot be replaced there.
 */
export class FileBridge {
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: FileBridgeOptions) {
    this.fetchImpl = options.fetch ?? fetch;
  }

  /** Executes a call; errors come as `ok: false` with an English message, never as an exception. */
  async handle(jobId: string, stagingDir: string, call: HostToolCall): Promise<AgentSocketOutcome> {
    try {
      switch (call.tool) {
        case "board_read": {
          const query = call.input.board === undefined ? "" : `?${new URLSearchParams({ [BOARD_SELECTOR_PARAM]: call.input.board }).toString()}`;
          const response = await this.request(jobId, query, "GET", {}, undefined, "board");
          const board = BoardResponse.parse(await response.json());
          const list = await this.request(jobId, "/list", "GET", {}, undefined, "board");
          return { ok: true, result: { tool: "board_read", board, boards: BoardListResponse.parse(await list.json()).boards } };
        }
        case "board_edit":
          return { ok: true, result: { tool: "board_edit", result: await this.editBoard(jobId, call.input) } };
        case "board_create": {
          const body = new TextEncoder().encode(JSON.stringify(call.input));
          const response = await this.request(jobId, "/boards", "POST", { "content-type": "application/json" }, body, "board");
          const board = BoardSummary.parse(await response.json());
          const list = await this.request(jobId, "/list", "GET", {}, undefined, "board");
          return { ok: true, result: { tool: "board_create", board, boards: BoardListResponse.parse(await list.json()).boards } };
        }
        case "board_view":
          return { ok: true, result: { tool: "board_view", ...(await this.viewBoard(jobId, stagingDir, call.input)) } };
        case "list_files": {
          const query = call.input.prefix === undefined || call.input.prefix === "" ? "" : `?prefix=${encodeURIComponent(call.input.prefix)}`;
          const response = await this.request(jobId, query);
          const body = ProjectFileListResponse.parse(await response.json());
          return { ok: true, result: { tool: "list_files", files: body.files } };
        }
        case "read_file": {
          const file = await this.find(jobId, call.input.path);
          const response = await this.request(jobId, `/content?path=${encodeURIComponent(call.input.path)}`);
          const staged = randomUUID();
          await writeStaged(join(stagingDir, staged), response);
          return { ok: true, result: { tool: "read_file", file, staged } };
        }
        case "delete_file": {
          await this.request(jobId, `/content?path=${encodeURIComponent(call.input.path)}`, "DELETE", { "content-type": "application/json" });
          return { ok: true, result: { tool: "delete_file", path: call.input.path } };
        }
        case "write_file": {
          const source = join(stagingDir, call.input.staged);
          try {
            const file = await this.upload(jobId, call.input.path, source);
            return { ok: true, result: { tool: "write_file", file } };
          } finally {
            await rm(source, { force: true });
          }
        }
      }
    } catch (error: unknown) {
      return { ok: false, error: messageOf(error) };
    }
  }

  private async upload(jobId: string, path: string, source: string): Promise<ProjectFile> {
    const handle = await openStaged(source);
    let bytes: Buffer;
    try {
      bytes = await handle.readFile();
    } finally {
      await handle.close();
    }
    const response = await this.request(jobId, `/content?path=${encodeURIComponent(path)}`, "PUT", { "content-type": "application/octet-stream", [UPLOAD_HEADER]: "1" }, new Uint8Array(bytes));
    return ProjectFileSchema.parse(await response.json());
  }

  private async editBoard(jobId: string, input: BoardEditInput): Promise<BoardOpsResponse> {
    const body = new TextEncoder().encode(JSON.stringify(input));
    const response = await this.request(jobId, "/ops", "POST", { "content-type": "application/json" }, body, "board");
    return BoardOpsResponse.parse(await response.json());
  }

  /** Loads the board's image and stores it exclusively in the staging folder. */
  private async viewBoard(jobId: string, stagingDir: string, input: BoardViewInput): Promise<{ staged: string; region: BoardRegion; width: number; height: number }> {
    const params = new URLSearchParams();
    if (input.board !== undefined) {
      params.set(BOARD_SELECTOR_PARAM, input.board);
    }
    if (input.region !== undefined) {
      params.set("x", String(input.region.x));
      params.set("y", String(input.region.y));
      params.set("w", String(input.region.w));
      params.set("h", String(input.region.h));
    }
    if (input.elementIds !== undefined) {
      params.set("ids", input.elementIds.join(","));
    }
    const query = params.size === 0 ? "" : `?${params.toString()}`;
    const response = await this.request(jobId, `/view${query}`, "GET", {}, undefined, "board");
    const region = BoardRegion.parse(JSON.parse(response.headers.get(BOARD_REGION_HEADER) ?? "null"));
    const bytes = Buffer.from(await response.arrayBuffer());
    const staged = randomUUID();
    const handle = await open(join(stagingDir, staged), "wx", 0o644);
    try {
      await handle.writeFile(bytes);
    } finally {
      await handle.close();
    }
    // Width and height are in the PNG's IHDR block.
    return { staged, region, width: bytes.length >= 24 ? bytes.readUInt32BE(16) : 0, height: bytes.length >= 24 ? bytes.readUInt32BE(20) : 0 };
  }

  /** Metadata of a file via the list (the download delivers only the bytes). */
  private async find(jobId: string, path: string): Promise<ProjectFile> {
    const response = await this.request(jobId, `?prefix=${encodeURIComponent(path)}`);
    const file = ProjectFileListResponse.parse(await response.json()).files.find((entry) => entry.path === path);
    if (file === undefined) {
      throw new FileToolError(`There is no file "${path}" in Files.`);
    }
    return file;
  }

  private async request(
    jobId: string,
    suffix: string,
    method: "GET" | "PUT" | "POST" | "DELETE" = "GET",
    headers: Record<string, string> = {},
    body?: Uint8Array<ArrayBuffer>,
    area: "files" | "board" = "files",
  ): Promise<Response> {
    const url = new URL(`/api/host/jobs/${encodeURIComponent(jobId)}/${area}${suffix}`, this.options.serverUrl);
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method,
        headers: { ...headers, [HOST_ID_HEADER]: this.options.hostId, authorization: `Bearer ${this.options.hostToken}` },
        ...(body === undefined ? {} : { body }),
      });
    } catch (error: unknown) {
      throw new FileToolError(`The hello-orca server is not reachable: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!response.ok) {
      throw new FileToolError(await errorText(response));
    }
    return response;
  }
}

/** Opens a file staged by the container without following a symlink, and only if it is a regular file. */
async function openStaged(path: string) {
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch {
    throw new FileToolError("The staged file is missing or is not a regular file.");
  }
  const stat = await handle.stat();
  if (!stat.isFile()) {
    await handle.close();
    throw new FileToolError("The staged file is not a regular file.");
  }
  return handle;
}

/** Writes the content of a response exclusively into a new file (never over an existing entry or symlink). */
async function writeStaged(path: string, response: Response): Promise<void> {
  if (response.body === null) {
    throw new FileToolError("The server delivered no content.");
  }
  let handle;
  try {
    handle = await open(path, "wx", 0o644);
  } catch (error: unknown) {
    throw new FileToolError(`The file could not be staged: ${error instanceof Error ? error.message : String(error)}`);
  }
  try {
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      await handle.write(value);
    }
  } catch (error: unknown) {
    await handle.close();
    await rm(path, { force: true });
    throw new FileToolError(`The file could not be loaded completely: ${error instanceof Error ? error.message : String(error)}`);
  }
  await handle.close();
}

async function errorText(response: Response): Promise<string> {
  try {
    const body: unknown = await response.json();
    const parsed = ErrorBody.safeParse(body);
    if (parsed.success) {
      const details = (parsed.data.issues ?? []).map((issue) => issue.message);
      return [parsed.data.message, ...details].join(" ").slice(0, 1000);
    }
  } catch {
    // no JSON response
  }
  return `The server rejected the request (HTTP ${String(response.status)}).`;
}

function messageOf(error: unknown): string {
  if (error instanceof FileToolError) {
    return error.message;
  }
  return `Error in Files: ${error instanceof Error ? error.message : String(error)}`.slice(0, 2000);
}

