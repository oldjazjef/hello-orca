import { KnowledgeConfidentiality, KnowledgeKind, KnowledgeStatus } from "@orca/protocol";
import { z } from "zod";
import type { KnowledgeEntryRow, KnowledgeHistoryRow } from "../db/schema.js";

// Time travel: what an entry looked like at a moment, reconstructed from its append-only history. Pure.
// - Status and the maintenance flag are replayed forward from the history up to the moment.
// - Fields (kind, title, body, tags, …) start from today's row and every later edit is undone with its "before" values.
// Limits are listed in docs/knowledge.md ("Time travel").

type EntryRow = Omit<KnowledgeEntryRow, "search">;
export type HistoryStep = Pick<KnowledgeHistoryRow, "at" | "action" | "note" | "snapshot">;

/** The values an edit remembers from before it (`snapshot.before`). */
const Before = z.object({
  kind: KnowledgeKind.optional(),
  title: z.string().optional(),
  body: z.string().optional(),
  tags: z.array(z.string()).optional(),
  confidence: z.number().nullable().optional(),
  confidentiality: KnowledgeConfidentiality.optional(),
  validFrom: z.string().nullable().optional(),
  validUntil: z.string().nullable().optional(),
});
const Snapshot = z.object({
  before: Before.optional(),
  status: KnowledgeStatus.optional(),
  to: z.string().optional(),
  into: z.string().optional(),
  source: z.unknown().optional(),
  edge: z.unknown().optional(),
});

function parse(step: HistoryStep): z.infer<typeof Snapshot> {
  const parsed = Snapshot.safeParse(step.snapshot ?? {});
  return parsed.success ? parsed.data : {};
}

/** The status after a step, given the status before it. */
function statusAfter(step: HistoryStep, current: KnowledgeStatus): KnowledgeStatus {
  const snapshot = parse(step);
  switch (step.action) {
    case "created":
      return snapshot.status ?? current;
    case "approved":
      return "approved";
    case "rejected":
      return "rejected";
    case "merged":
      // The entry that was merged away records `into`; the target keeps its status.
      return snapshot.into === undefined ? current : "superseded";
    case "status_changed": {
      const to = KnowledgeStatus.safeParse(snapshot.to);
      // A reference sync that revives an entry records the fields but no `to`.
      return to.success ? to.data : "approved";
    }
    default:
      return current;
  }
}

/** Whether a step changes the entry itself (and so its "updated" time); adding a source or relation does not. */
function touchesEntry(step: HistoryStep): boolean {
  const snapshot = parse(step);
  return step.action !== "flagged" && snapshot.source === undefined && snapshot.edge === undefined;
}

/**
 * The row of an entry as of `at`, or `undefined` if it did not exist yet. `history` is in the order it was written.
 * `validFrom`/`validUntil` come back as dates like in the row.
 */
export function entryAsOf(row: EntryRow, history: readonly HistoryStep[], at: Date): EntryRow | undefined {
  if (row.createdAt.getTime() > at.getTime()) {
    return undefined;
  }
  const past = history.filter((step) => step.at.getTime() <= at.getTime());
  const later = history.filter((step) => step.at.getTime() > at.getTime());
  const result: EntryRow = { ...row };

  for (const step of [...later].reverse()) {
    const before = parse(step).before;
    if (before === undefined) {
      continue;
    }
    result.kind = before.kind ?? result.kind;
    result.title = before.title ?? result.title;
    result.body = before.body ?? result.body;
    result.tags = before.tags ?? result.tags;
    result.confidence = before.confidence === undefined ? result.confidence : before.confidence;
    result.confidentiality = before.confidentiality ?? result.confidentiality;
    if (before.validFrom !== undefined) {
      result.validFrom = before.validFrom === null ? null : new Date(before.validFrom);
    }
    if (before.validUntil !== undefined) {
      result.validUntil = before.validUntil === null ? null : new Date(before.validUntil);
    }
  }

  let status: KnowledgeStatus = past.some((step) => step.action === "created") ? "proposed" : row.status;
  let flagged: HistoryStep | undefined;
  let updatedAt = row.createdAt;
  for (const step of past) {
    status = statusAfter(step, status);
    if (step.action === "flagged") {
      flagged = step;
    } else if (touchesEntry(step)) {
      flagged = undefined;
      updatedAt = step.at.getTime() > updatedAt.getTime() ? step.at : updatedAt;
    }
  }
  result.status = status;
  result.updatedAt = updatedAt;
  result.flaggedAt = flagged?.at ?? null;
  result.flaggedReason = flagged?.note ?? null;
  result.supersededBy = status === "superseded" ? row.supersededBy : null;
  return result;
}

/** Whether every word of the query occurs in title, text or tags (the search of the past has no ranking). */
export function matchesText(entry: Pick<EntryRow, "title" | "body" | "tags">, query: string): boolean {
  const haystack = `${entry.title}\n${entry.body}\n${entry.tags.join(" ")}`.toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word !== "")
    .every((word) => haystack.includes(word));
}
