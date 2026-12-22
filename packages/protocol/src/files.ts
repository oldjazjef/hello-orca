import { z } from "zod";
import { IsoTimestamp } from "./workspaces.js";

// Files (scratchpad) of a project: shared files into which all runners of a project put files and from which they read
// files of other agents. Humans view, upload and download through the web UI. The bytes live on
// the server (volume orca-data), not on a host: runners on different hosts see the same Files.
//
// The bytes never go through the wire protocol (WebSocket) or the job socket: the MCP server in the runner puts the file
// into the mounted job folder, and the host uploads or downloads it over HTTP (`/api/host/jobs/:jobId/files…`).

/** Maximum length of a path in Files. */
export const FILE_PATH_MAX_LENGTH = 512;
/** Maximum length of a path segment (folder or file name). */
export const FILE_SEGMENT_MAX_LENGTH = 128;
/** Maximum depth (number of path segments). */
export const FILE_PATH_MAX_DEPTH = 16;
/** Default for the largest file in Files (server: `ORCA_FILE_MAX_BYTES`). */
export const DEFAULT_FILE_MAX_BYTES = 25 * 1024 * 1024;
/** Default for the sum of all files of a project (server: `ORCA_PROJECT_FILES_MAX_BYTES`). */
export const DEFAULT_PROJECT_FILES_MAX_BYTES = 2 * 1024 * 1024 * 1024;
/** Maximum number of entries in a list. */
export const FILE_LIST_MAX = 1000;

/**
 * Header every upload must set. A custom header forces a CORS preflight on cross-site requests, which the
 * server never approves: for uploads (`application/octet-stream`) it replaces the "JSON only" rule as CSRF protection.
 */
export const UPLOAD_HEADER = "x-orca-upload";
/** Host header for the file endpoints; accompanied by `Authorization: Bearer <host token>`. */
export const HOST_ID_HEADER = "x-orca-host-id";

// Control characters, backslash and slash are forbidden in a path segment.
// eslint-disable-next-line no-control-regex
const FORBIDDEN_SEGMENT_CHARS = /[\u0000-\u001f\u007f/\\]/;

/** Error text for a path in Files; `undefined` if it is valid. */
export function filePathProblem(path: string): string | undefined {
  if (path === "") {
    return "The path is empty.";
  }
  if (path.length > FILE_PATH_MAX_LENGTH) {
    return `The path is too long (at most ${String(FILE_PATH_MAX_LENGTH)} characters).`;
  }
  const segments = path.split("/");
  if (segments.length > FILE_PATH_MAX_DEPTH) {
    return `The path is nested too deeply (at most ${String(FILE_PATH_MAX_DEPTH)} segments).`;
  }
  for (const segment of segments) {
    if (segment === "") {
      return "The path must not start or end with \"/\" or contain \"//\".";
    }
    if (segment === "." || segment === "..") {
      return "\".\" and \"..\" are not allowed in the path.";
    }
    if (segment.trim() !== segment) {
      return "A path segment must not start or end with a space.";
    }
    if (segment.length > FILE_SEGMENT_MAX_LENGTH) {
      return `A path segment is too long (at most ${String(FILE_SEGMENT_MAX_LENGTH)} characters).`;
    }
    if (FORBIDDEN_SEGMENT_CHARS.test(segment)) {
      return "The path contains a forbidden character (control character or \"\\\\\").";
    }
  }
  return undefined;
}

/** Relative path in Files, e.g. `drafts/logo-v2.png`; folders arise implicitly. */
export const FilePath = z.string().superRefine((path, ctx) => {
  const problem = filePathProblem(path);
  if (problem !== undefined) {
    ctx.addIssue({ code: "custom", message: problem });
  }
});
export type FilePath = z.infer<typeof FilePath>;

/** Prefix for filtering a list, e.g. `drafts/`; empty = everything. */
export const FilePrefix = z.string().max(FILE_PATH_MAX_LENGTH).default("");

/** Who last wrote a file: a human or an agent in a job. */
export const FileAuthor = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("user"), userId: z.uuid().nullable(), name: z.string() }),
  z.object({ kind: z.literal("agent"), jobId: z.uuid().nullable(), jobNumber: z.number().int(), name: z.string() }),
]);
export type FileAuthor = z.infer<typeof FileAuthor>;

/** A file in Files (without content). */
export const ProjectFile = z.object({
  id: z.uuid(),
  projectId: z.uuid(),
  path: z.string(),
  mimeType: z.string(),
  sizeBytes: z.number().int().min(0),
  /** SHA-256 of the content, hex. */
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  updatedBy: FileAuthor,
  createdAt: IsoTimestamp,
  updatedAt: IsoTimestamp,
});
export type ProjectFile = z.infer<typeof ProjectFile>;

/** That a reference (`references/<slug>/`) uses a file: it lies in its folder, is linked in its sheet or named in its texts. */
export const ProjectFileReference = z.object({ fileId: z.uuid(), slug: z.string(), name: z.string() });
export type ProjectFileReference = z.infer<typeof ProjectFileReference>;

export const ProjectFileListResponse = z.object({
  files: z.array(ProjectFile).max(FILE_LIST_MAX),
  /** Which of the files are used by which references (only for humans; empty for agents and older servers). */
  references: z.array(ProjectFileReference).default([]),
  /** Space used by all files of the project and the upper limits. */
  usedBytes: z.number().int().min(0),
  quotaBytes: z.number().int().min(0),
  fileMaxBytes: z.number().int().min(0),
});
export type ProjectFileListResponse = z.infer<typeof ProjectFileListResponse>;

