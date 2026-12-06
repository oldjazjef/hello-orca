import type { MentionCandidate } from "@orca/protocol";

/** Eine offene @mention vor dem Cursor: Position des `@` und bisher getippter Text (klein). */
export interface ActiveMention {
  readonly start: number;
  readonly query: string;
}

/** `@` am Wortanfang vor dem Cursor, gefolgt von Handle-Zeichen (wie im Server, FR-TEAM-05). */
const OPEN_MENTION = /(?:^|\s)@([a-zA-Z0-9-]*)$/;

/** Die @mention, die am Cursor gerade getippt wird; `undefined`, wenn der Cursor nicht in einer ist. */
export function activeMention(text: string, caret: number): ActiveMention | undefined {
  const before = text.slice(0, caret);
  const match = OPEN_MENTION.exec(before);
  if (match === null) {
    return undefined;
  }
  const query = match[1] ?? "";
  return { start: before.length - query.length - 1, query: query.toLowerCase() };
}

/** Vorrang bei gleichem Handle: Agent vor Team vor Mitglied, wie beim Auflösen einer @mention im Server. */
const KIND_RANK: Record<MentionCandidate["kind"], number> = { agent: 0, team: 1, user: 2 };

/** Je Handle nur ein Vorschlag (Gross- und Kleinschreibung egal); die Reihenfolge des ersten Auftretens bleibt erhalten. */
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

/** Passende Vorschläge: Handle-Treffer zuerst, dann Namenstreffer; je Handle einer; höchstens `limit` Stück. */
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

/** Ersetzt die offene @mention durch `@handle ` und liefert Text und neue Cursorposition. */
export function insertMention(text: string, caret: number, mention: ActiveMention, handle: string): { readonly text: string; readonly caret: number } {
  const insertion = `@${handle} `;
  const before = text.slice(0, mention.start);
  const after = text.slice(caret);
  return { text: `${before}${insertion}${after}`, caret: before.length + insertion.length };
}

/** Die Ziele, die ein Nachrichtentext per @mention anspricht und die einen Auftrag auslösen können (Agents und Teams). */
export function jobTargetsIn(handles: readonly string[], candidates: readonly MentionCandidate[]): MentionCandidate[] {
  return candidates.filter((candidate) => candidate.kind !== "user" && handles.includes(candidate.handle.toLowerCase()));
}
