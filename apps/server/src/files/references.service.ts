import { BadRequestException, Inject, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { eq } from "drizzle-orm";
import {
  appendReferenceHistory,
  fileReferences,
  groupReferenceFiles,
  isReferenceSheet,
  linkedFilePaths,
  type ProjectFile,
  type ProjectFileReference,
  type ProjectReference,
  type ProjectReferenceListResponse,
  REFERENCE_SHEET_MAX_BYTES,
  REFERENCES_DIR,
  type ReferenceHistoryEntry,
  type ReferenceSheet,
  type ReferenceSlug,
  type ReferenceSummary,
  referencePrefix,
  referenceSheetPath,
  referenceSlugOf,
  sheetChangeHistory,
} from "@orca/protocol";
import { requireProject } from "../common/project-lookup.js";
import { DATABASE, type Database } from "../db/database.module.js";
import { users } from "../db/schema.js";
import { type FileWriter, FilesService } from "./files.service.js";

/**
 * References of a project (style guides, brands, characters, places, templates…): folders `references/<slug>/` in
 * Files with a sheet `reference.json` and reference files. Files are uploaded and deleted through Files; this service
 * reads and writes the sheets and lists the references.
 */
@Injectable()
export class ReferencesService {
  private readonly logger = new Logger(ReferencesService.name);

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly files: FilesService,
  ) {}

  async listForMember(workspaceId: string, projectId: string): Promise<ProjectReferenceListResponse> {
    await requireProject(this.db, workspaceId, projectId);
    return { references: await this.list(projectId) };
  }

  /**
   * Saves a sheet from the editor. The history is kept on the server (append-only): the body's history is ignored, the
   * changes of this save are added to the stored one. New decisions without an author get the member's name.
   */
  async saveSheetByMember(workspaceId: string, projectId: string, userId: string, slug: ReferenceSlug, sheet: ReferenceSheet): Promise<ProjectReference> {
    await requireProject(this.db, workspaceId, projectId);
    const before = (await this.list(projectId)).find((reference) => reference.slug === slug)?.sheet ?? null;
    const by = await this.userName(userId);
    const knownDecisions = new Set((before?.decisions ?? []).map((decision) => `${decision.at}|${decision.decision}`));
    const after: ReferenceSheet = {
      ...sheet,
      decisions: sheet.decisions.map((decision) => (decision.by === "" && !knownDecisions.has(`${decision.at}|${decision.decision}`) ? { ...decision, by } : decision)),
      history: before?.history ?? [],
    };
    await this.writeSheet(projectId, slug, appendReferenceHistory(after, sheetChangeHistory(before, after, new Date().toISOString(), by)), { kind: "user", userId });
    const saved = (await this.list(projectId)).find((reference) => reference.slug === slug);
    if (saved === undefined) {
      throw new Error("The saved reference is missing.");
    }
    return saved;
  }

  /**
   * Copies a file from Files into a reference (e.g. an approved review image or a guide PDF). Keeps the file name; if
   * the reference already has a file of that name, a suffix is added.
   */
  async addImageByMember(workspaceId: string, projectId: string, userId: string, slug: ReferenceSlug, fileId: string): Promise<ProjectReference> {
    await requireProject(this.db, workspaceId, projectId);
    const reference = (await this.list(projectId)).find((entry) => entry.slug === slug);
    if (reference === undefined) {
      throw new NotFoundException("Reference not found.");
    }
    const file = await this.files.find(projectId, fileId);
    if (file === undefined) {
      throw new NotFoundException("File not found.");
    }
    if (isReferenceSheet(file)) {
      throw new BadRequestException("A reference sheet cannot become a reference file.");
    }
    const prefix = referencePrefix(slug);
    if (file.path.startsWith(prefix)) {
      return reference;
    }
    const bytes = await this.files.readBytes(projectId, file.id);
    if (bytes === undefined) {
      throw new NotFoundException("File not found.");
    }
    const name = file.path.slice(file.path.lastIndexOf("/") + 1);
    const taken = new Set([...reference.images, ...reference.files].map((entry) => entry.path));
    const dot = name.lastIndexOf(".");
    const [stem, extension] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
    let path = `${prefix}${name}`;
    for (let counter = 2; taken.has(path); counter += 1) {
      path = `${prefix}${stem}-${String(counter)}${extension}`;
    }
    await this.files.writeBytes(projectId, path, bytes, { kind: "user", userId });
    if (reference.sheet !== null) {
      const entry: ReferenceHistoryEntry = { at: new Date().toISOString(), by: await this.userName(userId), kind: "file", text: path.slice(prefix.length) };
      await this.writeSheet(projectId, slug, appendReferenceHistory(reference.sheet, [entry]), { kind: "user", userId });
    }
    const saved = (await this.list(projectId)).find((entry) => entry.slug === slug);
    if (saved === undefined) {
      throw new Error("The reference is missing after adding a file.");
    }
    return saved;
  }

  /**
   * Adds an entry to a reference's history (e.g. the result of a review against it). Best effort: a missing reference
   * or invalid sheet is skipped, errors are only logged.
   */
  async addHistory(projectId: string, slug: ReferenceSlug, entry: ReferenceHistoryEntry, writer: FileWriter): Promise<void> {
    try {
      const reference = (await this.list(projectId)).find((candidate) => candidate.slug === slug);
      if (reference?.sheet === undefined || reference.sheet === null) {
        return;
      }
      await this.writeSheet(projectId, slug, appendReferenceHistory(reference.sheet, [entry]), writer);
    } catch (error: unknown) {
      this.logger.warn(`Could not add to the history of reference ${slug}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private async writeSheet(projectId: string, slug: ReferenceSlug, sheet: ReferenceSheet, writer: FileWriter): Promise<void> {
    await this.files.writeBytes(projectId, referenceSheetPath(slug), Buffer.from(`${JSON.stringify(sheet, null, 2)}\n`, "utf8"), writer);
  }

  private async userName(userId: string): Promise<string> {
    const [user] = await this.db.select({ name: users.displayName }).from(users).where(eq(users.id, userId)).limit(1);
    return (user?.name ?? "").slice(0, 80);
  }

  /** Deletes the reference folder with its sheet and all files. */
  async removeByMember(workspaceId: string, projectId: string, slug: ReferenceSlug): Promise<void> {
    await requireProject(this.db, workspaceId, projectId);
    if ((await this.files.removeByPrefix(projectId, referencePrefix(slug))) === 0) {
      throw new NotFoundException("Reference not found.");
    }
  }

  /** Short list for the job prompt: only references with a valid sheet. */
  async summaries(projectId: string): Promise<ReferenceSummary[]> {
    return (await this.list(projectId)).flatMap((reference) =>
      reference.sheet === null ? [] : [{ slug: reference.slug, name: reference.sheet.name, kind: reference.sheet.kind, imageCount: reference.images.length, fileCount: reference.files.length }],
    );
  }

  /** All references of the project, sorted by name. */
  async list(projectId: string): Promise<ProjectReference[]> {
    const files = await this.files.listByPrefix(projectId, `${REFERENCES_DIR}/`);
    const sheets = new Map<ReferenceSlug, unknown>();
    for (const file of files) {
      const slug = referenceSlugOf(file.path);
      if (slug === undefined || file.path !== referenceSheetPath(slug) || file.sizeBytes > REFERENCE_SHEET_MAX_BYTES) {
        continue;
      }
      const bytes = await this.files.readBytes(projectId, file.id);
      sheets.set(slug, bytes === undefined ? undefined : parseJson(bytes.toString("utf8")));
    }
    const linked = await this.files.listByPaths(projectId, linkedFilePaths(sheets));
    const known = new Set(files.map((file) => file.id));
    return groupReferenceFiles([...files, ...linked.filter((file) => !known.has(file.id))], sheets);
  }

  /** Which of these files are used by which references (shown as a label in Files). */
  async usesOf(projectId: string, files: readonly ProjectFile[]): Promise<ProjectFileReference[]> {
    return fileReferences(files, await this.list(projectId));
  }
}

/** JSON or `null` (then the sheet counts as invalid, not as missing). */
function parseJson(text: string): unknown {
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed;
  } catch {
    return null;
  }
}
