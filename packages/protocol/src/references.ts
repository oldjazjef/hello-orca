import { z } from "zod";
import { FilePath, ProjectFile } from "./files.js";
import { IsoTimestamp } from "./workspaces.js";

// References of a project: anything work should stay consistent with across many tasks, e.g. a style guide, a brand, a
// character, a place, an object or a template. A reference is a folder in Files, `references/<slug>/`, with a sheet
// `reference.json` (description, background, fixed rules, decisions, palette, prompt template and the history of how it
// came to be) and any number of reference files next to it (images are shown as images; other files such as PDFs or text
// are listed).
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
/** A sheet larger than this is not read (server and runner). */
export const REFERENCE_SHEET_MAX_BYTES = 512 * 1024;
/** Maximum number of fixed rules of a reference. */
export const REFERENCE_RULES_MAX = 60;
/** Maximum number of decisions of a reference. */
export const REFERENCE_DECISIONS_MAX = 100;
/** Maximum number of history entries; when more come, the oldest are dropped. */
export const REFERENCE_HISTORY_MAX = 200;
/** Maximum number of files outside its folder that a reference links. */
export const REFERENCE_LINKED_FILES_MAX = 200;
/** How many of the latest history entries `read_reference` shows the agent. */
export const REFERENCE_TOOL_HISTORY_MAX = 30;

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

/** A decision about a reference: what was decided, why, when and by whom, so later tasks know how it came to be. */
export const ReferenceDecision = z.object({
  /** When it was decided; set by the server or tool when missing. */
  at: IsoTimestamp.default(() => new Date().toISOString()),
  /** Who decided (display name of a human, or "Agent (job #12)"). */
  by: z.string().trim().max(80).default(""),
  /** What was decided, e.g. "Mira wears no hat". */
  decision: z.string().trim().min(1).max(500),
  /** Why, e.g. "The hat hid the face in small sprites." */
  reason: z.string().trim().max(1000).default(""),
});
export type ReferenceDecision = z.infer<typeof ReferenceDecision>;

/** What a history entry records. */
export const ReferenceHistoryKind = z.enum(["created", "edited", "rule", "decision", "context", "file", "review", "note"]);
export type ReferenceHistoryKind = z.infer<typeof ReferenceHistoryKind>;

/** Fields of a sheet that an "edited" history entry can name. */
export const ReferenceSheetField = z.enum(["name", "kind", "description", "context", "rules", "decisions", "palette", "promptTemplate"]);
export type ReferenceSheetField = z.infer<typeof ReferenceSheetField>;

/** One step in the history of a reference (append-only; written by the server and the agent tool `record_reference`). */
export const ReferenceHistoryEntry = z.object({
  at: IsoTimestamp,
  by: z.string().trim().max(80).default(""),
  kind: ReferenceHistoryKind,
  /** Details: the rule, the decision, the file name, the review result or a note. */
  text: z.string().max(1000).default(""),
  /** For "edited": which fields changed. */
  fields: z.array(ReferenceSheetField).max(8).optional(),
});
export type ReferenceHistoryEntry = z.infer<typeof ReferenceHistoryEntry>;

/** Content of `reference.json`. */
export const ReferenceSheet = z.object({
  /** Format version of the sheet. */
  version: z.literal(1).default(1),
  /** Display name, e.g. "House style" or "Mira". */
  name: z.string().trim().min(1).max(80),
  kind: ReferenceKind,
  /** What this reference is and when it applies, in a few sentences. */
  description: z.string().max(2000).default(""),
  /** Background: where it comes from, goals, constraints, what was tried. Free text for humans and agents. */
  context: z.string().max(8000).default(""),
  /** Rules that must always hold, e.g. "1 px outline", "logo always top left", "red hair with fringe". */
  traits: z.array(z.string().trim().min(1).max(200)).max(REFERENCE_RULES_MAX).default([]),
  /** Decisions taken about it, oldest first (with reason, date and who). */
  decisions: z.array(ReferenceDecision).max(REFERENCE_DECISIONS_MAX).default([]),
  /** Only these colours may be used; empty = no fixed palette. */
  palette: z.array(HexColor).max(64).default([]),
  /** Prompt every task about this reference starts from; `{placeholders}` are filled per task. */
  promptTemplate: z.string().max(4000).default(""),
  /** Files that belong to the reference but lie outside its folder (moved elsewhere in Files), by path. */
  linkedFiles: z.array(FilePath).max(REFERENCE_LINKED_FILES_MAX).default([]),
  /** How the reference came to be, oldest first (at most `REFERENCE_HISTORY_MAX`, older entries are dropped). */
  history: z.array(ReferenceHistoryEntry).max(REFERENCE_HISTORY_MAX).default([]),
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
 * it from disk); a folder without a valid sheet still appears, with a problem text. Files a sheet links outside its
 * folder count as part of the reference if `files` contains them; links to deleted files are left out.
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
    const linkedPaths = new Set<string>(parsed?.data?.linkedFiles);
    const members = [...folder, ...files.filter((file) => linkedPaths.has(file.path) && !file.path.startsWith(referencePrefix(slug)))];
    const updatedAt = folder.map((file) => file.updatedAt).reduce((latest, at) => (at > latest ? at : latest));
    references.push({
      slug,
      sheet: parsed?.success === true ? parsed.data : null,
      problem: raw === undefined ? `${REFERENCE_SHEET_FILE} is missing.` : parsed?.success === true ? null : `${REFERENCE_SHEET_FILE} is not valid.`,
      images: members.filter(isReferenceImage),
      files: members.filter((file) => !isReferenceImage(file) && !isReferenceSheet(file)),
      updatedAt,
    });
  }
  return references
    .sort((a, b) => (a.sheet?.name ?? a.slug).localeCompare(b.sheet?.name ?? b.slug))
    .slice(0, REFERENCES_MAX);
}

