import type { KnowledgeEntry, KnowledgeEntryDetail } from "@orca/protocol";

export const WORKSPACE_ID = "0c9c4a3e-5f7a-4f55-9d5e-6f5d1d1c9b01";
export const PROJECT_ID = "5b0f7a0e-8f0e-4c53-8f6d-1d2e3f4a5b6c";
export const USER_ID = "7d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
export const KNOWLEDGE_URL = `/api/workspaces/${WORKSPACE_ID}/projects/${PROJECT_ID}/knowledge`;

let counter = 0;

/** A knowledge entry as the server sends it; `overrides` change single fields. */
export function entryFixture(overrides: Partial<KnowledgeEntry> = {}): KnowledgeEntry {
  counter += 1;
  const id = `00000000-0000-4000-8000-${String(counter).padStart(12, "0")}`;
  return {
    id,
    baseId: "11111111-1111-4111-8111-111111111111",
    scope: "project",
    projectId: PROJECT_ID,
    workspaceId: null,
    kind: "rule",
    status: "approved",
    title: `Rule ${String(counter)}`,
    body: "Always **strict** TypeScript.",
    tags: [],
    confidence: null,
    confidentiality: "normal",
    validFrom: null,
    validUntil: null,
    supersededBy: null,
    createdBy: { kind: "user", userId: USER_ID, jobId: null, name: "Eme" },
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-02T10:00:00.000Z",
    sourceCount: 0,
    flaggedReason: null,
    flaggedAt: null,
    rank: null,
    ...overrides,
  };
}

export function detailFixture(overrides: Partial<KnowledgeEntryDetail> = {}): KnowledgeEntryDetail {
  return { ...entryFixture(), sources: [], edgesOut: [], edgesIn: [], history: [], ...overrides };
}

export function listResponse(entries: readonly KnowledgeEntry[], total = entries.length): { entries: readonly KnowledgeEntry[]; total: number; limit: number; offset: number } {
  return { entries, total, limit: 30, offset: 0 };
}
