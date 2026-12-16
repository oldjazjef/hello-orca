import { z } from "zod";
import { ProjectFile } from "./files.js";
import { IsoTimestamp } from "./workspaces.js";

// References of a project: anything work should stay consistent with across many tasks, e.g. a style guide, a brand, a
// character, a place, an object or a template. A reference is a folder in Files, `references/<slug>/`, with a sheet
// `reference.json` (description, fixed rules, palette, prompt template) and any number of reference files next to it
// (images are shown as images; other files such as PDFs or text are listed).
// Because it lives in Files, agents and humans already see it there and on the board; the server only reads and
// validates the sheets, and agents fetch a whole reference (sheet + images) with the MCP tool `read_reference`.

/** Folder in Files that holds all references. */
export const REFERENCES_DIR = "references";
/** File name of the sheet inside a reference folder. */
export const REFERENCE_SHEET_FILE = "reference.json";
/** Maximum number of references of a project. */
export const REFERENCES_MAX = 100;
/** Maximum number of images of a reference that `read_reference` hands to the agent. */
export const REFERENCE_TOOL_IMAGES_MAX = 8;
/** Largest image that `read_reference` hands to the agent as image content (bigger ones stay files only). */
export const REFERENCE_TOOL_IMAGE_MAX_BYTES = 4 * 1024 * 1024;

/** Kind of a reference (only a label; every kind works the same way). */
export const ReferenceKind = z.enum(["style", "brand", "character", "place", "object", "template", "other"]);
export type ReferenceKind = z.infer<typeof ReferenceKind>;

/** Folder name of a reference: lowercase letters, digits and dashes, e.g. `mira` or `old-bob`. */
export const ReferenceSlug = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/, { error: "Use lowercase letters, digits and dashes only (e.g. \"old-bob\")." });
export type ReferenceSlug = z.infer<typeof ReferenceSlug>;

/** Colour as `#rrggbb`, stored in lowercase. */
export const HexColor = z
  .string()
  .regex(/^#[0-9a-f]{6}$/i, { error: "A colour must look like #rrggbb." })
  .transform((color) => color.toLowerCase());
export type HexColor = z.infer<typeof HexColor>;

/** Content of `reference.json`. */
export const ReferenceSheet = z.object({
  /** Format version of the sheet. */
  version: z.literal(1).default(1),
  /** Display name, e.g. "House style" or "Mira". */
  name: z.string().trim().min(1).max(80),
  kind: ReferenceKind,
  /** What this reference is and when it applies, in a few sentences. */
  description: z.string().max(2000).default(""),
  /** Rules that must always hold, e.g. "1 px outline", "logo always top left", "red hair with fringe". */
  traits: z.array(z.string().trim().min(1).max(200)).max(30).default([]),
  /** Only these colours may be used; empty = no fixed palette. */
  palette: z.array(HexColor).max(64).default([]),
  /** Prompt every task about this reference starts from; `{placeholders}` are filled per task. */
  promptTemplate: z.string().max(4000).default(""),
});
export type ReferenceSheet = z.infer<typeof ReferenceSheet>;
/** Sheet as it is written (defaults may be omitted). */
export type ReferenceSheetInput = z.input<typeof ReferenceSheet>;

/** A reference with its sheet, images and other files (as files in Files). */
export const ProjectReference = z.object({
  slug: ReferenceSlug,
  /** `null` if the folder has no valid sheet (yet); `problem` then says why. */
  sheet: ReferenceSheet.nullable(),
  problem: z.string().nullable(),
  images: z.array(ProjectFile),
  /** Other reference files (PDF, text, …), without the sheet. */
  files: z.array(ProjectFile).default([]),
  updatedAt: IsoTimestamp,
});
export type ProjectReference = z.infer<typeof ProjectReference>;

export const ProjectReferenceListResponse = z.object({ references: z.array(ProjectReference).max(REFERENCES_MAX) });
export type ProjectReferenceListResponse = z.infer<typeof ProjectReferenceListResponse>;

/** Short form for the job prompt: which references exist. */
export const ReferenceSummary = z.object({
  slug: ReferenceSlug,
  name: z.string().max(80),
  kind: ReferenceKind,
  imageCount: z.number().int().min(0),
  fileCount: z.number().int().min(0).default(0),
});
export type ReferenceSummary = z.infer<typeof ReferenceSummary>;

/** Path of the sheet of a reference. */
export function referenceSheetPath(slug: ReferenceSlug): string {
  return `${REFERENCES_DIR}/${slug}/${REFERENCE_SHEET_FILE}`;
}

/** Folder prefix of a reference (with a trailing slash). */
export function referencePrefix(slug: ReferenceSlug): string {
  return `${REFERENCES_DIR}/${slug}/`;
}

/** Slug of the reference a path in Files belongs to; `undefined` outside `references/<slug>/…`. */
export function referenceSlugOf(path: string): ReferenceSlug | undefined {
  const [dir, slug, ...rest] = path.split("/");
  if (dir !== REFERENCES_DIR || slug === undefined || rest.length === 0) {
    return undefined;
  }
  return ReferenceSlug.safeParse(slug).success ? slug : undefined;
}

/** Suggested slug for a name, e.g. "Old Bob" → "old-bob"; `undefined` if nothing usable remains. */
export function slugifyReferenceName(name: string): ReferenceSlug | undefined {
  const slug = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/ß/g, "ss")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/, "");
  return ReferenceSlug.safeParse(slug).success ? slug : undefined;
}