/** Paths of all files that the sheets link outside their folders (invalid sheets are skipped). */
export function linkedFilePaths(sheets: ReadonlyMap<ReferenceSlug, unknown>): string[] {
  return [...new Set([...sheets.values()].flatMap((raw) => ReferenceSheet.safeParse(raw).data?.linkedFiles ?? []))];
}

/** Finds a reference by slug or (case-insensitive) display name. */
export function findReference(references: readonly ProjectReference[], wanted: string): ProjectReference | undefined {
  const needle = wanted.trim().toLowerCase();
  return references.find((reference) => reference.slug === needle) ?? references.find((reference) => reference.sheet?.name.toLowerCase() === needle);
}

// ---------------------------------------------------------------- Tools in the runner

/** Reference tools of the runner MCP; it implements them with the Files tools (`list_files`, `read_file`, `write_file`). */
export const ReferenceToolName = z.enum(["list_references", "read_reference", "record_reference"]);
export type ReferenceToolName = z.infer<typeof ReferenceToolName>;

/** Input of `read_reference`. */
export const ReadReferenceToolInput = z.object({
  /** Slug (folder name) or display name of the reference. */
  reference: z.string().min(1).max(80),
  /** Values for the placeholders of the prompt template, e.g. `{ "pose": "running" }`. */
  values: z.record(z.string().max(40), z.string().max(500)).optional(),
});
export type ReadReferenceToolInput = z.infer<typeof ReadReferenceToolInput>;

/** Input of `record_reference`: adds a decision, a rule, background or a note to a reference (at least one). */
export const RecordReferenceFields = z.object({
  /** Slug (folder name) or display name of the reference. */
  reference: z.string().min(1).max(80),
  /** A decision, e.g. from a human in the chat or a review: what and why. */
  decision: z.object({ decision: z.string().trim().min(1).max(500), reason: z.string().trim().max(1000).optional() }).optional(),
  /** A new fixed rule that must always hold from now on. */
  rule: z.string().trim().min(1).max(200).optional(),
  /** Background to add to the context (appended as a new paragraph). */
  context: z.string().trim().min(1).max(2000).optional(),
  /** A note for the history, e.g. what was made with the reference and how it turned out. */
  note: z.string().trim().min(1).max(1000).optional(),
});
export const RecordReferenceInput = RecordReferenceFields.refine(
  (input) => input.decision !== undefined || input.rule !== undefined || input.context !== undefined || input.note !== undefined,
  { error: "Give at least one of decision, rule, context or note." },
);
export type RecordReferenceInput = z.infer<typeof RecordReferenceInput>;

/** Adds history entries and keeps only the latest `REFERENCE_HISTORY_MAX`. */
export function appendReferenceHistory(sheet: ReferenceSheet, entries: readonly ReferenceHistoryEntry[]): ReferenceSheet {
  return { ...sheet, history: [...sheet.history, ...entries].slice(-REFERENCE_HISTORY_MAX) };
}

/**
 * Applies `record_reference` to a sheet: the decision, rule and context go into their fields and every change also into
 * the history. Returns an error text instead if a limit would be exceeded.
 */
