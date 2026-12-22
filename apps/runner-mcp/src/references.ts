import { randomUUID } from "node:crypto";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import {
  applyReferenceRecord,
  contextMentionHint,
  extractContextMentions,
  fillTemplate,
  findReference,
  groupReferenceFiles,
  linkedFilePaths,
  type ProjectFile,
  type ProjectReference,
  ReadReferenceToolInput,
  RecordReferenceInput,
  REFERENCE_SHEET_MAX_BYTES,
  REFERENCE_TOOL_IMAGE_MAX_BYTES,
  REFERENCE_TOOL_IMAGES_MAX,
  REFERENCES_DIR,
  type ReferenceSheet,
  referenceSheetPath,
  referenceSlugOf,
  type ReferenceSlug,
  referenceStoryText,
  templatePlaceholders,
} from "@orca/protocol";
import type { AgentCaller } from "./socket-client.js";

type Outcome<T> = { ok: true; value: T } | { ok: false; error: string };

function failure(error: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: error }] };
}

/** Fetches a file from Files into the staging folder and returns its path there (the caller removes it). */
async function stage(caller: AgentCaller, filesDir: string, path: string): Promise<Outcome<string>> {
  const outcome = await caller.call({ tool: "read_file", input: { path } });
  if (!outcome.ok) {
    return outcome;
  }
  if (outcome.result.tool !== "read_file") {
    return { ok: false, error: "Unexpected answer of the host." };
  }
  return { ok: true, value: join(filesDir, outcome.result.staged) };
}

/** All references of the project, read through the Files tools. */
export async function loadReferences(caller: AgentCaller, filesDir: string): Promise<Outcome<ProjectReference[]>> {
  const listed = await caller.call({ tool: "list_files", input: { prefix: `${REFERENCES_DIR}/` } });
  if (!listed.ok) {
    return listed;
  }
  if (listed.result.tool !== "list_files") {
    return { ok: false, error: "Unexpected answer of the host." };
  }
  const files: ProjectFile[] = listed.result.files;
  const sheets = new Map<ReferenceSlug, unknown>();
  for (const file of files) {
    const slug = referenceSlugOf(file.path);
    if (slug === undefined || file.path !== referenceSheetPath(slug) || file.sizeBytes > REFERENCE_SHEET_MAX_BYTES) {
      continue;
    }
    const staged = await stage(caller, filesDir, file.path);
    if (!staged.ok) {
      continue;
    }
    try {
      const sheet: unknown = JSON.parse(await readFile(staged.value, "utf8"));
      sheets.set(slug, sheet);
    } catch {
      sheets.set(slug, null);
    } finally {
      await rm(staged.value, { force: true });
    }
  }
  // Files that a sheet links outside its folder; a link to a deleted file finds nothing.
  const linked: ProjectFile[] = [];
  for (const path of linkedFilePaths(sheets)) {
    const found = await caller.call({ tool: "list_files", input: { prefix: path } });
    const file = found.ok && found.result.tool === "list_files" ? found.result.files.find((entry) => entry.path === path) : undefined;
    if (file !== undefined && !files.some((entry) => entry.id === file.id)) {
      linked.push(file);
    }
  }
  return { ok: true, value: groupReferenceFiles([...files, ...linked], sheets) };
}

/** Target for a reference file in the container; files of the same name from different folders get a number. */
function freeTarget(dir: string, path: string, taken: Set<string>): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  const [stem, extension] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  let target = join(dir, name);
  for (let counter = 2; taken.has(target); counter += 1) {
    target = join(dir, `${stem}-${String(counter)}${extension}`);
  }
  taken.add(target);
  return target;
}

