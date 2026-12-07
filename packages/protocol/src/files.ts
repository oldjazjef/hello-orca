import { z } from "zod";
import { IsoTimestamp } from "./workspaces.js";

// Ablage (Scratchpad) eines Projekts: gemeinsame Dateien, in die alle Runner eines Projekts Dateien legen und aus der sie
// Dateien anderer Agents lesen. Menschen sehen, laden hoch und laden herunter über die Weboberfläche. Die Bytes liegen auf
// dem Server (Volume orca-data), nicht auf einem Host: Runner auf verschiedenen Hosts sehen dieselbe Ablage.
//
// Die Bytes gehen nie durch das Drahtprotokoll (WebSocket) oder den Job-Socket: Der MCP-Server im Runner legt die Datei
// in den gemounteten Job-Ordner, der Host lädt sie per HTTP hoch bzw. herunter (`/api/host/jobs/:jobId/files…`).

/** Grösste Länge eines Pfades in der Ablage. */
export const FILE_PATH_MAX_LENGTH = 512;
/** Grösste Länge eines Pfadteils (Ordner- oder Dateiname). */
export const FILE_SEGMENT_MAX_LENGTH = 128;
/** Grösste Tiefe (Anzahl Pfadteile). */
export const FILE_PATH_MAX_DEPTH = 16;
/** Vorgabe für die grösste Datei in der Ablage (Server: `ORCA_FILE_MAX_BYTES`). */
export const DEFAULT_FILE_MAX_BYTES = 25 * 1024 * 1024;
/** Vorgabe für die Summe aller Dateien eines Projekts (Server: `ORCA_PROJECT_FILES_MAX_BYTES`). */
export const DEFAULT_PROJECT_FILES_MAX_BYTES = 2 * 1024 * 1024 * 1024;
/** Höchstzahl Einträge einer Liste. */
export const FILE_LIST_MAX = 1000;

/**
 * Header, den jeder Upload setzen muss. Ein eigener Header erzwingt bei Cross-Site-Anfragen einen CORS-Preflight, den der
 * Server nie freigibt: Er ersetzt für Uploads (`application/octet-stream`) die Regel «nur JSON» als CSRF-Schutz.
 */
export const UPLOAD_HEADER = "x-orca-upload";
/** Header des Hosts für die Datei-Endpunkte; dazu `Authorization: Bearer <Host-Token>`. */
export const HOST_ID_HEADER = "x-orca-host-id";

// Steuerzeichen, Backslash und Schrägstrich sind in einem Pfadteil verboten.
// eslint-disable-next-line no-control-regex
const FORBIDDEN_SEGMENT_CHARS = /[\u0000-\u001f\u007f/\\]/;

/** Fehlertext zu einem Pfad der Ablage; `undefined`, wenn er gültig ist. */
export function filePathProblem(path: string): string | undefined {
  if (path === "") {
    return "Der Pfad ist leer.";
  }
  if (path.length > FILE_PATH_MAX_LENGTH) {
    return `Der Pfad ist zu lang (höchstens ${String(FILE_PATH_MAX_LENGTH)} Zeichen).`;
  }
  const segments = path.split("/");
  if (segments.length > FILE_PATH_MAX_DEPTH) {
    return `Der Pfad ist zu tief verschachtelt (höchstens ${String(FILE_PATH_MAX_DEPTH)} Teile).`;
  }
  for (const segment of segments) {
    if (segment === "") {
      return "Der Pfad darf weder mit «/» beginnen oder enden noch «//» enthalten.";
    }
    if (segment === "." || segment === "..") {
      return "«.» und «..» sind im Pfad nicht erlaubt.";
    }
    if (segment.trim() !== segment) {
      return "Ein Pfadteil darf nicht mit Leerzeichen beginnen oder enden.";
    }
    if (segment.length > FILE_SEGMENT_MAX_LENGTH) {
      return `Ein Pfadteil ist zu lang (höchstens ${String(FILE_SEGMENT_MAX_LENGTH)} Zeichen).`;
    }
    if (FORBIDDEN_SEGMENT_CHARS.test(segment)) {
      return "Der Pfad enthält ein unerlaubtes Zeichen (Steuerzeichen oder «\\»).";
    }
  }
  return undefined;
}

/** Relativer Pfad in der Ablage, z. B. `entwuerfe/logo-v2.png`; Ordner entstehen implizit. */
export const FilePath = z.string().superRefine((path, ctx) => {
  const problem = filePathProblem(path);
  if (problem !== undefined) {
    ctx.addIssue({ code: "custom", message: problem });
  }
});
export type FilePath = z.infer<typeof FilePath>;

/** Präfix zum Filtern einer Liste, z. B. `entwuerfe/`; leer = alles. */
export const FilePrefix = z.string().max(FILE_PATH_MAX_LENGTH).default("");

/** Wer eine Datei zuletzt geschrieben hat: ein Mensch oder ein Agent in einem Job. */
export const FileAuthor = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("user"), userId: z.uuid().nullable(), name: z.string() }),
  z.object({ kind: z.literal("agent"), jobId: z.uuid().nullable(), jobNumber: z.number().int(), name: z.string() }),
]);
export type FileAuthor = z.infer<typeof FileAuthor>;

