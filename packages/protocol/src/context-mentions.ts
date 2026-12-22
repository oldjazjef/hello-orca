import { z } from "zod";
import { JobStatus } from "./host.js";
import { ReferenceKind } from "./references.js";

// Context mentions in chat messages, prompts (teams, agents, coordinator, schedules, project memory) and references:
// @ref:<slug>, @board:<key>, @file:<path>, @job:<number>.

/**
 * What a context mention points to: a reference (`@ref:<slug>`), a board (`@board:<key>`), a file in Files
 * (`@file:<path>`, quoted if the path has spaces: `@file:"drafts/my logo.png"`) or a job (`@job:<number>`).
 * Unlike `@handle` it starts nothing: the server adds what it points to as context for the agent or coordinator.
 */
export const ContextMentionKind = z.enum(["ref", "board", "file", "job"]);
export type ContextMentionKind = z.infer<typeof ContextMentionKind>;

/** A suggestion for a context mention: `@<kind>:<key>` is inserted. */
export const ContextMentionCandidate = z.object({
  kind: ContextMentionKind,
  /** The part after the colon: reference slug, board key (see `boardMentionKey`), path in Files or job number. */
  key: z.string(),
  /** Display name: reference name, board name, file name, or the job's short title. */
  label: z.string(),
  /** Help text in English: the kind of a reference, the number of elements of a board, or a job's agent; `null` for a file. */
  detail: z.string().nullable(),
  /** For `ref`: the kind of the reference (`null` if its sheet is invalid); otherwise `null`. */
  referenceKind: ReferenceKind.nullable(),
  /** For `board`: number of elements; otherwise `null`. */
  elementCount: z.number().int().min(0).nullable(),
  /** For `job`: status of its latest attempt; otherwise `null`. */
  jobStatus: JobStatus.nullable(),
});
export type ContextMentionCandidate = z.infer<typeof ContextMentionCandidate>;

/** Response of `GET .../context-mention-candidates`: references, boards, the newest jobs and, with `?files=true`, the newest files. */
export const ContextMentionCandidateListResponse = z.object({ candidates: z.array(ContextMentionCandidate) });
export type ContextMentionCandidateListResponse = z.infer<typeof ContextMentionCandidateListResponse>;

/** At most this many jobs are suggested (the newest; older ones can still be typed as `@job:<number>`). */
export const CONTEXT_MENTION_JOBS_MAX = 100;

/** At most this many files are suggested (the last changed; others can still be typed as `@file:<path>`). */
export const CONTEXT_MENTION_FILES_MAX = 500;

/** At most this many context mentions of a message are resolved for the agent. */
export const CONTEXT_MENTIONS_MAX = 10;

/**
 * `@ref:<slug>`, `@board:<key>`, `@job:<number>` (also `@job:#12`), `@file:<path>` and `@file:"<path with spaces>"` at the
 * start of a word.
 */
const CONTEXT_MENTION_PATTERN = /(?<![\w@/.-])@(?:(ref|board|job):#?([a-z0-9][a-z0-9-]{0,79})|file:(?:"([^"\n]{1,512})"|([^\s"]{1,512})))/gi;

/** Punctuation after an unquoted path belongs to the sentence, not to the path. */
const PATH_TRAILING_PUNCTUATION = /[.,;:!?)\]}>'`*_]+$/;

/** A context mention in a message text. */
export interface ContextMention {
  readonly kind: ContextMentionKind;
  readonly key: string;
}

/**
 * The context mentions of a text, without duplicates, in order of appearance. Keys are lowercase except paths, which
 * keep their case. Server, web and app agree.
 */
export function extractContextMentions(body: string): ContextMention[] {
  const found: ContextMention[] = [];
  for (const match of body.matchAll(CONTEXT_MENTION_PATTERN)) {
    const mention = mentionOf(match);
    if (mention !== undefined && !found.some((entry) => entry.kind === mention.kind && entry.key === mention.key)) {
      found.push(mention);
    }
  }
  return found;
}

function mentionOf(match: RegExpMatchArray): ContextMention | undefined {
  if (match[1] === undefined) {
    const path = match[3]?.trim() ?? (match[4] ?? "").replace(PATH_TRAILING_PUNCTUATION, "");
    return path === "" ? undefined : { kind: "file", key: path };
  }
  const kind = ContextMentionKind.parse(match[1].toLowerCase());
  const key = (match[2] ?? "").toLowerCase().replace(/-+$/, "");
  return key === "" || (kind === "job" && !/^\d+$/.test(key)) ? undefined : { kind, key };
}

/** The mention without the `@`, e.g. `ref:mira`; a path that would not be read back as typed is quoted. */
export function contextMentionToken(mention: ContextMention): string {
  const quoted = mention.kind === "file" && (/\s/.test(mention.key) || PATH_TRAILING_PUNCTUATION.test(mention.key));
  return quoted ? `${mention.kind}:"${mention.key}"` : `${mention.kind}:${mention.key}`;
}

/**
 * How an agent opens what a mention points to, when only the text is known (e.g. inside a reference sheet, which the
 * runner reads without the project's data). `board_read` and `board_view` accept the key of a board mention.
 */
export function contextMentionHint(mention: ContextMention): string {
  const token = `@${contextMentionToken(mention)}`;
  switch (mention.kind) {
    case "ref":
      return `- ${token}: another reference; read it with mcp__orca__read_reference (reference: ${JSON.stringify(mention.key)}).`;
    case "board":
      return `- ${token}: a board; look at it with mcp__orca__board_view and read it with mcp__orca__board_read (board: ${JSON.stringify(mention.key)}).`;
    case "file":
      return `- ${token}: a file in Files; fetch it with mcp__orca__read_file (path: ${JSON.stringify(mention.key)}).`;
    case "job":
      return `- ${token}: job #${mention.key} of this project.`;
  }
}

/**
 * Key of a board in `@board:<key>`: its name in lowercase with dashes (umlauts and accents simplified, e.g.
 * "Ideen Ästhetik" → `ideen-asthetik`). A name without letters or digits gets `board`.
 */
export function boardMentionKey(name: string): string {
  const key = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/ß/g, "ss")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80)
    .replace(/-+$/, "");
  return key === "" ? "board" : key;
}
