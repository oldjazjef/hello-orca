import type { ConnectorInfo, ConnectorSource, KnowledgeDocumentDetail, KnowledgeSourceListResponse, KnowledgeSyncRun } from "@orca/protocol";
import { PROJECT_ID } from "./knowledge-test-helpers";

/** Always in the future, whenever the tests run; one value per run, so that fixtures stay equal. */
const NEXT_SYNC_AT = new Date(Date.now() + 12 * 3_600_000).toISOString();
export const SOURCE_ID = "00000000-0000-4000-8000-00000000a001";
export const SOURCE_ID_2 = "00000000-0000-4000-8000-00000000a002";
export const HOST_ID = "00000000-0000-4000-8000-00000000b001";
export const RUN_ID = "00000000-0000-4000-8000-00000000c001";
export const DOCUMENT_ID = "00000000-0000-4000-8000-00000000d001";

export function confluenceInfo(): ConnectorInfo {
  return {
    manifest: {
      id: "confluence",
      name: "Confluence",
      version: "1.0.0",
      description: "Pages of Confluence spaces.",
      capabilities: ["list", "fetch", "changesSince"],
      settings: [
        { key: "baseUrl", label: "Base URL", kind: "url", secret: false, required: true, placeholder: "https://example.atlassian.net/wiki" },
        { key: "email", label: "Email", kind: "text", secret: false, required: true },
        { key: "apiToken", label: "API token", kind: "text", secret: true, required: true },
        { key: "spaceKeys", label: "Space keys", kind: "text", secret: false, required: true, description: "Comma separated." },
      ],
      webhook: true,
      network: { hostFields: ["baseUrl"], hosts: [] },
    },
    origin: "builtin",
    spec: null,
    version: "1.0.0",
    integrity: null,
    approvedByName: null,
    approvedAt: null,
  };
}

export function obsidianInfo(): ConnectorInfo {
  return {
    manifest: {
      id: "obsidian",
      name: "Obsidian vault",
      version: "1.0.0",
      description: "Markdown notes of a vault.",
      capabilities: ["list", "fetch"],
      settings: [{ key: "vaultPath", label: "Vault folder", kind: "path", secret: false, required: false }],
      webhook: false,
      network: { hostFields: [], hosts: [] },
    },
    origin: "builtin",
    spec: null,
    version: "1.0.0",
    integrity: null,
    approvedByName: null,
    approvedAt: null,
  };
}

export function runFixture(overrides: Partial<KnowledgeSyncRun> = {}): KnowledgeSyncRun {
  return {
    id: RUN_ID,
    sourceId: SOURCE_ID,
    trigger: "manual",
    mode: "sync",
    status: "succeeded",
    hostId: HOST_ID,
    hostName: "build-box",
    startedAt: "2026-12-20T09:00:00.000Z",
    finishedAt: "2026-12-20T09:01:10.000Z",
    createdAt: "2026-12-20T09:00:00.000Z",
    seen: 40,
    created: 12,
    changed: 3,
    unchanged: 25,
    removed: 0,
    truncated: false,
    error: null,
    extractionJobId: null,
    extractionJobNumber: null,
    extractionSkipped: null,
    ...overrides,
  };
}

/** Always ahead of the clock, so that "in …" stays true; the same for every fixture of a run. */
const NEXT_SYNC_AT = new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString();

export function sourceFixture(overrides: Partial<ConnectorSource> = {}): ConnectorSource {
  return {
    id: SOURCE_ID,
    projectId: PROJECT_ID,
    connectorId: "confluence",
    connectorName: "Confluence",
    name: "Confluence space Shop",
    settings: { baseUrl: "https://acme.atlassian.net/wiki", email: "docs@acme.example", spaceKeys: "SHOP" },
    secretKeys: ["apiToken"],
    hostId: HOST_ID,
    hostName: "build-box",
    schedule: { kind: "cron", expression: "0 3 * * *" },
    timezone: "Europe/Zurich",
    nextSyncAt: NEXT_SYNC_AT,
    enabled: true,
    networkMode: "allowlist",
    limits: { maxDocumentsPerSync: 200, maxExtractionJobsPerDay: 3, maxCharsPerDay: 200_000 },
    counters: { day: "2026-12-21", extractionJobsToday: 2, charsToday: 90_000, documents: 40, pendingExtraction: 5, syncsTotal: 7, extractionJobsTotal: 9 },
    extractionAgentId: null,
    extractionAgentHandle: null,
    webhookEnabled: false,
    webhookPath: `/api/knowledge/sources/${SOURCE_ID}/webhook`,
    lastSync: runFixture(),
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-20T09:01:10.000Z",
    ...overrides,
  };
}

export function catalogFixture(overrides: Partial<KnowledgeSourceListResponse> = {}): KnowledgeSourceListResponse {
  return {
    sources: [sourceFixture()],
    connectors: [confluenceInfo(), obsidianInfo()],
    hosts: [{ id: HOST_ID, name: "build-box", online: true, supportsConnectors: true, hasRunner: true }],
    agents: [],
    ...overrides,
  };
}

export function documentFixture(overrides: Partial<KnowledgeDocumentDetail> = {}): KnowledgeDocumentDetail {
  return {
    id: DOCUMENT_ID,
    sourceId: SOURCE_ID,
    sourceName: "Confluence space Shop",
    externalId: "page-42",
    title: "Checkout flow",
    url: "https://acme.atlassian.net/wiki/spaces/SHOP/pages/42",
    mime: "text/markdown",
    sourceUpdatedAt: "2026-12-18T08:00:00.000Z",
    changedAt: "2026-12-19T08:00:00.000Z",
    chars: 1200,
    state: "extracted",
    snippet: null,
    content: "# Checkout flow\n\nInvoices are always sent as **PDF**.",
    metadata: { links: [], labels: ["checkout"], requirementHint: false, extra: {} },
    chunkCount: 2,
    extractedAt: "2026-12-19T09:00:00.000Z",
    ...overrides,
  };
}
