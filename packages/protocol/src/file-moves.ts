import { z } from "zod";
import { FILE_LIST_MAX, FilePath, filePathProblem, type ProjectFile, type ProjectFileReference } from "./files.js";
import {
  appendReferenceHistory,
  isReferenceSheet,
  type ProjectReference,
  REFERENCE_LINKED_FILES_MAX,
  referencePrefix,
  type ReferenceSheet,
  referenceSheetPath,
  ReferenceSlug,
  referenceSlugOf,
} from "./references.js";

// Renaming and moving files and folders in Files. Folders only exist through the paths of their files, so both are the
// same operation: files get new paths, their IDs and bytes stay. Whatever points to a moved path follows it: the sheets
// of references (linked files and paths named in their texts), boards, chat attachments and open image reviews.

/** Maximum number of files and folders moved in one request. */
export const MOVE_ITEMS_MAX = 200;

/** One file (by ID) or one folder (by path) with its complete new path; renaming is a move within the same folder. */
export const MoveItem = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("file"), fileId: z.uuid(), to: FilePath }),
  z.object({ kind: z.literal("folder"), from: FilePath, to: FilePath }),
]);
export type MoveItem = z.infer<typeof MoveItem>;

/** Body of `POST …/files/move`: all items are moved, or none. */
export const MoveFilesRequest = z.object({ items: z.array(MoveItem).min(1).max(MOVE_ITEMS_MAX) });
export type MoveFilesRequest = z.infer<typeof MoveFilesRequest>;

export const MoveFilesResponse = z.object({
  /** How many files got a new path. */
  movedFiles: z.number().int().min(0),
  /** References whose sheet was updated because a path in it changed. */
  updatedReferences: z.array(z.object({ slug: ReferenceSlug, name: z.string() })),
});
export type MoveFilesResponse = z.infer<typeof MoveFilesResponse>;

/** Why a move is not possible; clients translate the code, the server sends `moveProblemText`. */
export type MoveProblemCode = "missing" | "exists" | "inside_itself" | "overlap" | "invalid_path" | "reference_sheet";

export interface MoveProblem {
  readonly code: MoveProblemCode;
  /** The path the problem is about. */
  readonly path: string;
}

/** A file with its old and new path. */
export interface FileMove {
  readonly id: string;
  readonly from: string;
  readonly to: string;
}

/** A moved file or folder as a rule for paths in texts. */
export interface PathRule {
  readonly kind: "file" | "folder";
  readonly from: string;
  readonly to: string;
}

export type MovePlan = { readonly ok: true; readonly moves: readonly FileMove[]; readonly rules: readonly PathRule[] } | { readonly ok: false; readonly problem: MoveProblem };

export function moveProblemText({ code, path }: MoveProblem): string {
  switch (code) {
    case "missing":
      return `"${path}" does not exist in Files (any more).`;
    case "exists":
      return `"${path}" already exists in Files.`;
    case "inside_itself":
      return `The folder "${path}" cannot be moved into itself.`;
    case "overlap":
      return `"${path}" is selected twice.`;
    case "invalid_path":
      return `"${path}": ${filePathProblem(path) ?? "The path is not valid."}`;
    case "reference_sheet":
      return `"${path}" is the sheet of a reference. Rename the reference's folder within references/ (lowercase letters, digits and dashes) instead.`;
  }
}

/** The slug if the path is the sheet of a reference (`references/<slug>/reference.json`). */
function slugOfSheet(path: string): ReferenceSlug | undefined {
  const slug = referenceSlugOf(path);
  return slug !== undefined && path === referenceSheetPath(slug) ? slug : undefined;
}

/**
 * Resolves the items to new paths for every file concerned and checks them against all files of the project. Nothing is
 * ever overwritten or merged: a target that exists is a problem. Items that already are at their target are skipped.
 */
