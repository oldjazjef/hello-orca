import { Inject, Injectable, NotFoundException } from "@nestjs/common";
import {
  groupReferenceFiles,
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
 * References of a project (character sheets, style guides): folders `references/<slug>/` in Files with a sheet
 * `reference.json` and images. Images are uploaded and deleted through Files; this service reads and writes the
 * sheets and lists the references.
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

  /** Deletes the reference folder with its sheet and all images. */
  async removeByMember(workspaceId: string, projectId: string, slug: ReferenceSlug): Promise<void> {
    await requireProject(this.db, workspaceId, projectId);
    if ((await this.files.removeByPrefix(projectId, referencePrefix(slug))) === 0) {
      throw new NotFoundException("Reference not found.");
    }
  }

  /** Short list for the job prompt: only references with a valid sheet. */
  async summaries(projectId: string): Promise<ReferenceSummary[]> {
    return (await this.list(projectId)).flatMap((reference) =>
      reference.sheet === null ? [] : [{ slug: reference.slug, name: reference.sheet.name, kind: reference.sheet.kind, imageCount: reference.images.length }],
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