/** `list_references`: name, kind and number of images and other files of every reference. */
export async function listReferences(caller: AgentCaller, filesDir: string | undefined, unavailable: string): Promise<CallToolResult> {
  if (filesDir === undefined) {
    return failure(unavailable);
  }
  const loaded = await loadReferences(caller, filesDir);
  if (!loaded.ok) {
    return failure(loaded.error);
  }
  if (loaded.value.length === 0) {
    return { content: [{ type: "text", text: "The project has no references yet (folder references/ in Files is empty)." }] };
  }
  const list = loaded.value.map((reference) => ({
    slug: reference.slug,
    name: reference.sheet?.name ?? reference.slug,
    kind: reference.sheet?.kind ?? null,
    images: reference.images.length,
    ...(reference.files.length === 0 ? {} : { files: reference.files.length }),
    ...(reference.problem === null ? {} : { problem: reference.problem }),
  }));
  return { content: [{ type: "text", text: JSON.stringify(list, null, 1) }] };
}

/** What the sheet points to with `@ref:`, `@board:`, `@file:` and `@job:` and how to open it; `undefined` without any. */
function mentionsNote(sheet: ReferenceSheet, slug: ReferenceSlug): string | undefined {
  const texts = [sheet.description, sheet.context, ...sheet.traits, ...sheet.decisions.flatMap((decision) => [decision.decision, decision.reason]), sheet.promptTemplate];
  const mentions = extractContextMentions(texts.join("\n")).filter((mention) => mention.kind !== "ref" || mention.key !== slug);
  return mentions.length === 0 ? undefined : `The reference points to these items of the project; open those that matter for your task:\n${mentions.map(contextMentionHint).join("\n")}`;
}

/**
 * `read_reference`: the sheet as text (with the filled prompt template), the reference images as image content for the
 * model, and all reference files (images and others) in the container (`<readDir>/references/<slug>/…`) for tools.
 */
export async function readReference(caller: AgentCaller, filesDir: string | undefined, readDir: string, unavailable: string, input: unknown): Promise<CallToolResult> {
  const parsed = ReadReferenceToolInput.safeParse(input);
  if (!parsed.success) {
    return failure(parsed.error.issues.map((issue) => issue.message).join(" "));
  }
  if (filesDir === undefined) {
    return failure(unavailable);
  }
  const loaded = await loadReferences(caller, filesDir);
  if (!loaded.ok) {
    return failure(loaded.error);
  }
  const reference = findReference(loaded.value, parsed.data.reference);
  if (reference === undefined) {
    const known = loaded.value.map((entry) => entry.slug).join(", ");
    return failure(`There is no reference "${parsed.data.reference}". ${known === "" ? "The project has no references." : `Known: ${known}.`}`);
  }
  if (reference.sheet === null) {
    return failure(`The reference "${reference.slug}" has no valid sheet: ${reference.problem ?? "unknown problem"}`);
  }
  const sheet = reference.sheet;
  const values = parsed.data.values ?? {};
  const placeholders = templatePlaceholders(sheet.promptTemplate);
  const open = placeholders.filter((name) => values[name] === undefined);
  const content: CallToolResult["content"] = [];
  const saved: string[] = [];
  const skipped: string[] = [];
  const targetDir = join(readDir, REFERENCES_DIR, reference.slug);
  await mkdir(targetDir, { recursive: true });
  const others: string[] = [];
  const taken = new Set<string>();
  for (const file of reference.files) {
    const staged = await stage(caller, filesDir, file.path);
    if (!staged.ok) {
      skipped.push(`${file.path} (${staged.error})`);
      continue;
    }
    try {
      const target = freeTarget(targetDir, file.path, taken);
      await copyFile(staged.value, target);
      others.push(target);
    } finally {
      await rm(staged.value, { force: true });
    }
  }
  for (const [index, image] of reference.images.entries()) {
    const staged = await stage(caller, filesDir, image.path);
    if (!staged.ok) {
      skipped.push(`${image.path} (${staged.error})`);
      continue;
    }
    try {
      const target = freeTarget(targetDir, image.path, taken);
      await copyFile(staged.value, target);
      saved.push(target);
      if (index < REFERENCE_TOOL_IMAGES_MAX && image.sizeBytes <= REFERENCE_TOOL_IMAGE_MAX_BYTES) {
        content.push({ type: "image", data: (await readFile(staged.value)).toString("base64"), mimeType: image.mimeType });
      }
    } finally {
      await rm(staged.value, { force: true });
    }
  }
  const lines = [
    `Reference "${sheet.name}" (${sheet.kind}, slug ${reference.slug}).`,
    sheet.description === "" ? undefined : `Description: ${sheet.description}`,
    sheet.traits.length === 0 ? undefined : `Fixed rules (always keep these):\n${sheet.traits.map((trait) => `- ${trait}`).join("\n")}`,
    ...referenceStoryText(sheet),
    sheet.palette.length === 0 ? undefined : `Palette (use only these colours): ${sheet.palette.join(", ")}`,
    sheet.promptTemplate === "" ? undefined : `Prompt template${open.length > 0 ? ` (open placeholders: ${open.map((name) => `{${name}}`).join(", ")})` : ""}:\n${fillTemplate(sheet.promptTemplate, values)}`,
    saved.length === 0 ? "The reference has no images." : `Reference images (shown above, also in the container):\n${saved.map((path) => `- ${path}`).join("\n")}`,
    others.length === 0 ? undefined : `Other reference files (read them, e.g. guides or templates):\n${others.map((path) => `- ${path}`).join("\n")}`,
    mentionsNote(sheet, reference.slug),
    skipped.length === 0 ? undefined : `Not fetched: ${skipped.join("; ")}`,
  ].filter((line): line is string => line !== undefined);
  content.push({ type: "text", text: lines.join("\n\n") });
  return { content };
}