export function planMoves(files: readonly Pick<ProjectFile, "id" | "path">[], items: readonly MoveItem[]): MovePlan {
  const fail = (code: MoveProblemCode, path: string): MovePlan => ({ ok: false, problem: { code, path } });
  const byId = new Map(files.map((file) => [file.id, file]));
  const paths = new Set<string>();
  const folders = new Set<string>();
  for (const { path } of files) {
    paths.add(path);
    for (let slash = path.lastIndexOf("/"); slash !== -1; slash = path.lastIndexOf("/", slash - 1)) {
      folders.add(path.slice(0, slash));
    }
  }
  const moves = new Map<string, FileMove>();
  const rules: PathRule[] = [];
  const targets = new Set<string>();
  for (const item of items) {
    const from = item.kind === "file" ? byId.get(item.fileId)?.path : item.from;
    if (from === undefined || (item.kind === "folder" && !folders.has(from))) {
      return fail("missing", item.kind === "file" ? item.to : item.from);
    }
    const { to } = item;
    if (from === to) {
      continue;
    }
    if (item.kind === "folder" && to.startsWith(`${from}/`)) {
      return fail("inside_itself", from);
    }
    if (paths.has(to) || folders.has(to) || targets.has(to)) {
      return fail("exists", to);
    }
    for (let slash = to.lastIndexOf("/"); slash > 0; slash = to.lastIndexOf("/", slash - 1)) {
      if (paths.has(to.slice(0, slash))) {
        return fail("exists", to.slice(0, slash));
      }
    }
    targets.add(to);
    rules.push({ kind: item.kind, from, to });
    const concerned = item.kind === "file" ? files.filter((file) => file.id === item.fileId) : files.filter((file) => file.path.startsWith(`${from}/`));
    for (const file of concerned) {
      if (moves.has(file.id)) {
        return fail("overlap", file.path);
      }
      const target = `${to}${file.path.slice(from.length)}`;
      if (filePathProblem(target) !== undefined) {
        return fail("invalid_path", target);
      }
      // The sheet makes a folder a reference: it only moves along with its folder, to another reference folder.
      if (slugOfSheet(file.path) !== undefined && slugOfSheet(target) === undefined) {
        return fail("reference_sheet", file.path);
      }
      moves.set(file.id, { id: file.id, from: file.path, to: target });
    }
  }
  return { ok: true, moves: [...moves.values()], rules };
}

// ---------------------------------------------------------------- Paths in texts

const NOT_BEFORE = "(?<![\\p{L}\\p{N}_/.-])";
const NOT_AFTER = "(?![\\p{L}\\p{N}_/-]|\\.[\\p{L}\\p{N}])";
const FOLDER_END = "(?=/|(?![\\p{L}\\p{N}_-]|\\.[\\p{L}\\p{N}]))";

function escapeRegExp(text: string): string {
  return text.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");
}

/**
 * Pattern that finds a path as a whole in a text. `undefined` if the path could be an ordinary word (a file at the top
 * level without an extension); a top-level folder only counts when a slash follows ("art/…").
 */
function pathPattern(kind: PathRule["kind"], path: string): string | undefined {
  const nested = path.includes("/");
  if (kind === "file") {
    return nested || path.includes(".") ? `${NOT_BEFORE}${escapeRegExp(path)}${NOT_AFTER}` : undefined;
  }
  return `${NOT_BEFORE}${escapeRegExp(path)}${nested ? FOLDER_END : "(?=/)"}`;
}

interface Replacement {
  readonly rule: PathRule;
  readonly needle: string;
  readonly value: string;
}

/** Replaces paths in one pass (so that a → b and b → c do not chain), longest path first; reports the rules used. */
function pathRewriter(replacements: readonly Replacement[]): { rewrite: (text: string, max: number) => string; used: Set<PathRule> } {
  const used = new Set<PathRule>();
  const usable = [...replacements]
    .sort((a, b) => b.needle.length - a.needle.length)
    .flatMap((replacement) => {
      const pattern = pathPattern(replacement.rule.kind, replacement.needle);
      return pattern === undefined ? [] : [{ ...replacement, pattern }];
    });
  if (usable.length === 0) {
    return { rewrite: (text) => text, used };
  }
  const expression = new RegExp(usable.map(({ pattern }) => `(${pattern})`).join("|"), "gu");
  return {
    used,
    rewrite: (text, max) => {
      const hits: PathRule[] = [];
      const next = text.replace(expression, (whole: string, ...groups: unknown[]) => {
        const hit = usable[groups.findIndex((group, index) => index < usable.length && group !== undefined)];
        if (hit === undefined) {
          return whole;
        }
        hits.push(hit.rule);
        return hit.value;
      });
      // A longer path must not make the sheet invalid; then the text stays as it is.
      if (next.length > max) {
        return text;
      }
      hits.forEach((rule) => used.add(rule));
      return next;
    },
  };
}