export function applyReferenceRecord(sheet: ReferenceSheet, record: Omit<RecordReferenceInput, "reference">, at: string, by: string): { ok: true; sheet: ReferenceSheet } | { ok: false; error: string } {
  const history: ReferenceHistoryEntry[] = [];
  let next: ReferenceSheet = sheet;
  if (record.decision !== undefined) {
    if (next.decisions.length >= REFERENCE_DECISIONS_MAX) {
      return { ok: false, error: `The reference already has ${String(REFERENCE_DECISIONS_MAX)} decisions; ask a human to consolidate them in Files → References.` };
    }
    const decision: ReferenceDecision = { at, by, decision: record.decision.decision, reason: record.decision.reason ?? "" };
    next = { ...next, decisions: [...next.decisions, decision] };
    history.push({ at, by, kind: "decision", text: decision.decision });
  }
  if (record.rule !== undefined && !next.traits.includes(record.rule)) {
    if (next.traits.length >= REFERENCE_RULES_MAX) {
      return { ok: false, error: `The reference already has ${String(REFERENCE_RULES_MAX)} rules; ask a human to consolidate them in Files → References.` };
    }
    next = { ...next, traits: [...next.traits, record.rule] };
    history.push({ at, by, kind: "rule", text: record.rule });
  }
  if (record.context !== undefined) {
    const context = next.context === "" ? record.context : `${next.context}\n\n${record.context}`;
    if (context.length > 8000) {
      return { ok: false, error: "The context would get longer than 8000 characters; ask a human to shorten it in Files → References." };
    }
    next = { ...next, context };
    history.push({ at, by, kind: "context", text: record.context.slice(0, 1000) });
  }
  if (record.note !== undefined) {
    history.push({ at, by, kind: "note", text: record.note });
  }
  return { ok: true, sheet: appendReferenceHistory(next, history) };
}

/**
 * History entries for a sheet saved by a human: "created" for a new sheet, one entry per new rule and new decision,
 * and one "edited" entry naming the other changed fields. Empty if nothing changed.
 */
export function sheetChangeHistory(before: ReferenceSheet | null, after: ReferenceSheet, at: string, by: string): ReferenceHistoryEntry[] {
  if (before === null) {
    return [
      { at, by, kind: "created", text: after.name },
      ...after.decisions.map((decision): ReferenceHistoryEntry => ({ at, by, kind: "decision", text: decision.decision })),
    ];
  }
  const entries: ReferenceHistoryEntry[] = [];
  const fields: ReferenceSheetField[] = [];
  const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
  for (const field of ["name", "kind", "description", "context", "palette", "promptTemplate"] as const) {
    if (!same(before[field], after[field])) {
      fields.push(field);
    }
  }
  const addedRules = after.traits.filter((rule) => !before.traits.includes(rule));
  entries.push(...addedRules.map((rule): ReferenceHistoryEntry => ({ at, by, kind: "rule", text: rule })));
  if (before.traits.some((rule) => !after.traits.includes(rule)) || (addedRules.length === 0 && !same(before.traits, after.traits))) {
    fields.push("rules");
  }
  const key = (decision: ReferenceDecision): string => `${decision.at}|${decision.decision}`;
  const beforeKeys = new Set(before.decisions.map(key));
  const afterKeys = new Set(after.decisions.map(key));
  const addedDecisions = after.decisions.filter((decision) => !beforeKeys.has(key(decision)));
  entries.push(...addedDecisions.map((decision): ReferenceHistoryEntry => ({ at, by, kind: "decision", text: decision.decision })));
  const changedDecisions = before.decisions.some((decision) => !afterKeys.has(key(decision))) || !same(before.decisions, after.decisions.filter((decision) => beforeKeys.has(key(decision))));
  if (changedDecisions) {
    fields.push("decisions");
  }
  if (fields.length > 0) {
    entries.push({ at, by, kind: "edited", text: "", fields: ReferenceSheetField.options.filter((field) => fields.includes(field)) });
  }
  return entries;
}

/** The decisions, context and latest history of a sheet as text for an agent (empty parts left out). */
export function referenceStoryText(sheet: ReferenceSheet, historyMax: number = REFERENCE_TOOL_HISTORY_MAX): string[] {
  const day = (at: string): string => at.slice(0, 10);
  const who = (by: string): string => (by === "" ? "" : ` by ${by}`);
  const lines: string[] = [];
  if (sheet.context !== "") {
    lines.push(`Background:\n${sheet.context}`);
  }
  if (sheet.decisions.length > 0) {
    lines.push(
      `Decisions (respect them; they explain why the reference is as it is):\n${sheet.decisions
        .map((decision) => `- ${day(decision.at)}${who(decision.by)}: ${decision.decision}${decision.reason === "" ? "" : ` (why: ${decision.reason})`}`)
        .join("\n")}`,
    );
  }
  const recent = sheet.history.slice(-historyMax);
  if (recent.length > 0) {
    const describe = (entry: ReferenceHistoryEntry): string =>
      entry.kind === "edited" ? `edited ${(entry.fields ?? []).join(", ")}` : entry.text === "" ? entry.kind : `${entry.kind}: ${entry.text}`;
    lines.push(
      `History${sheet.history.length > recent.length ? ` (latest ${String(recent.length)} of ${String(sheet.history.length)})` : ""}:\n${recent
        .map((entry) => `- ${entry.at.slice(0, 16).replace("T", " ")}${who(entry.by)}: ${describe(entry)}`)
        .join("\n")}`,
    );
  }
  return lines;
}
