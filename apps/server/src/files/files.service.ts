import { HarnessService } from "../harness/harness.service.js";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { ReadStream } from "node:fs";
import { BadRequestException, Inject, Injectable, Logger, NotFoundException, PayloadTooLargeException } from "@nestjs/common";
import { CHAT_UPLOAD_PREFIX, FILE_LIST_MAX, type FileAuthor, type JobStatus, type ProjectFile, type ProjectFileListResponse, safeUploadName } from "@orca/protocol";
import { and, asc, eq, inArray, like, sql } from "drizzle-orm";
import { CONFIG } from "../config/config.module.js";
import type { AppConfig } from "../config/env.js";
import { requireProject } from "../common/project-lookup.js";
import { DATABASE, type Database } from "../db/database.module.js";
import { jobs, type ProjectFileRow, projectFiles, projects, runners, users } from "../db/schema.js";
import { BlobTooLargeError, FileStorage } from "./file-storage.js";
import { mimeTypeOf } from "./mime-types.js";

/** Wer schreibt: ein Mensch (Upload in der Oberfläche) oder ein Agent in einem Job (über den Host). */
export type FileWriter =
  | { readonly kind: "user"; readonly userId: string }
  | { readonly kind: "agent"; readonly jobId: string };

/** Ein Job, der auf dem anfragenden Host läuft und Dateien lesen und schreiben darf. */
export interface FileJob {
  readonly id: string;
  readonly number: number;
  readonly projectId: string;
  readonly agentName: string;
}

/** Eine Datei mit ihrem Inhalt zum Ausliefern. */
export interface FileDownload {
  readonly file: ProjectFile;
  readonly stream: ReadStream;
}

/** Status, in denen ein Job die Ablage nutzen darf. */
const LIVE_STATUSES: readonly JobStatus[] = ["running", "waiting_for_input"];

