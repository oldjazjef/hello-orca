import { BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import {
  groupReferenceFiles,
  isReferenceSheet,
  type ProjectReference,
  type ProjectReferenceListResponse,
  REFERENCES_DIR,
  type ReferenceSheet,
  type ReferenceSlug,
  type ReferenceSummary,
  referencePrefix,
  referenceSheetPath,
  referenceSlugOf,
} from "@orca/protocol";
import { requireProject } from "../common/project-lookup.js";
import { DATABASE, type Database } from "../db/database.module.js";
import { FilesService } from "./files.service.js";

/** A sheet larger than this is not read (it is JSON text of a few KB). */
const SHEET_MAX_BYTES = 64 * 1024;

/**
 * References of a project (style guides, brands, characters, places, templates…): folders `references/<slug>/` in
 * Files with a sheet `reference.json` and reference files. Files are uploaded and deleted through Files; this service
 * reads and writes the sheets and lists the references.
 */
@Injectable()
export class ReferencesService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly files: FilesService,
  ) {}

  async listForMember(workspaceId: string, projectId: string): Promise<ProjectReferenceListResponse> {
    await requireProject(this.db, workspaceId, projectId);
    return { references: await this.list(projectId) };
  }

  async saveSheetByMember(workspaceId: string, projectId: string, userId: string, slug: ReferenceSlug, sheet: ReferenceSheet): Promise<ProjectReference> {
    await requireProject(this.db, workspaceId, projectId);
    const bytes = Buffer.from(`${JSON.stringify(sheet, null, 2)}\n`, "utf8");
    await this.files.writeBytes(projectId, referenceSheetPath(slug), bytes, { kind: "user", userId });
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
    const saved = (await this.list(projectId)).find((entry) => entry.slug === slug);
    if (saved === undefined) {
      throw new Error("The reference is missing after adding a file.");
    }
    return saved;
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
      if (slug === undefined || file.path !== referenceSheetPath(slug) || file.sizeBytes > SHEET_MAX_BYTES) {
        continue;
      }
      const bytes = await this.files.readBytes(projectId, file.id);
      sheets.set(slug, bytes === undefined ? undefined : parseJson(bytes.toString("utf8")));
    }
    return groupReferenceFiles(files, sheets);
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