/** Image types a reference image may have. */
export const REFERENCE_IMAGE_TYPES: readonly string[] = ["image/png", "image/jpeg", "image/gif", "image/webp"];

/** Whether a file is the sheet of a reference. */
export function isReferenceSheet(file: Pick<ProjectFile, "path">): boolean {
  return file.path.endsWith(`/${REFERENCE_SHEET_FILE}`);
}

/** Whether a file in a reference folder is a reference image. */
export function isReferenceImage(file: Pick<ProjectFile, "path" | "mimeType">): boolean {
  return REFERENCE_IMAGE_TYPES.includes(file.mimeType) && !file.path.endsWith(`/${REFERENCE_SHEET_FILE}`);
}

/** Names of the `{placeholders}` in a prompt template, in order, without duplicates. */
export function templatePlaceholders(template: string): string[] {
  const names: string[] = [];
  for (const match of template.matchAll(/\{([a-zA-Z0-9_-]{1,40})\}/g)) {
    const name = match[1];
    if (name !== undefined && !names.includes(name)) {
      names.push(name);
    }
  }
  return names;
}

/** Fills the placeholders of a template; unknown placeholders stay as they are. */
export function fillTemplate(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(/\{([a-zA-Z0-9_-]{1,40})\}/g, (whole, name: string) => values[name] ?? whole);
}

/**
 * Groups files under `references/` into references. The sheet's content is passed in by the caller (the server reads
 * it from disk); a folder without a valid sheet still appears, with a problem text.
 */
export function groupReferenceFiles(files: readonly ProjectFile[], sheets: ReadonlyMap<ReferenceSlug, unknown>): ProjectReference[] {
  const bySlug = new Map<ReferenceSlug, ProjectFile[]>();
  for (const file of files) {
    const slug = referenceSlugOf(file.path);
    if (slug !== undefined) {
      bySlug.set(slug, [...(bySlug.get(slug) ?? []), file]);
    }
  }
  const references: ProjectReference[] = [];
  for (const [slug, folder] of bySlug) {
    const raw = sheets.get(slug);
    const parsed = raw === undefined ? undefined : ReferenceSheet.safeParse(raw);
    const updatedAt = folder.map((file) => file.updatedAt).reduce((latest, at) => (at > latest ? at : latest));
    references.push({
      slug,
      sheet: parsed?.success === true ? parsed.data : null,
      problem: raw === undefined ? `${REFERENCE_SHEET_FILE} is missing.` : parsed?.success === true ? null : `${REFERENCE_SHEET_FILE} is not valid.`,
      images: folder.filter(isReferenceImage),
      files: folder.filter((file) => !isReferenceImage(file) && !isReferenceSheet(file)),
      updatedAt,
    });
  }
  return references
    .sort((a, b) => (a.sheet?.name ?? a.slug).localeCompare(b.sheet?.name ?? b.slug))
    .slice(0, REFERENCES_MAX);
}

/** Finds a reference by slug or (case-insensitive) display name. */
export function findReference(references: readonly ProjectReference[], wanted: string): ProjectReference | undefined {
  const needle = wanted.trim().toLowerCase();
  return references.find((reference) => reference.slug === needle) ?? references.find((reference) => reference.sheet?.name.toLowerCase() === needle);
}

// ---------------------------------------------------------------- Tools in the runner

/** Reference tools of the runner MCP; it implements them with the Files tools (`list_files`, `read_file`). */
export const ReferenceToolName = z.enum(["list_references", "read_reference"]);
export type ReferenceToolName = z.infer<typeof ReferenceToolName>;

/** Input of `read_reference`. */
export const ReadReferenceToolInput = z.object({
  /** Slug (folder name) or display name of the reference. */
  reference: z.string().min(1).max(80),
  /** Values for the placeholders of the prompt template, e.g. `{ "pose": "running" }`. */
  values: z.record(z.string().max(40), z.string().max(500)).optional(),
});
export type ReadReferenceToolInput = z.infer<typeof ReadReferenceToolInput>;
