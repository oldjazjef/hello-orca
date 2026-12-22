import { HarnessService } from "../harness/harness.service.js";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { ReadStream } from "node:fs";
import { Readable } from "node:stream";
import { BadRequestException, Inject, Injectable, Logger, NotFoundException, PayloadTooLargeException } from "@nestjs/common";
import { CHAT_UPLOAD_PREFIX, FILE_LIST_MAX, REFERENCE_SHEET_FILE, REFERENCES_DIR, type FileAuthor, type FilesQuota, type FilesArchiveRequest, type JobStatus, type ProjectFile, type ProjectFileListResponse, safeUploadName } from "@orca/protocol";
import { and, asc, desc, eq, inArray, like, notLike, or, sql } from "drizzle-orm";
import { CONFIG } from "../config/config.module.js";
import type { AppConfig } from "../config/env.js";
import { requireProject } from "../common/project-lookup.js";
import { DATABASE, type Database, type Transaction } from "../db/database.module.js";
import { jobs, type ProjectFileRow, projectFiles, projects, runners, users } from "../db/schema.js";
import { BlobTooLargeError, FileStorage } from "./file-storage.js";
import { mimeTypeOf } from "./mime-types.js";
import { ReferenceChanges } from "./reference-changes.js";
import { ZIP_MAX_BYTES, type ZipSource } from "./zip-stream.js";

/** Who writes: a human (upload in the UI) or an agent in a job (via the host). */
export type FileWriter =
  | { readonly kind: "user"; readonly userId: string }
  | { readonly kind: "agent"; readonly jobId: string };

/** A job that runs on the requesting host and may read and write files. */
export interface FileJob {
  readonly id: string;
  readonly number: number;
  readonly projectId: string;
  readonly agentName: string;
}

/** A file with its content for delivery. */
export interface FileDownload {
  readonly file: ProjectFile;
  readonly stream: ReadStream;
}

/** Statuses in which a job may use Files. */
const LIVE_STATUSES: readonly JobStatus[] = ["running", "waiting_for_input"];