/** Escape für `LIKE`: `%`, `_` und `\` stehen dann für sich selbst. */
function likePrefix(prefix: string): string {
  return `${prefix.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
}

/**
 * Ablage eines Projekts: gemeinsame Dateien der Runner und Menschen. Metadaten in `project_files`, Bytes auf dem
 * Datenträger des Servers (`<ORCA_DATA_DIR>/files`). Ein Pfad je Projekt ist eindeutig; Schreiben auf einen bestehenden
 * Pfad ersetzt die Datei.
 */
@Injectable()
export class FilesService {
  private readonly logger = new Logger("Files");
  private readonly storage: FileStorage;

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly harness: HarnessService,
  ) {
    this.storage = new FileStorage(join(config.dataDir, "files"));
  }

  /**
   * Entfernt die Bytes der Ablage eines gelöschten Projekts (Ablage, Chat-Uploads unter `chat/…`, Bilder des Boards).
   * Die Zeilen in `project_files` sind dann schon per Kaskade weg.
   */
  async removeProjectStorage(projectId: string): Promise<void> {
    await this.storage.removeProject(projectId);
  }

  // ---------------------------------------------------------------- Menschen (Workspace-Mitglieder)

  async listForMember(workspaceId: string, projectId: string, prefix: string): Promise<ProjectFileListResponse> {
    await requireProject(this.db, workspaceId, projectId);
    return this.listResponse(projectId, prefix);
  }

  async uploadByMember(workspaceId: string, projectId: string, userId: string, path: string, body: NodeJS.ReadableStream): Promise<ProjectFile> {
    await requireProject(this.db, workspaceId, projectId);
    return this.write(projectId, path, body, { kind: "user", userId });
  }

  /**
   * Upload aus dem Chat (Einfügen, Ziehen, Upload-Knopf): Der Server vergibt den Pfad
   * `chat/<JJJJ-MM-TT>/<kurz-id>-<name>`, damit gleichnamige Dateien (z. B. «image.png») sich nie ersetzen.
   */
  async uploadChatFile(workspaceId: string, projectId: string, userId: string, name: string, body: NodeJS.ReadableStream, now = new Date()): Promise<ProjectFile> {
    await requireProject(this.db, workspaceId, projectId);
    const day = now.toISOString().slice(0, 10);
    const path = `${CHAT_UPLOAD_PREFIX}/${day}/${randomUUID().slice(0, 8)}-${safeUploadName(name)}`;
    return this.write(projectId, path, body, { kind: "user", userId });
  }

  /** Dateien des Projekts in der angefragten Reihenfolge; 400, wenn eine fehlt (z. B. gelöscht oder fremd). */
  async requireFiles(projectId: string, fileIds: readonly string[]): Promise<ProjectFile[]> {
    if (fileIds.length === 0) {
      return [];
    }
    const rows = await this.db
      .select()
      .from(projectFiles)
      .where(and(eq(projectFiles.projectId, projectId), inArray(projectFiles.id, [...fileIds])));
    const byId = new Map(rows.map((row) => [row.id, row]));
    return fileIds.map((id) => {
      const row = byId.get(id);
      if (row === undefined) {
        throw new BadRequestException("Eine angehängte Datei gibt es nicht (mehr). Bitte erneut anhängen.");
      }
      return this.toDto(row);
    });
  }

  async downloadForMember(workspaceId: string, projectId: string, fileId: string): Promise<FileDownload> {
    await requireProject(this.db, workspaceId, projectId);
    const row = await this.rowById(projectId, fileId);
    return { file: this.toDto(row), stream: this.storage.read(projectId, row.storageKey) };
  }

  async removeByMember(workspaceId: string, projectId: string, fileId: string): Promise<void> {
    await requireProject(this.db, workspaceId, projectId);
    const [row] = await this.db
      .delete(projectFiles)
      .where(and(eq(projectFiles.id, fileId), eq(projectFiles.projectId, projectId)))
      .returning();
    if (row === undefined) {
      throw new NotFoundException("Datei nicht gefunden.");
    }
    await this.removeBlob(projectId, row.storageKey);
  }

  // ---------------------------------------------------------------- Hosts (für die Agents ihrer Jobs)

  /** Der Job, wenn er auf einem Runner dieses Hosts läuft; sonst 404 (auch für fremde Jobs, damit nichts verraten wird). */
  /** Der laufende Job eines Hosts; verlangt, dass das Plugin («Ablage» bzw. «Board») im Projekt des Jobs eingeschaltet ist. */
  async liveJobOfHost(hostId: string, jobId: string, plugin: "scratchpad" | "board"): Promise<FileJob> {
    const [row] = await this.db
      .select({ id: jobs.id, number: jobs.number, projectId: jobs.projectId, agentName: jobs.agentName, status: jobs.status })
      .from(jobs)
      .innerJoin(runners, eq(runners.id, jobs.runnerId))
      .where(and(eq(jobs.id, jobId), eq(runners.hostId, hostId)))
      .limit(1);
    if (row === undefined) {
      throw new NotFoundException("Der Job ist auf diesem Host nicht aktiv.");
    }
    if (!LIVE_STATUSES.includes(row.status)) {
      throw new NotFoundException("Der Job läuft nicht mehr.");
    }
    await this.harness.requireEnabled(row.projectId, plugin);
    return { id: row.id, number: row.number, projectId: row.projectId, agentName: row.agentName };
  }

  async listForJob(job: FileJob, prefix: string): Promise<ProjectFileListResponse> {
    return this.listResponse(job.projectId, prefix);
  }

  async writeByJob(job: FileJob, path: string, body: NodeJS.ReadableStream): Promise<ProjectFile> {
    return this.write(job.projectId, path, body, { kind: "agent", jobId: job.id });
  }

  async downloadForJob(job: FileJob, path: string): Promise<FileDownload> {
    const [row] = await this.db
      .select()
      .from(projectFiles)
      .where(and(eq(projectFiles.projectId, job.projectId), eq(projectFiles.path, path)))
      .limit(1);
    if (row === undefined) {
      throw new NotFoundException(`In der Ablage gibt es keine Datei «${path}».`);
    }
    return { file: this.toDto(row), stream: this.storage.read(job.projectId, row.storageKey) };
  }

  // ---------------------------------------------------------------- Gemeinsam

  /** Eine Datei des Projekts (für andere Module, z. B. Bilder im Chat); `undefined`, wenn es sie nicht gibt. */
  async find(projectId: string, fileId: string): Promise<ProjectFile | undefined> {
    const [row] = await this.db
      .select()
      .from(projectFiles)
      .where(and(eq(projectFiles.id, fileId), eq(projectFiles.projectId, projectId)))
      .limit(1);
    return row === undefined ? undefined : this.toDto(row);
  }

  /** Eine Datei des Projekts über ihren Pfad; `undefined`, wenn es sie nicht gibt (z. B. für Bilder des Boards). */
  async findByPath(projectId: string, path: string): Promise<ProjectFile | undefined> {
    const [row] = await this.db
      .select()
      .from(projectFiles)
      .where(and(eq(projectFiles.projectId, projectId), eq(projectFiles.path, path)))
      .limit(1);
    return row === undefined ? undefined : this.toDto(row);
  }

  /** Der Inhalt einer Datei des Projekts im Speicher (nur für kleine Dateien wie Bilder des Boards). */
  async readBytes(projectId: string, fileId: string): Promise<Buffer | undefined> {
    const [row] = await this.db
      .select({ storageKey: projectFiles.storageKey })
      .from(projectFiles)
      .where(and(eq(projectFiles.id, fileId), eq(projectFiles.projectId, projectId)))
      .limit(1);
    if (row === undefined) {
      return undefined;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of this.storage.read(projectId, row.storageKey)) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    }
    return Buffer.concat(chunks);
  }

  private async listResponse(projectId: string, prefix: string): Promise<ProjectFileListResponse> {
    const rows = await this.db
      .select()
      .from(projectFiles)
      .where(and(eq(projectFiles.projectId, projectId), prefix === "" ? undefined : like(projectFiles.path, likePrefix(prefix))))
      .orderBy(asc(projectFiles.path))
      .limit(FILE_LIST_MAX);
    return {
      files: rows.map((row) => this.toDto(row)),
      usedBytes: await this.usedBytes(projectId),
      quotaBytes: this.config.files.projectMaxBytes,
      fileMaxBytes: this.config.files.fileMaxBytes,
    };
  }

  private async write(projectId: string, path: string, body: NodeJS.ReadableStream, writer: FileWriter): Promise<ProjectFile> {
    const author = await this.authorOf(writer);
    let blob;
    try {
      blob = await this.storage.write(projectId, body, this.config.files.fileMaxBytes);
    } catch (error: unknown) {
      if (error instanceof BlobTooLargeError) {
        throw new PayloadTooLargeException(error.message);
      }
      throw error;
    }
    const now = new Date();
    const values = {
      storageKey: blob.storageKey,
      mimeType: mimeTypeOf(path),
      sizeBytes: blob.sizeBytes,
      sha256: blob.sha256,
      updatedByUserId: author.userId,
      updatedByJobId: author.jobId,
      updatedByJobNumber: author.jobNumber,
      updatedByName: author.name,
      updatedAt: now,
    };
    let previousKey: string | undefined;
    let row: ProjectFileRow;
    try {
      row = await this.db.transaction(async (tx) => {
        // Sperrt das Projekt, damit gleichzeitige Uploads die Obergrenze nicht gemeinsam überschreiten.
        await tx.select({ id: projects.id }).from(projects).where(eq(projects.id, projectId)).for("update");
        const [existing] = await tx
          .select({ storageKey: projectFiles.storageKey, sizeBytes: projectFiles.sizeBytes })
          .from(projectFiles)
          .where(and(eq(projectFiles.projectId, projectId), eq(projectFiles.path, path)))
          .limit(1);
        const [usage] = await tx
          .select({ total: sql<string>`coalesce(sum(${projectFiles.sizeBytes}), 0)` })
          .from(projectFiles)
          .where(eq(projectFiles.projectId, projectId));
        const after = Number(usage?.total ?? 0) - (existing?.sizeBytes ?? 0) + blob.sizeBytes;
        if (after > this.config.files.projectMaxBytes) {
          throw new PayloadTooLargeException("Die Ablage des Projekts ist voll. Bitte zuerst Dateien löschen.");
        }
        previousKey = existing?.storageKey;
        const [saved] = await tx
          .insert(projectFiles)
          .values({ projectId, path, createdAt: now, ...values })
          .onConflictDoUpdate({ target: [projectFiles.projectId, projectFiles.path], set: values })
          .returning();
        if (saved === undefined) {
          throw new Error("Datei wurde nicht gespeichert.");
        }
        return saved;
      });
    } catch (error: unknown) {
      await this.removeBlob(projectId, blob.storageKey);
      throw error;
    }
    if (previousKey !== undefined) {
      await this.removeBlob(projectId, previousKey);
    }
    return this.toDto(row);
  }

  private async authorOf(writer: FileWriter): Promise<{ userId: string | null; jobId: string | null; jobNumber: number | null; name: string }> {
    if (writer.kind === "user") {
      const [user] = await this.db.select({ name: users.displayName }).from(users).where(eq(users.id, writer.userId)).limit(1);
      return { userId: writer.userId, jobId: null, jobNumber: null, name: user?.name ?? "Unbekannt" };
    }
    const [job] = await this.db.select({ number: jobs.number, agentName: jobs.agentName }).from(jobs).where(eq(jobs.id, writer.jobId)).limit(1);
    if (job === undefined) {
      throw new NotFoundException("Job nicht gefunden.");
    }
    return { userId: null, jobId: writer.jobId, jobNumber: job.number, name: job.agentName };
  }

  private async rowById(projectId: string, fileId: string): Promise<ProjectFileRow> {
    const [row] = await this.db
      .select()
      .from(projectFiles)
      .where(and(eq(projectFiles.id, fileId), eq(projectFiles.projectId, projectId)))
      .limit(1);
    if (row === undefined) {
      throw new NotFoundException("Datei nicht gefunden.");
    }
    return row;
  }

  private async usedBytes(projectId: string): Promise<number> {
    const [usage] = await this.db
      .select({ total: sql<string>`coalesce(sum(${projectFiles.sizeBytes}), 0)` })
      .from(projectFiles)
      .where(eq(projectFiles.projectId, projectId));
    return Number(usage?.total ?? 0);
  }

  private async removeBlob(projectId: string, storageKey: string): Promise<void> {
    try {
      await this.storage.remove(projectId, storageKey);
    } catch (error: unknown) {
      this.logger.warn(`Datei ${storageKey} konnte nicht entfernt werden: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private toDto(row: ProjectFileRow): ProjectFile {
    const updatedBy: FileAuthor =
      row.updatedByJobNumber === null
        ? { kind: "user", userId: row.updatedByUserId, name: row.updatedByName }
        : { kind: "agent", jobId: row.updatedByJobId, jobNumber: row.updatedByJobNumber, name: row.updatedByName };
    return {
      id: row.id,
      projectId: row.projectId,
      path: row.path,
      mimeType: row.mimeType,
      sizeBytes: row.sizeBytes,
      sha256: row.sha256,
      updatedBy,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}