/** Whether a text names the path of a file. */
function namesPath(text: string, path: string): boolean {
  if (!text.includes(path)) {
    return false;
  }
  const pattern = pathPattern("file", path);
  return pattern !== undefined && new RegExp(pattern, "u").test(text);
}

// ---------------------------------------------------------------- References

/** Which files are used by which references. The history does not count: it tells what was, not what is in use. */
export function fileReferences(files: readonly Pick<ProjectFile, "id" | "path">[], references: readonly ProjectReference[]): ProjectFileReference[] {
  return references.flatMap(({ slug, sheet }) => {
    const prefix = referencePrefix(slug);
    const linked = new Set<string>(sheet?.linkedFiles);
    const text =
      sheet === null
        ? ""
        : [sheet.description, sheet.context, sheet.promptTemplate, ...sheet.traits, ...sheet.decisions.flatMap((decision) => [decision.decision, decision.reason])].join("\n");
    return files
      .filter((file) => file.path.startsWith(prefix) || linked.has(file.path) || namesPath(text, file.path))
      .slice(0, FILE_LIST_MAX)
      .map((file) => ({ fileId: file.id, slug, name: sheet?.name ?? slug }));
  });
}

export interface MovedReference {
  readonly slug: ReferenceSlug;
  readonly sheet: ReferenceSheet;
}

/**
 * The sheet of a reference after a move, or `undefined` if the move does not concern it:
 * - a file moved out of the reference's folder stays part of the reference as a linked file; back inside, the link goes;
 * - linked files and paths in the texts (also relative to the reference's folder) get their new path;
 * - the history notes the move; its older entries stay as they were.
 */
export function moveInReference(reference: { readonly slug: ReferenceSlug; readonly sheet: ReferenceSheet }, plan: { readonly moves: readonly FileMove[]; readonly rules: readonly PathRule[] }, at: string, by: string): MovedReference | undefined {
  const { sheet } = reference;
  const sheetMove = plan.moves.find((move) => move.from === referenceSheetPath(reference.slug));
  const slug = (sheetMove === undefined ? undefined : slugOfSheet(sheetMove.to)) ?? reference.slug;
  const before = referencePrefix(reference.slug);
  const after = referencePrefix(slug);

  const newPath = new Map(plan.moves.map((move) => [move.from, move.to]));
  const linkedFiles = [
    ...new Set([
      ...sheet.linkedFiles.map((path) => newPath.get(path) ?? path),
      ...plan.moves.filter((move) => move.from.startsWith(before) && !isReferenceSheet({ path: move.from })).map((move) => move.to),
    ]),
  ].filter((path) => !path.startsWith(after));

  const { rewrite, used } = pathRewriter(
    plan.rules.flatMap((rule) => {
      const full: Replacement = { rule, needle: rule.from, value: rule.to };
      return rule.from.startsWith(before)
        ? [full, { rule, needle: rule.from.slice(before.length), value: rule.to.startsWith(after) ? rule.to.slice(after.length) : rule.to }]
        : [full];
    }),
  );
  const next: ReferenceSheet = {
    ...sheet,
    description: rewrite(sheet.description, 2000),
    context: rewrite(sheet.context, 8000),
    traits: sheet.traits.map((trait) => rewrite(trait, 200)),
    decisions: sheet.decisions.map((decision) => ({ ...decision, decision: rewrite(decision.decision, 500), reason: rewrite(decision.reason, 1000) })),
    promptTemplate: rewrite(sheet.promptTemplate, 4000),
    linkedFiles,
  };
  const covers = (rule: PathRule, path: string): boolean => (rule.kind === "file" ? path === rule.from : path.startsWith(`${rule.from}/`));
  const relevant = plan.rules.filter(
    (rule) => used.has(rule) || `${rule.from}/`.startsWith(before) || `${rule.to}/`.startsWith(after) || sheet.linkedFiles.some((path) => covers(rule, path)),
  );
  if (relevant.length === 0) {
    return undefined;
  }
  const text = `Moved ${relevant.map((rule) => `${rule.from} → ${rule.to}`).join("; ")}`.slice(0, 1000);
  return { slug, sheet: appendReferenceHistory(next, [{ at, by, kind: "note", text }]) };
}

/** Whether a sheet links more files than allowed (checked before a move is saved). */
export function tooManyLinkedFiles(sheet: ReferenceSheet): boolean {
  return sheet.linkedFiles.length > REFERENCE_LINKED_FILES_MAX;
}