/** Largest limit that can be set per project (1 PiB; the column holds 64 bit). */
export const FILES_QUOTA_MAX_BYTES = 2 ** 50;

/** Space limit of the Files of a project: the effective limit, whether it was set for this project, and the default. */
export const FilesQuota = z.object({
  quotaBytes: z.number().int().min(1),
  /** `true` if an owner or admin set it for this project; otherwise the instance default applies. */
  isCustom: z.boolean(),
  defaultQuotaBytes: z.number().int().min(1),
  usedBytes: z.number().int().min(0),
});
export type FilesQuota = z.infer<typeof FilesQuota>;

/** Body of `PUT …/files/quota`: the new limit in bytes, or `null` for the instance default. Owners and admins only. */
export const UpdateFilesQuotaRequest = z.object({ quotaBytes: z.number().int().min(1).max(FILES_QUOTA_MAX_BYTES).nullable() });
export type UpdateFilesQuotaRequest = z.infer<typeof UpdateFilesQuotaRequest>;

/** Query of an upload: the target path; an existing file with the same path is replaced. */
export const UploadFileQuery = z.object({ path: FilePath });
export type UploadFileQuery = z.infer<typeof UploadFileQuery>;

/** Query for reading by path (host). */
export const FileByPathQuery = z.object({ path: FilePath });
export type FileByPathQuery = z.infer<typeof FileByPathQuery>;

/** Query of a list. */
export const ListFilesQuery = z.object({ prefix: FilePrefix });
export type ListFilesQuery = z.infer<typeof ListFilesQuery>;

/**
 * Request of a ZIP download: single files by ID and folders by path (everything below a folder is included, with its
 * folder structure kept). At least one of the two.
 */
export const FilesArchiveRequest = z
  .object({
    fileIds: z.array(z.uuid()).max(FILE_LIST_MAX).default([]),
    folders: z.array(FilePath).max(FILE_LIST_MAX).default([]),
  })
  .refine((request) => request.fileIds.length + request.folders.length > 0, { error: "Select at least one file or folder." });
export type FilesArchiveRequest = z.infer<typeof FilesArchiveRequest>;

// ---------------------------------------------------------------- Tools in the runner (MCP server ↔ host)

/** Files tools. The host executes them itself (over HTTP); they do not go to the server as `agentRequest`. */
export const FileToolName = z.enum(["list_files", "read_file", "write_file", "delete_file"]);
export type FileToolName = z.infer<typeof FileToolName>;

/** Name of a staged file in the job folder (subfolder `files/`), assigned by the MCP server or host. */
export const StagedFileName = z.string().regex(/^[0-9a-f-]{36}$/, { error: "Invalid name of the staged file." });

/** Input of `list_files` (same for MCP and socket). */
export const ListFilesInput = z.object({
  prefix: z.string().max(FILE_PATH_MAX_LENGTH).optional(),
});
export type ListFilesInput = z.infer<typeof ListFilesInput>;

/** Input of `write_file` in the MCP tool: source in the container, target in Files. */
export const WriteFileToolInput = z.object({
  path: FilePath,
  /** Path of the file in the container (absolute or relative to the working directory). */
  source: z.string().min(1).max(4096),
});
export type WriteFileToolInput = z.infer<typeof WriteFileToolInput>;

/** Input of `read_file` in the MCP tool: file in Files, optionally a target in the container. */
export const ReadFileToolInput = z.object({
  path: FilePath,
  /** Target path in the container; without it a folder under /tmp/orca-files. */
  target: z.string().min(1).max(4096).optional(),
});
export type ReadFileToolInput = z.infer<typeof ReadFileToolInput>;

/** `write_file` over the socket: the bytes are already in `files/<staged>` in the job folder. */
export const WriteFileSocketInput = z.object({ path: FilePath, staged: StagedFileName });
export type WriteFileSocketInput = z.infer<typeof WriteFileSocketInput>;

/** `read_file` over the socket: the host puts the bytes into `files/<staged>` in the job folder. */
export const ReadFileSocketInput = z.object({ path: FilePath });
export type ReadFileSocketInput = z.infer<typeof ReadFileSocketInput>;

/** Input of `delete_file` (same for MCP and socket): the path in Files. */
export const DeleteFileInput = z.object({ path: FilePath });
export type DeleteFileInput = z.infer<typeof DeleteFileInput>;

export const FileToolCall = z.discriminatedUnion("tool", [
  z.object({ tool: z.literal("list_files"), input: ListFilesInput }),
  z.object({ tool: z.literal("read_file"), input: ReadFileSocketInput }),
  z.object({ tool: z.literal("write_file"), input: WriteFileSocketInput }),
  z.object({ tool: z.literal("delete_file"), input: DeleteFileInput }),
]);
export type FileToolCall = z.infer<typeof FileToolCall>;

export const ListFilesResult = z.object({ tool: z.literal("list_files"), files: z.array(ProjectFile).max(FILE_LIST_MAX) });
export type ListFilesResult = z.infer<typeof ListFilesResult>;

export const ReadFileResult = z.object({ tool: z.literal("read_file"), file: ProjectFile, staged: StagedFileName });
export type ReadFileResult = z.infer<typeof ReadFileResult>;

export const WriteFileResult = z.object({ tool: z.literal("write_file"), file: ProjectFile });
export type WriteFileResult = z.infer<typeof WriteFileResult>;

export const DeleteFileResult = z.object({ tool: z.literal("delete_file"), path: z.string() });
export type DeleteFileResult = z.infer<typeof DeleteFileResult>;

/** Subfolder of the job folder in which the MCP server and host stage files. */
export const STAGED_FILES_DIR = "files";
