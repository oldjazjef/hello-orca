import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { open, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  type AgentSocketOutcome,
  type FileToolCall,
  HOST_ID_HEADER,
  type ProjectFile,
  ProjectFile as ProjectFileSchema,
  ProjectFileListResponse,
  UPLOAD_HEADER,
} from "@orca/protocol";
import { z } from "zod";

/** Ordner im Runner-Container, in dem MCP-Server und Host Dateien der Ablage bereitlegen (eigener Bind-Mount je Runner). */
export const CONTAINER_FILES_DIR = "/orca/files";

export interface FileBridgeOptions {
  readonly serverUrl: string;
  readonly hostId: string;
  readonly hostToken: string;
  /** Für Tests austauschbar. */
  readonly fetch?: typeof fetch;
}

/** Fehlerantwort des Servers (Nest), z. B. `{ message, issues: [{ path, message }] }`. */
const ErrorBody = z.object({
  message: z.string().min(1),
  issues: z.array(z.object({ message: z.string() })).optional(),
});

/** Ein Fehler, dessen Meldung Claude als Antwort des Werkzeugs sehen soll. */
class FileToolError extends Error {}

/**
 * Führt die Werkzeuge der Ablage (`list_files`, `read_file`, `write_file`) für einen Job aus: per HTTP gegen den Server,
 * mit dem Host-Token. Die Bytes liegen im Bereitstellungsordner des Runners (`stagingDir`, im Container
 * `/orca/files`); sie gehen nie durch den Job-Socket oder den WebSocket.
 *
 * Der Container kann in seinem Bereitstellungsordner beliebige Einträge anlegen. Deshalb öffnet der Host eine bereitgelegte
 * Datei nur ohne Symlinks zu folgen und nur, wenn sie eine normale Datei ist; neue Dateien legt er exklusiv unter einem
 * zufälligen Namen an. Der Ordner selbst ist ein Mount-Punkt im Container und kann dort nicht ersetzt werden.
 */
export class FileBridge {
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: FileBridgeOptions) {
    this.fetchImpl = options.fetch ?? fetch;
  }

  /** Führt einen Aufruf aus; Fehler kommen als `ok: false` mit deutscher Meldung, nie als Ausnahme. */
  async handle(jobId: string, stagingDir: string, call: FileToolCall): Promise<AgentSocketOutcome> {
    try {
      switch (call.tool) {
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

  /** Metadaten einer Datei über die Liste (der Download liefert nur die Bytes). */
  private async find(jobId: string, path: string): Promise<ProjectFile> {
    const response = await this.request(jobId, `?prefix=${encodeURIComponent(path)}`);
    const file = ProjectFileListResponse.parse(await response.json()).files.find((entry) => entry.path === path);
    if (file === undefined) {
      throw new FileToolError(`In der Ablage gibt es keine Datei «${path}».`);
    }
    return file;
  }

  private async request(jobId: string, suffix: string, method: "GET" | "PUT" = "GET", headers: Record<string, string> = {}, body?: Uint8Array<ArrayBuffer>): Promise<Response> {
    const url = new URL(`/api/host/jobs/${encodeURIComponent(jobId)}/files${suffix}`, this.options.serverUrl);
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method,
        headers: { ...headers, [HOST_ID_HEADER]: this.options.hostId, authorization: `Bearer ${this.options.hostToken}` },
        ...(body === undefined ? {} : { body }),
      });
    } catch (error: unknown) {
      throw new FileToolError(`Der Orca-Server ist nicht erreichbar: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!response.ok) {
      throw new FileToolError(await errorText(response));
    }
    return response;
  }
}

/** Öffnet eine vom Container bereitgelegte Datei, ohne einem Symlink zu folgen, und nur, wenn sie eine normale Datei ist. */
async function openStaged(path: string) {
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch {
    throw new FileToolError("Die bereitgelegte Datei fehlt oder ist keine normale Datei.");
  }
  const stat = await handle.stat();
  if (!stat.isFile()) {
    await handle.close();
    throw new FileToolError("Die bereitgelegte Datei ist keine normale Datei.");
  }
  return handle;
}

/** Schreibt den Inhalt einer Antwort exklusiv in eine neue Datei (nie über einen vorhandenen Eintrag oder Symlink). */
async function writeStaged(path: string, response: Response): Promise<void> {
  if (response.body === null) {
    throw new FileToolError("Der Server hat keinen Inhalt geliefert.");
  }
  let handle;
  try {
    handle = await open(path, "wx", 0o644);
  } catch (error: unknown) {
    throw new FileToolError(`Die Datei konnte nicht bereitgelegt werden: ${error instanceof Error ? error.message : String(error)}`);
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
    throw new FileToolError(`Die Datei konnte nicht vollständig geladen werden: ${error instanceof Error ? error.message : String(error)}`);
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
    // keine JSON-Antwort
  }
  return `Der Server hat die Anfrage abgelehnt (HTTP ${String(response.status)}).`;
}

function messageOf(error: unknown): string {
  if (error instanceof FileToolError) {
    return error.message;
  }
  return `Fehler in der Ablage: ${error instanceof Error ? error.message : String(error)}`.slice(0, 2000);
}

