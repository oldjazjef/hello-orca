import { type ContextMentionCandidate, type ContextMentionKind, contextMentionToken, type MentionCandidate } from "@orca/protocol";

/** An open @mention before the cursor: position of the `@` and the text typed so far (lower case). */
export interface ActiveMention {
  readonly start: number;
  readonly query: string;
}

/**
 * `@` at the start of a word before the cursor, followed by handle characters (as on the server, FR-TEAM-05), or a
 * context mention being typed: `@ref:mi`, `@board:`, `@job:#1`, `@file:drafts/lo`, `@file:"my dra`.
 */
const OPEN_MENTION = /(?:^|\s)@([a-z0-9-]*(?::#?[a-z0-9-]*)?|file:(?:"[^"\n]*|[^\s"]*))$/i;

/** The @mention currently being typed at the cursor; `undefined` if the cursor is not in one. */
export function activeMention(text: string, caret: number): ActiveMention | undefined {
  const before = text.slice(0, caret);
  const match = OPEN_MENTION.exec(before);
  if (match === null) {
    return undefined;
  }
  const query = match[1] ?? "";
  return { start: before.length - query.length - 1, query: query.toLowerCase() };
}

/** Precedence for the same handle: agent before team before member, as when the server resolves an @mention. */
const KIND_RANK: Record<MentionCandidate["kind"], number> = { agent: 0, team: 1, user: 2 };

/** Only one suggestion per handle (case-insensitive); the order of first occurrence is kept. */
export function uniqueByHandle(candidates: readonly MentionCandidate[]): MentionCandidate[] {
  const best = new Map<string, MentionCandidate>();
  for (const candidate of candidates) {
    const key = candidate.handle.toLowerCase();
    const current = best.get(key);
    if (current === undefined || KIND_RANK[candidate.kind] < KIND_RANK[current.kind]) {
      best.set(key, candidate);
    }
  }
  return [...best.values()];
}

/** Matching suggestions: handle matches first, then name matches; one per handle; at most `limit`. */
export function filterCandidates(candidates: readonly MentionCandidate[], query: string, limit = 8): MentionCandidate[] {
  const needle = query.toLowerCase();
  const scored: { readonly candidate: MentionCandidate; readonly rank: number }[] = [];
  for (const candidate of uniqueByHandle(candidates)) {
    const handle = candidate.handle.toLowerCase();
    const label = candidate.label.toLowerCase();
    if (needle === "" || handle.startsWith(needle)) {
      scored.push({ candidate, rank: 0 });
    } else if (handle.includes(needle) || label.includes(needle)) {
      scored.push({ candidate, rank: 1 });
    }
  }
  return scored
    .sort((a, b) => a.rank - b.rank || a.candidate.handle.localeCompare(b.candidate.handle))
    .slice(0, limit)
    .map((entry) => entry.candidate);
}

/** Replaces the open @mention with `@handle ` and returns the text and the new cursor position. */
export function insertMention(text: string, caret: number, mention: ActiveMention, handle: string): { readonly text: string; readonly caret: number } {
  const insertion = `@${handle} `;
  const before = text.slice(0, mention.start);
  const after = text.slice(caret);
  return { text: `${before}${insertion}${after}`, caret: before.length + insertion.length };
}

/** The targets a message text addresses by @mention that can trigger a task (agents and teams). */
export function jobTargetsIn(handles: readonly string[], candidates: readonly MentionCandidate[]): MentionCandidate[] {
  return candidates.filter((candidate) => candidate.kind !== "user" && handles.includes(candidate.handle.toLowerCase()));
}

// ---------------------------------------------------------------- Context mentions (@ref:, @board:, @file:, @job:)

/** The kinds of context mentions in the order the suggestions show them. */
export const CONTEXT_KINDS: readonly ContextMentionKind[] = ["ref", "board", "file", "job"];

/** One entry of the suggestion list: a person/team/agent, a category (`@ref:` …) or a reference, board, file or job. */
export type Suggestion =
  | { readonly type: "mention"; readonly candidate: MentionCandidate }
  | { readonly type: "category"; readonly kind: ContextMentionKind }
  | { readonly type: "context"; readonly candidate: ContextMentionCandidate };

/** Text that the suggestion inserts after the `@` (a category keeps the list open, so it has no trailing space). */
export function suggestionToken(suggestion: Suggestion): string {
  switch (suggestion.type) {
    case "mention":
      return suggestion.candidate.handle;
    case "category":
      return `${suggestion.kind}:`;
    case "context":
      return contextMentionToken(suggestion.candidate);
  }
}

/** Stable key of a suggestion for lists. */
export function suggestionKey(suggestion: Suggestion): string {
  return suggestion.type === "mention" ? `${suggestion.candidate.kind}:${suggestion.candidate.handle}` : `${suggestion.type}:${suggestionToken(suggestion)}`;
}

/** References, boards, files or jobs of one kind that match the text after the colon: key prefix first, then name matches. */
export function filterContext(candidates: readonly ContextMentionCandidate[], kind: ContextMentionKind | undefined, query: string, limit = 8): ContextMentionCandidate[] {
  const needle = query.toLowerCase().replace(/^[#"]/, "");
  const scored: { readonly candidate: ContextMentionCandidate; readonly rank: number; readonly index: number }[] = [];
  candidates.forEach((candidate, index) => {
    if (kind !== undefined && candidate.kind !== kind) {
      return;
    }
    const key = candidate.key.toLowerCase();
    const label = candidate.label.toLowerCase();
    if (needle === "" || key.startsWith(needle)) {
      scored.push({ candidate, rank: 0, index });
    } else if (key.includes(needle) || label.includes(needle)) {
      scored.push({ candidate, rank: 1, index });
    }
  });
  return scored
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .slice(0, limit)
    .map((entry) => entry.candidate);
}

/**
 * The suggestions for an open `@…`:
 * - `@ref:mi` (also `@board:`, `@file:logo`, `@job:12`) lists only entries of that kind;
 * - `@` alone lists people, teams and agents, then the categories `@ref:`, `@board:`, `@file:`, `@job:` (those with entries);
 * - `@mi` also lists categories that start with it and, from two letters, references, boards, files and jobs whose key or
 *   name contains it, so you find "Mira" without typing `ref:` first.
 */
export function suggestionsFor(
  mention: ActiveMention,
  candidates: readonly MentionCandidate[],
  context: readonly ContextMentionCandidate[],
): Suggestion[] {
  const colon = mention.query.indexOf(":");
  if (colon !== -1) {
    const kind = CONTEXT_KINDS.find((entry) => entry === mention.query.slice(0, colon));
    if (kind === undefined) {
      return [];
    }
    return filterContext(context, kind, mention.query.slice(colon + 1)).map((candidate) => ({ type: "context", candidate }));
  }
  const query = mention.query;
  const people = filterCandidates(candidates, query, query === "" ? 4 : 8).map((candidate): Suggestion => ({ type: "mention", candidate }));
  const categories = CONTEXT_KINDS.filter((kind) => kind.startsWith(query) && context.some((candidate) => candidate.kind === kind)).map((kind): Suggestion => ({ type: "category", kind }));
  const items = query.length < 2 ? [] : filterContext(context, undefined, query, 4).map((candidate): Suggestion => ({ type: "context", candidate }));
  return [...people, ...categories, ...items];
}

/** Replaces the open `@…` with the suggestion; a category leaves the cursor right after the colon. */
export function insertSuggestion(text: string, caret: number, mention: ActiveMention, suggestion: Suggestion): { readonly text: string; readonly caret: number } {
  if (suggestion.type !== "category") {
    return insertMention(text, caret, mention, suggestionToken(suggestion));
  }
  const insertion = `@${suggestionToken(suggestion)}`;
  const before = text.slice(0, mention.start);
  return { text: `${before}${insertion}${text.slice(caret)}`, caret: before.length + insertion.length };
}