/** Escape for `LIKE`: `%`, `_` and `\` then stand for themselves. */
function likePrefix(prefix: string): string {
  return `${prefix.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
}

/**
 * Files of a project: shared files of the runners and humans. Metadata in `project_files`, bytes on the server's
 * disk (`<ORCA_DATA_DIR>/files`). A path is unique per project; writing to an existing
 * path replaces the file.
 */
@Injectable()
export class FilesService {
  private readonly logger = new Logger("Files");
  private readonly storage: FileStorage;

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly harness: HarnessService,
    private readonly referenceChanges: ReferenceChanges,
  ) {
    this.storage = new FileStorage(join(config.dataDir, "files"));
  }

  /**
   * Removes the bytes of Files of a deleted project (Files, chat uploads under `chat/…`, board images).
   * The rows in `project_files` are already gone via cascade then.
   */
  async removeProjectStorage(projectId: string): Promise<void> {
    await this.storage.removeProject(projectId);
  }

  // ---------------------------------------------------------------- Humans (workspace members)

  async listForMember(workspaceId: string, projectId: string, prefix: string): Promise<ProjectFileListResponse> {
    await requireProject(this.db, workspaceId, projectId);
    return this.listResponse(projectId, prefix);
  }

  async uploadByMember(workspaceId: string, projectId: string, userId: string, path: string, body: NodeJS.ReadableStream): Promise<ProjectFile> {
    await requireProject(this.db, workspaceId, projectId);
    return this.write(projectId, path, body, { kind: "user", userId });
  }

  /**
   * Upload from the chat (paste, drag, upload button): the server assigns the path
   * `chat/<YYYY-MM-DD>/<short-id>-<name>` so that files with the same name (e.g. "image.png") never replace each other.
   */
  async uploadChatFile(workspaceId: string, projectId: string, userId: string, name: string, body: NodeJS.ReadableStream, now = new Date()): Promise<ProjectFile> {
    await requireProject(this.db, workspaceId, projectId);
    const day = now.toISOString().slice(0, 10);
    const path = `${CHAT_UPLOAD_PREFIX}/${day}/${randomUUID().slice(0, 8)}-${safeUploadName(name)}`;
    return this.write(projectId, path, body, { kind: "user", userId });
  }

  /** Files of the project in the requested order; 400 if one is missing (e.g. deleted or foreign). */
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
        throw new BadRequestException("An attached file does not exist (any more). Please attach it again.");
      }
      return this.toDto(row);
    });
  }

  async downloadForMember(workspaceId: string, projectId: string, fileId: string): Promise<FileDownload> {
    await requireProject(this.db, workspaceId, projectId);
    const row = await this.rowById(projectId, fileId);
    return { file: this.toDto(row), stream: this.storage.read(projectId, row.storageKey) };
  }

  /**
   * The files of a selection (single files and everything below the chosen folders), ready for a ZIP archive, in path
   * order. Same access as a single download: any member of the workspace; only files of this project can be named.
   */
  async archiveForMember(workspaceId: string, projectId: string, selection: FilesArchiveRequest): Promise<readonly ZipSource[]> {
    await requireProject(this.db, workspaceId, projectId);
    const conditions = [
      ...(selection.fileIds.length > 0 ? [inArray(projectFiles.id, selection.fileIds)] : []),
      ...selection.folders.map((folder) => like(projectFiles.path, likePrefix(`${folder}/`))),
    ];
    const rows = await this.db
      .select()
      .from(projectFiles)
      .where(and(eq(projectFiles.projectId, projectId), or(...conditions)))
      .orderBy(asc(projectFiles.path));
    if (rows.length === 0) {
      throw new NotFoundException("Nothing to download.");
    }
    if (rows.reduce((sum, row) => sum + row.sizeBytes, 0) > ZIP_MAX_BYTES) {
      throw new PayloadTooLargeException("The selection is too large for one archive. Select fewer files.");
    }
    return rows.map((row) => ({
      path: row.path,
      modifiedAt: row.updatedAt,
      open: () => this.storage.read(projectId, row.storageKey),
    }));
  }

  /** The space limit of the project's Files, its default and the use. */
  async quotaForMember(workspaceId: string, projectId: string): Promise<FilesQuota> {
    await requireProject(this.db, workspaceId, projectId);
    return this.quotaOf(projectId);
  }

  /** Sets the project's limit (`null` = back to the instance default). A limit below the current use only blocks new uploads. */
  async setQuota(workspaceId: string, projectId: string, quotaBytes: number | null): Promise<FilesQuota> {
    await requireProject(this.db, workspaceId, projectId);
    await this.db
      .update(projects)
      .set({ filesQuotaBytes: quotaBytes })
      .where(and(eq(projects.id, projectId), eq(projects.workspaceId, workspaceId)));
    return this.quotaOf(projectId);
  }

  async removeByMember(workspaceId: string, projectId: string, fileId: string): Promise<void> {
    await requireProject(this.db, workspaceId, projectId);
    const [row] = await this.db
      .delete(projectFiles)
      .where(and(eq(projectFiles.id, fileId), eq(projectFiles.projectId, projectId)))
      .returning();
    if (row === undefined) {
      throw new NotFoundException("File not found.");
    }
    await this.removeBlob(projectId, row.storageKey);
  }

  // ---------------------------------------------------------------- Hosts (for the agents of their jobs)

  /** The job if it runs on a runner of this host; otherwise 404 (also for foreign jobs, so that nothing is revealed). */
  /** A host's running job; requires that the plugin ("Files" or "Board") is switched on in the job's project. */
  async liveJobOfHost(hostId: string, jobId: string, plugin: "scratchpad" | "board"): Promise<FileJob> {
    const [row] = await this.db
      .select({ id: jobs.id, number: jobs.number, projectId: jobs.projectId, agentName: jobs.agentName, status: jobs.status })
      .from(jobs)
      .innerJoin(runners, eq(runners.id, jobs.runnerId))
      .where(and(eq(jobs.id, jobId), eq(runners.hostId, hostId)))
      .limit(1);
    if (row === undefined) {
      throw new NotFoundException("The job is not active on this host.");
    }
    if (!LIVE_STATUSES.includes(row.status)) {
      throw new NotFoundException("The job is no longer running.");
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

  /**
   * `delete_file`: an agent deletes a file by its path (tidying up drafts, duplicates). 404 if it does not exist.
   * Reference sheets stay protected: a reference is removed by humans in the web app.
   */
  async removeByJob(job: FileJob, path: string): Promise<ProjectFile> {
    if (path.startsWith("references/") && path.endsWith("/reference.json")) {
      throw new BadRequestException("Reference sheets cannot be deleted by agents. Ask a human to delete the reference.");
    }
    const [row] = await this.db
      .delete(projectFiles)
      .where(and(eq(projectFiles.projectId, job.projectId), eq(projectFiles.path, path)))
      .returning();
    if (row === undefined) {
      throw new NotFoundException(`There is no file "${path}" in Files.`);
    }
    await this.removeBlob(job.projectId, row.storageKey);
    return this.toDto(row);
  }

  async downloadForJob(job: FileJob, path: string): Promise<FileDownload> {
    const [row] = await this.db
      .select()
      .from(projectFiles)
      .where(and(eq(projectFiles.projectId, job.projectId), eq(projectFiles.path, path)))
      .limit(1);
    if (row === undefined) {
      throw new NotFoundException(`There is no file "${path}" in Files.`);
    }
    return { file: this.toDto(row), stream: this.storage.read(job.projectId, row.storageKey) };
  }

  // ---------------------------------------------------------------- Shared

  /** All files under a prefix (for other modules, e.g. references); at most `FILE_LIST_MAX`. */
  async listByPrefix(projectId: string, prefix: string): Promise<ProjectFile[]> {
    return (await this.listResponse(projectId, prefix)).files;
  }

  /** Writes bytes from memory (small files such as a reference sheet). */
  async writeBytes(projectId: string, path: string, bytes: Buffer, writer: FileWriter): Promise<ProjectFile> {
    return this.write(projectId, path, Readable.from([bytes]), writer);
  }

  /** The files with these exact paths (e.g. files a reference links); missing ones are left out. */
  async listByPaths(projectId: string, paths: readonly string[]): Promise<ProjectFile[]> {
    if (paths.length === 0) {
      return [];
    }
    const rows = await this.db
      .select()
      .from(projectFiles)
      .where(and(eq(projectFiles.projectId, projectId), inArray(projectFiles.path, [...paths])))
      .orderBy(asc(projectFiles.path));
    return rows.map((row) => this.toDto(row));
  }

  /**
   * Replaces the content of an existing file within the caller's transaction, which must hold the project's lock. The
   * caller discards `newKey` with `discardBlob` if the transaction fails, or `oldKey` once it is committed.
   */
  async replaceContent(tx: Transaction, projectId: string, path: string, bytes: Buffer, writer: FileWriter): Promise<{ newKey: string; oldKey: string }> {
    const author = await this.authorOf(writer);
    const blob = await this.storage.write(projectId, Readable.from([bytes]), this.config.files.fileMaxBytes);
    const where = and(eq(projectFiles.projectId, projectId), eq(projectFiles.path, path));
    const [existing] = await tx.select({ storageKey: projectFiles.storageKey }).from(projectFiles).where(where).limit(1);
    if (existing === undefined) {
      await this.removeBlob(projectId, blob.storageKey);
      throw new NotFoundException(`There is no file "${path}" in Files.`);
    }
    await tx
      .update(projectFiles)
      .set({
        storageKey: blob.storageKey,
        sizeBytes: blob.sizeBytes,
        sha256: blob.sha256,
        updatedByUserId: author.userId,
        updatedByJobId: author.jobId,
        updatedByJobNumber: author.jobNumber,
        updatedByName: author.name,
        updatedAt: new Date(),
      })
      .where(where);
    return { newKey: blob.storageKey, oldKey: existing.storageKey };
  }

  async discardBlob(projectId: string, storageKey: string): Promise<void> {
    await this.removeBlob(projectId, storageKey);
  }

  /** Deletes all files under a prefix (e.g. a reference folder); returns how many were deleted. */
  async removeByPrefix(projectId: string, prefix: string): Promise<number> {
    if (prefix === "" || !prefix.endsWith("/")) {
      throw new Error("A folder prefix must end with \"/\".");
    }
    const rows = await this.db
      .delete(projectFiles)
      .where(and(eq(projectFiles.projectId, projectId), like(projectFiles.path, likePrefix(prefix))))
      .returning();
    for (const row of rows) {
      await this.removeBlob(projectId, row.storageKey);
    }
    if (rows.length > 0 && prefix.startsWith(`${REFERENCES_DIR}/`)) {
      this.referenceChanges.notify(projectId);
    }
    return rows.length;
  }

  /** A file of the project (for other modules, e.g. images in the chat); `undefined` if it does not exist. */
  async find(projectId: string, fileId: string): Promise<ProjectFile | undefined> {
    const [row] = await this.db
      .select()
      .from(projectFiles)
      .where(and(eq(projectFiles.id, fileId), eq(projectFiles.projectId, projectId)))
      .limit(1);
    return row === undefined ? undefined : this.toDto(row);
  }

  /** The last changed files of the project (suggestions for `@file:`), newest first, without the reference sheets. */
  async newest(projectId: string, limit: number): Promise<ProjectFile[]> {
    const rows = await this.db
      .select()
      .from(projectFiles)
      .where(and(eq(projectFiles.projectId, projectId), notLike(projectFiles.path, `${REFERENCES_DIR}/%/${REFERENCE_SHEET_FILE}`)))
      .orderBy(desc(projectFiles.updatedAt), asc(projectFiles.path))
      .limit(limit);
    return rows.map((row) => this.toDto(row));
  }

  /** A file of the project by its path; `undefined` if it does not exist (e.g. for board images). */
  async findByPath(projectId: string, path: string): Promise<ProjectFile | undefined> {
    const [row] = await this.db
      .select()
      .from(projectFiles)
      .where(and(eq(projectFiles.projectId, projectId), eq(projectFiles.path, path)))
      .limit(1);
    return row === undefined ? undefined : this.toDto(row);
  }

  /** The content of a project file in memory (only for small files such as board images). */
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

  /** Effective limit of a project in bytes. */
  private async quotaBytesOf(projectId: string): Promise<number> {
    const [row] = await this.db.select({ quota: projects.filesQuotaBytes }).from(projects).where(eq(projects.id, projectId)).limit(1);
    return row?.quota ?? this.config.files.projectMaxBytes;
  }

  private async quotaOf(projectId: string): Promise<FilesQuota> {
    const [row] = await this.db.select({ quota: projects.filesQuotaBytes }).from(projects).where(eq(projects.id, projectId)).limit(1);
    return {
      quotaBytes: row?.quota ?? this.config.files.projectMaxBytes,
      isCustom: row?.quota !== null && row?.quota !== undefined,
      defaultQuotaBytes: this.config.files.projectMaxBytes,
      usedBytes: await this.usedBytes(projectId),
    };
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
      references: [],
      usedBytes: await this.usedBytes(projectId),
      quotaBytes: await this.quotaBytesOf(projectId),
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
        // Locks the project so that concurrent uploads do not jointly exceed the upper limit.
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
        if (after > (await this.quotaBytesOf(projectId))) {
          throw new PayloadTooLargeException("The project's Files is full. Please delete files first.");
        }
        previousKey = existing?.storageKey;
        const [saved] = await tx
          .insert(projectFiles)
          .values({ projectId, path, createdAt: now, ...values })
          .onConflictDoUpdate({ target: [projectFiles.projectId, projectFiles.path], set: values })
          .returning();
        if (saved === undefined) {
          throw new Error("File was not stored.");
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
    if (path.startsWith(`${REFERENCES_DIR}/`)) {
      this.referenceChanges.notify(projectId);
    }
    return this.toDto(row);
  }

  private async authorOf(writer: FileWriter): Promise<{ userId: string | null; jobId: string | null; jobNumber: number | null; name: string }> {
    if (writer.kind === "user") {
      const [user] = await this.db.select({ name: users.displayName }).from(users).where(eq(users.id, writer.userId)).limit(1);
      return { userId: writer.userId, jobId: null, jobNumber: null, name: user?.name ?? "Unknown" };
    }
    const [job] = await this.db.select({ number: jobs.number, agentName: jobs.agentName }).from(jobs).where(eq(jobs.id, writer.jobId)).limit(1);
    if (job === undefined) {
      throw new NotFoundException("Job not found.");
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
      throw new NotFoundException("File not found.");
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
      this.logger.warn(`File ${storageKey} could not be removed: ${error instanceof Error ? error.message : String(error)}`);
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