/** Eine Datei der Ablage (ohne Inhalt). */
export const ProjectFile = z.object({
  id: z.uuid(),
  projectId: z.uuid(),
  path: z.string(),
  mimeType: z.string(),
  sizeBytes: z.number().int().min(0),
  /** SHA-256 des Inhalts, hex. */
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  updatedBy: FileAuthor,
  createdAt: IsoTimestamp,
  updatedAt: IsoTimestamp,
});
export type ProjectFile = z.infer<typeof ProjectFile>;

export const ProjectFileListResponse = z.object({
  files: z.array(ProjectFile).max(FILE_LIST_MAX),
  /** Belegter Platz aller Dateien des Projekts und die Obergrenzen. */
  usedBytes: z.number().int().min(0),
  quotaBytes: z.number().int().min(0),
  fileMaxBytes: z.number().int().min(0),
});
export type ProjectFileListResponse = z.infer<typeof ProjectFileListResponse>;

/** Query eines Uploads: der Zielpfad; eine bestehende Datei mit demselben Pfad wird ersetzt. */
export const UploadFileQuery = z.object({ path: FilePath });
export type UploadFileQuery = z.infer<typeof UploadFileQuery>;

/** Query für das Lesen über den Pfad (Host). */
export const FileByPathQuery = z.object({ path: FilePath });
export type FileByPathQuery = z.infer<typeof FileByPathQuery>;

/** Query einer Liste. */
export const ListFilesQuery = z.object({ prefix: FilePrefix });
export type ListFilesQuery = z.infer<typeof ListFilesQuery>;

// ---------------------------------------------------------------- Werkzeuge im Runner (MCP-Server ↔ Host)

/** Werkzeuge der Ablage. Der Host führt sie selbst aus (per HTTP), sie gehen nicht als `agentRequest` an den Server. */
export const FileToolName = z.enum(["list_files", "read_file", "write_file"]);
export type FileToolName = z.infer<typeof FileToolName>;

/** Name einer bereitgelegten Datei im Job-Ordner (Unterordner `files/`), vom MCP-Server bzw. Host vergeben. */
export const StagedFileName = z.string().regex(/^[0-9a-f-]{36}$/, { error: "Ungültiger Name der bereitgelegten Datei." });

/** Eingabe von `list_files` (MCP und Socket gleich). */
export const ListFilesInput = z.object({
  prefix: z.string().max(FILE_PATH_MAX_LENGTH).optional(),
});
export type ListFilesInput = z.infer<typeof ListFilesInput>;

/** Eingabe von `write_file` im MCP-Werkzeug: Quelle im Container, Ziel in der Ablage. */
export const WriteFileToolInput = z.object({
  path: FilePath,
  /** Pfad der Datei im Container (absolut oder relativ zum Arbeitsverzeichnis). */
  source: z.string().min(1).max(4096),
});
export type WriteFileToolInput = z.infer<typeof WriteFileToolInput>;

/** Eingabe von `read_file` im MCP-Werkzeug: Datei der Ablage, optional Ziel im Container. */
export const ReadFileToolInput = z.object({
  path: FilePath,
  /** Zielpfad im Container; ohne Angabe ein Ordner unter /tmp/orca-ablage. */
  target: z.string().min(1).max(4096).optional(),
});
export type ReadFileToolInput = z.infer<typeof ReadFileToolInput>;

/** `write_file` über den Socket: die Bytes liegen bereits in `files/<staged>` im Job-Ordner. */
export const WriteFileSocketInput = z.object({ path: FilePath, staged: StagedFileName });
export type WriteFileSocketInput = z.infer<typeof WriteFileSocketInput>;

/** `read_file` über den Socket: der Host legt die Bytes nach `files/<staged>` im Job-Ordner. */
export const ReadFileSocketInput = z.object({ path: FilePath });
export type ReadFileSocketInput = z.infer<typeof ReadFileSocketInput>;

export const FileToolCall = z.discriminatedUnion("tool", [
  z.object({ tool: z.literal("list_files"), input: ListFilesInput }),
  z.object({ tool: z.literal("read_file"), input: ReadFileSocketInput }),
  z.object({ tool: z.literal("write_file"), input: WriteFileSocketInput }),
]);
export type FileToolCall = z.infer<typeof FileToolCall>;

export const ListFilesResult = z.object({ tool: z.literal("list_files"), files: z.array(ProjectFile).max(FILE_LIST_MAX) });
export type ListFilesResult = z.infer<typeof ListFilesResult>;

export const ReadFileResult = z.object({ tool: z.literal("read_file"), file: ProjectFile, staged: StagedFileName });
export type ReadFileResult = z.infer<typeof ReadFileResult>;

export const WriteFileResult = z.object({ tool: z.literal("write_file"), file: ProjectFile });
export type WriteFileResult = z.infer<typeof WriteFileResult>;

/** Unterordner des Job-Ordners, in dem MCP-Server und Host Dateien bereitlegen. */
export const STAGED_FILES_DIR = "files";
