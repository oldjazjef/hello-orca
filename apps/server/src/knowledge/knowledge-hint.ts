import type { KnowledgeHint, KnowledgeHintEntry, KnowledgeHintMode, KnowledgeHintStage } from "@orca/protocol";
import type { KnowledgeHintRow } from "../db/schema.js";

export function toHint(row: Pick<KnowledgeHintRow, "id" | "mode" | "stage" | "status" | "entries" | "appliedEntryIds" | "answeredByName">): KnowledgeHint {
  return { id: row.id, mode: row.mode, stage: row.stage, status: row.status, entries: row.entries, appliedEntryIds: row.appliedEntryIds, answeredBy: row.answeredByName };
}

const STAGE_TEXT: Record<KnowledgeHintStage, string> = { request: "this request", plan: "this plan", job: "this task" };

/** The plain-text form of a card, for clients that do not draw the card. */
export function hintBody(mode: KnowledgeHintMode, stage: KnowledgeHintStage, entries: readonly KnowledgeHintEntry[]): string {
  const list = entries.map((entry) => `- [${entry.entryId}] ${entry.kind}: ${entry.title} (${entry.origin})`).join("\n");
  if (mode === "ask") {
    return `Related knowledge from other places fits ${STAGE_TEXT[stage]}. Apply it in this project too?\n${list}\nAnswer: Yes, apply / No / Never for this project.`;
  }
  if (mode === "auto") {
    return `Applying approved knowledge to ${STAGE_TEXT[stage]}:\n${list}`;
  }
  return `Related knowledge for ${STAGE_TEXT[stage]}:\n${list}`;
}