/**
 * `record_reference`: adds a decision, a rule, background or a note to a reference's sheet and its history, so that
 * later tasks know how the reference came to be. Reads `reference.json`, changes it and writes it back through Files.
 */
export async function recordReference(caller: AgentCaller, filesDir: string | undefined, unavailable: string, by: string, input: unknown): Promise<CallToolResult> {
  const parsed = RecordReferenceInput.safeParse(input);
  if (!parsed.success) {
    return failure(parsed.error.issues.map((issue) => issue.message).join(" "));
  }
  if (filesDir === undefined) {
    return failure(unavailable);
  }
  const loaded = await loadReferences(caller, filesDir);
  if (!loaded.ok) {
    return failure(loaded.error);
  }
  const reference = findReference(loaded.value, parsed.data.reference);
  if (reference === undefined) {
    const known = loaded.value.map((entry) => entry.slug).join(", ");
    return failure(`There is no reference "${parsed.data.reference}". ${known === "" ? "The project has no references." : `Known: ${known}.`}`);
  }
  if (reference.sheet === null) {
    return failure(`The reference "${reference.slug}" has no valid sheet: ${reference.problem ?? "unknown problem"}`);
  }
  const { decision, rule, context, note } = parsed.data;
  const record = { decision, rule, context, note };
  const applied = applyReferenceRecord(reference.sheet, record, new Date().toISOString(), by);
  if (!applied.ok) {
    return failure(applied.error);
  }
  const staged = randomUUID();
  const stagedPath = join(filesDir, staged);
  try {
    await writeFile(stagedPath, `${JSON.stringify(applied.sheet, null, 2)}\n`, "utf8");
    const outcome = await caller.call({ tool: "write_file", input: { path: referenceSheetPath(reference.slug), staged } });
    if (!outcome.ok) {
      return failure(outcome.error);
    }
  } finally {
    await rm(stagedPath, { force: true });
  }
  const added = [
    record.decision === undefined ? undefined : "the decision",
    record.rule === undefined ? undefined : reference.sheet.traits.includes(record.rule) ? undefined : "the rule",
    record.context === undefined ? undefined : "the background",
    record.note === undefined ? undefined : "the note",
  ].filter((part): part is string => part !== undefined);
  return { content: [{ type: "text", text: `Recorded ${added.length === 0 ? "nothing new (the rule already exists)" : added.join(", ")} in reference "${reference.sheet.name}" (${referenceSheetPath(reference.slug)}).` }] };
}
