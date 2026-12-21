import { z } from "zod";
import { JobStatus } from "./host.js";
import { ReferenceKind } from "./references.js";

// Context mentions in chat messages: @ref:<slug>, @board:<key>, @job:<number>.

/**
 * What a context mention points to: a reference (`@ref:<slug>`), a board (`@board:<key>`) or a job (`@job:<number>`).
 * Unlike `@handle` it starts nothing: the server adds what it points to as context for the agent or coordinator.
 */
export const ContextMentionKind = z.enum(["ref", "board", "job"]);
export type ContextMentionKind = z.infer<typeof ContextMentionKind>;

/** A suggestion for a context mention: `@<kind>:<key>` is inserted. */
export const ContextMentionCandidate = z.object({
  kind: ContextMentionKind,
  /** The part after the colon: reference slug, board key (see `boardMentionKey`) or job number. */
  key: z.string(),
  /** Display name: reference name, board name, or the job's short title. */
  label: z.string(),
  /** Help text in English: the kind of a reference, the number of elements of a board, or a job's agent. */
  detail: z.string().nullable(),
  /** For `ref`: the kind of the reference (`null` if its sheet is invalid); otherwise `null`. */
  referenceKind: ReferenceKind.nullable(),
  /** For `board`: number of elements; otherwise `null`. */
  elementCount: z.number().int().min(0).nullable(),
  /** For `job`: status of its latest attempt; otherwise `null`. */
  jobStatus: JobStatus.nullable(),
});
export type ContextMentionCandidate = z.infer<typeof ContextMentionCandidate>;

/** Response of `GET .../context-mention-candidates`: references, then boards, then the newest jobs. */
export const ContextMentionCandidateListResponse = z.object({ candidates: z.array(ContextMentionCandidate) });
export type ContextMentionCandidateListResponse = z.infer<typeof ContextMentionCandidateListResponse>;

/** At most this many jobs are suggested (the newest; older ones can still be typed as `@job:<number>`). */
export const CONTEXT_MENTION_JOBS_MAX = 100;

/** At most this many context mentions of a message are resolved for the agent. */
export const CONTEXT_MENTIONS_MAX = 10;

/** `@ref:<slug>`, `@board:<key>`, `@job:<number>` (also `@job:#12`) at the start of a word. */
const CONTEXT_MENTION_PATTERN = /(?<![\w@/.-])@(ref|board|job):#?([a-z0-9][a-z0-9-]{0,79})/gi;

/** A context mention in a message text. */
export interface ContextMention {
  readonly kind: ContextMentionKind;
  readonly key: string;
}

/** The context mentions of a message text, lowercase, without duplicates, in order of appearance. Server, web and app agree. */
export function extractContextMentions(body: string): ContextMention[] {
  const found: ContextMention[] = [];
  for (const match of body.matchAll(CONTEXT_MENTION_PATTERN)) {
    const kind = ContextMentionKind.parse((match[1] ?? "").toLowerCase());
    const key = (match[2] ?? "").toLowerCase().replace(/-+$/, "");
    if (key === "" || (kind === "job" && !/^\d+$/.test(key))) {
      continue;
    }
    if (!found.some((entry) => entry.kind === kind && entry.key === key)) {
      found.push({ kind, key });
    }
  }
  return found;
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
