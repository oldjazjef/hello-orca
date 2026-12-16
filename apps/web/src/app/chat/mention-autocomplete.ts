import type { MentionCandidate } from "@orca/protocol";

/** An open @mention before the cursor: position of the `@` and the text typed so far (lower case). */
export interface ActiveMention {
  readonly start: number;
  readonly query: string;
}

/** `@` at the start of a word before the cursor, followed by handle characters (as on the server, FR-TEAM-05). */
const OPEN_MENTION = /(?:^|\s)@([a-zA-Z0-9-]*)$/;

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
