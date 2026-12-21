import { z } from "zod";
import { IsoTimestamp } from "./workspaces.js";

// Knowledge base, stage 3: connectors (wire side: manifest, documents, host messages, agent tools, pure helpers; REST side in
// `knowledge-connectors.ts`, which needs `schedules.ts`; this file must stay free of it to avoid an import cycle with `host.ts`).
// Knowledge base, stage 3: connectors. A connector is a small package (manifest + code) that reads documents from an external
// source (Confluence, Jira, a website, an Obsidian vault, an MCP server …). Connectors run on a host in their own container, never
// in the server. They stream documents (as lines of JSON on standard output) to the host, the host uploads them to the server over HTTP,
// and the server stores raw documents and full-text chunks and starts an extraction job that proposes knowledge entries
// with the document as their source.

// ---------------------------------------------------------------- Limits

export const CONNECTOR_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
export const CONNECTOR_DOCUMENT_CONTENT_MAX = 400_000;
export const CONNECTOR_DOCUMENT_BATCH_MAX = 50;
export const CONNECTOR_DOCUMENT_BATCH_BYTES_MAX = 8 * 1024 * 1024;
export const CONNECTOR_SETTING_VALUE_MAX = 20_000;
export const CONNECTOR_SETTINGS_MAX = 30;
export const KNOWLEDGE_SOURCE_NAME_MAX = 100;
export const KNOWLEDGE_SOURCES_MAX_PER_PROJECT = 25;
/** Defaults and ceilings of the cost brake of a source. */
export const DEFAULT_MAX_DOCUMENTS_PER_SYNC = 200;
export const MAX_DOCUMENTS_PER_SYNC_LIMIT = 2000;
export const DEFAULT_MAX_EXTRACTION_JOBS_PER_DAY = 3;
export const MAX_EXTRACTION_JOBS_PER_DAY_LIMIT = 50;
export const DEFAULT_MAX_CHARS_PER_DAY = 200_000;
export const MAX_CHARS_PER_DAY_LIMIT = 5_000_000;
/** At most this many characters of one document count against the daily budget (the agent reads the rest on demand). */
export const EXTRACTION_DOC_CHAR_CAP = 20_000;
/** How many documents one extraction job gets at most. */
export const EXTRACTION_DOCS_PER_JOB_MAX = 40;
/** Characters of a document one `knowledge_document_read` call returns at most. */
export const KNOWLEDGE_DOCUMENT_READ_MAX = 20_000;
/** Webhooks of one source start at most one sync in this time. */
export const WEBHOOK_DEBOUNCE_MS = 60_000;
/** Name of the header with the webhook token (the query parameter `token` works too). */
export const WEBHOOK_TOKEN_HEADER = "x-orca-webhook-token";
/** Marker in the capabilities of a host that can run connectors (hosts without it are "too old"). */
export const HOST_CONNECTORS_CAPABILITY = "connectors";

// ---------------------------------------------------------------- Manifest

export const ConnectorId = z.string().regex(CONNECTOR_ID_PATTERN, { error: "Lowercase letters, digits, dot, underscore and hyphen only." });
export type ConnectorId = z.infer<typeof ConnectorId>;

/** What a connector can do: enumerate everything (`list`), read one document (`fetch`), return only what changed after a cursor (`changesSince`). */
export const ConnectorCapability = z.enum(["list", "fetch", "changesSince"]);
export type ConnectorCapability = z.infer<typeof ConnectorCapability>;

/** `path` is a folder on the host (mounted read-only into the container). */
export const ConnectorFieldKind = z.enum(["text", "url", "number", "boolean", "select", "textarea", "path"]);
export type ConnectorFieldKind = z.infer<typeof ConnectorFieldKind>;

/** A value of a setting: scalars only; lists are one entry per line or comma separated. */
export const ConnectorSettingValue = z.union([z.string().max(CONNECTOR_SETTING_VALUE_MAX), z.number(), z.boolean()]);
export type ConnectorSettingValue = z.infer<typeof ConnectorSettingValue>;
export const ConnectorSettingValues = z.record(z.string().max(40), ConnectorSettingValue);
export type ConnectorSettingValues = z.infer<typeof ConnectorSettingValues>;

export const ConnectorSettingField = z.object({
  key: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,39}$/),
  label: z.string().min(1).max(100),
  kind: ConnectorFieldKind,
  /** Secret fields are stored encrypted on the server, never returned and handed to the host only for a run. */
  secret: z.boolean().default(false),
  required: z.boolean().default(false),
  description: z.string().max(500).optional(),
  placeholder: z.string().max(200).optional(),
  options: z.array(z.object({ value: z.string().max(100), label: z.string().max(100) })).max(20).optional(),
  default: ConnectorSettingValue.optional(),
});
export type ConnectorSettingField = z.infer<typeof ConnectorSettingField>;

export const ConnectorManifest = z.object({
  id: ConnectorId,
  name: z.string().min(1).max(100),
  version: z.string().min(1).max(50),
  description: z.string().max(1000).default(""),
  capabilities: z.array(ConnectorCapability).min(1).max(3),
  settings: z.array(ConnectorSettingField).max(CONNECTOR_SETTINGS_MAX),
  /** Whether the source system can call the webhook of hello-orca. */
  webhook: z.boolean().default(false),
  /**
   * Network the container needs: the hosts of these URL settings (`hostFields`) plus `hosts` (names or `*.suffix`).
   * Without any, the container gets no network at all.
   */
  network: z
    .object({
      hostFields: z.array(z.string().max(40)).max(10).default([]),
      hosts: z.array(z.string().max(253)).max(20).default([]),
    })
    .default({ hostFields: [], hosts: [] }),
});
export type ConnectorManifest = z.output<typeof ConnectorManifest>;
export type ConnectorManifestInput = z.input<typeof ConnectorManifest>;

export const ConnectorOriginKind = z.enum(["builtin", "npm", "github"]);
export type ConnectorOriginKind = z.infer<typeof ConnectorOriginKind>;

/** An installed connector as the UI shows it. */
export const ConnectorInfo = z.object({
  manifest: ConnectorManifest,
  origin: ConnectorOriginKind,
  /** npm package name or `owner/repo`; `null` for built-in connectors. */
  spec: z.string().nullable(),
  /** Exact approved version (npm) or commit (GitHub); the built-in version for built-in connectors. */
  version: z.string(),
  integrity: z.string().nullable(),
  approvedByName: z.string().nullable(),
  approvedAt: IsoTimestamp.nullable(),
});
export type ConnectorInfo = z.infer<typeof ConnectorInfo>;

export const ConnectorListResponse = z.object({ connectors: z.array(ConnectorInfo) });
export type ConnectorListResponse = z.infer<typeof ConnectorListResponse>;

const NPM_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const GITHUB_REPO = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/;
const COMMIT = /^[0-9a-f]{40}$/;
const INTEGRITY = /^sha512-[A-Za-z0-9+/]{86}==$/;

/**
 * Body of `POST /api/knowledge/connectors/approve` (instance admins): approves an external connector with the exact package
 * spec, version and integrity hash. npm: name + exact version (the integrity comes from the registry when omitted);
 * GitHub: `owner/repo` + a full commit SHA and the integrity of the packed tarball. `manifest` is the connector's `orca-connector.json`;
 * the container checks at every run that the loaded package announces the same id and version.
 */
export const ApproveConnectorRequest = z
  .object({
    origin: z.enum(["npm", "github"]),
    spec: z.string().trim().min(1).max(200),
    version: z.string().trim().min(1).max(60),
    integrity: z.string().trim().regex(INTEGRITY, { error: "The integrity hash must look like sha512-<base64>." }).optional(),
    manifest: ConnectorManifest,
  })
  .superRefine((request, context) => {
    if (request.origin === "npm") {
      if (!NPM_NAME.test(request.spec)) {
        context.addIssue({ code: "custom", path: ["spec"], message: "Not a valid npm package name." });
      }
      if (!SEMVER.test(request.version)) {
        context.addIssue({ code: "custom", path: ["version"], message: "Give an exact version such as 1.2.3 (no ranges or tags)." });
      }
    } else {
      if (!GITHUB_REPO.test(request.spec)) {
        context.addIssue({ code: "custom", path: ["spec"], message: "Use the form owner/repo." });
      }
      if (!COMMIT.test(request.version)) {
        context.addIssue({ code: "custom", path: ["version"], message: "Give the full 40-character commit SHA." });
      }
      if (request.integrity === undefined) {
        context.addIssue({ code: "custom", path: ["integrity"], message: "GitHub connectors need the integrity hash of the packed tarball." });
      }
    }
  });
export type ApproveConnectorRequest = z.output<typeof ApproveConnectorRequest>;
export type ApproveConnectorRequestInput = z.input<typeof ApproveConnectorRequest>;

// ---------------------------------------------------------------- Documents (connector output)

export const DocumentLink = z.object({
  /** Kind of the link: `wikilink`, `link`, `issue`, `page`, `mention` … */
  kind: z.string().max(30).default("link"),
  /** Title of the target document (wikilink), key of an issue, or the URL. */
  target: z.string().max(500),
  title: z.string().max(300).optional(),
  url: z.string().max(2000).optional(),
});
export type DocumentLink = z.infer<typeof DocumentLink>;

export const ConnectorDocumentMetadata = z.object({
  links: z.array(DocumentLink).max(500).default([]),
  labels: z.array(z.string().max(100)).max(50).default([]),
  /** Jira stories and requirements: the extraction should treat the document as a requirement. */
  requirementHint: z.boolean().default(false),
  /** More facts as text (status, type, space, author, frontmatter …). */
  extra: z.record(z.string().max(60), z.string().max(2000)).default({}),
});
export type ConnectorDocumentMetadata = z.output<typeof ConnectorDocumentMetadata>;
export type ConnectorDocumentMetadataInput = z.input<typeof ConnectorDocumentMetadata>;

/** A document as a connector delivers it. `deleted: true` tells that the document no longer exists in the source. */
export const ConnectorDocument = z.object({
  externalId: z.string().min(1).max(500),
  title: z.string().trim().min(1).max(500),
  url: z.string().max(2000).nullable().default(null),
  updatedAt: IsoTimestamp.nullable().default(null),
  mime: z.string().max(100).default("text/markdown"),
  content: z.string().max(CONNECTOR_DOCUMENT_CONTENT_MAX).default(""),
  metadata: ConnectorDocumentMetadata.default({ links: [], labels: [], requirementHint: false, extra: {} }),
  deleted: z.boolean().default(false),
});
export type ConnectorDocument = z.output<typeof ConnectorDocument>;
export type ConnectorDocumentInput = z.input<typeof ConnectorDocument>;

export const ConnectorRunMode = z.enum(["sync", "test"]);
export type ConnectorRunMode = z.infer<typeof ConnectorRunMode>;

/** What the container reads from `ORCA_CONNECTOR_REQUEST`; secrets come separately in `ORCA_CONNECTOR_SECRETS`. */
export const ConnectorRunRequest = z.object({
  connectorId: ConnectorId,
  mode: ConnectorRunMode,
  settings: ConnectorSettingValues,
  cursor: z.string().max(500).nullable(),
  /** At most this many documents (the cost brake); in `test` mode 1. */
  limit: z.number().int().min(1).max(MAX_DOCUMENTS_PER_SYNC_LIMIT),
});
export type ConnectorRunRequest = z.infer<typeof ConnectorRunRequest>;

/** One line of the container's standard output. */
export const ConnectorOutputLine = z.discriminatedUnion("type", [
  z.object({ type: z.literal("document"), document: ConnectorDocument }),
  z.object({
    type: z.literal("done"),
    cursor: z.string().max(500).nullable(),
    seen: z.number().int().min(0),
    /** The connector enumerated the whole source (no cursor filter, not cut off by the limit): documents it did not deliver are gone. */
    complete: z.boolean().default(false),
  }),
  z.object({ type: z.literal("error"), message: z.string().max(2000) }),
]);
export type ConnectorOutputLine = z.infer<typeof ConnectorOutputLine>;

// ---------------------------------------------------------------- Network

export const ConnectorNetworkMode = z.enum(["allowlist", "open"]);
export type ConnectorNetworkMode = z.infer<typeof ConnectorNetworkMode>;

/** What the host gives the connector container: no network, only the listed hosts (egress proxy) or the open network. */
export const ConnectorNetwork = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("none") }),
  z.object({ mode: z.literal("allowlist"), allow: z.array(z.string().min(1).max(253)).min(1).max(50) }),
  z.object({ mode: z.literal("open") }),
]);
export type ConnectorNetwork = z.infer<typeof ConnectorNetwork>;

/** Host names of the URL settings the manifest points at, plus its fixed hosts; lowercase, without duplicates. */
export function connectorAllowedHosts(manifest: Pick<ConnectorManifest, "network">, settings: ConnectorSettingValues): string[] {
  const hosts = new Set<string>(manifest.network.hosts.map((host) => host.toLowerCase()));
  for (const key of manifest.network.hostFields) {
    const value = settings[key];
    if (typeof value !== "string") {
      continue;
    }
    // A field can hold several URLs (one per line) and sitemap or git URLs.
    for (const line of value.split(/[\s,]+/)) {
      const text = line.trim();
      if (text === "") {
        continue;
      }
      const scp = /^[\w.-]+@([\w.-]+):/.exec(text)?.[1];
      const url = scp !== undefined ? new URL(`https://${scp}`) : URL.canParse(text) ? new URL(text) : URL.canParse(`https://${text}`) ? new URL(`https://${text}`) : undefined;
      if (url !== undefined && url.hostname !== "") {
        hosts.add(url.hostname.toLowerCase());
      }
    }
  }
  return [...hosts].sort();
}

/** The network a run gets: `open` if the source asks for it, no network without hosts, otherwise the allowlist. */
export function connectorNetwork(manifest: Pick<ConnectorManifest, "network">, settings: ConnectorSettingValues, mode: ConnectorNetworkMode): ConnectorNetwork {
  if (mode === "open") {
    return { mode: "open" };
  }
  const allow = connectorAllowedHosts(manifest, settings);
  return allow.length === 0 ? { mode: "none" } : { mode: "allowlist", allow };
}

// ---------------------------------------------------------------- Sources of a project

export const SyncTrigger = z.enum(["manual", "schedule", "webhook", "test"]);
export type SyncTrigger = z.infer<typeof SyncTrigger>;

export const SyncRunStatus = z.enum(["queued", "running", "succeeded", "failed", "cancelled"]);
export type SyncRunStatus = z.infer<typeof SyncRunStatus>;

export const KnowledgeSyncRun = z.object({
  id: z.uuid(),
  sourceId: z.uuid(),
  trigger: SyncTrigger,
  mode: ConnectorRunMode,
  status: SyncRunStatus,
  hostId: z.uuid().nullable(),
  hostName: z.string().nullable(),
  startedAt: IsoTimestamp.nullable(),
  finishedAt: IsoTimestamp.nullable(),
  createdAt: IsoTimestamp,
  /** Documents the connector delivered / of those new / changed / unchanged (skipped) / removed. */
  seen: z.number().int().min(0),
  created: z.number().int().min(0),
  changed: z.number().int().min(0),
  unchanged: z.number().int().min(0),
  removed: z.number().int().min(0),
  /** The run stopped at `maxDocumentsPerSync`. */
  truncated: z.boolean(),
  error: z.string().nullable(),
  /** The extraction job this sync started, if any; `extractionSkipped` says why none was started. */
  extractionJobId: z.uuid().nullable(),
  extractionJobNumber: z.number().int().nullable(),
  extractionSkipped: z.string().nullable(),
});
export type KnowledgeSyncRun = z.infer<typeof KnowledgeSyncRun>;

export const KnowledgeSyncRunListResponse = z.object({ runs: z.array(KnowledgeSyncRun) });
export type KnowledgeSyncRunListResponse = z.infer<typeof KnowledgeSyncRunListResponse>;

/** Cost brake of a source. */
export const KnowledgeSourceLimits = z.object({
  /** Most documents one sync takes over. */
  maxDocumentsPerSync: z.number().int().min(1).max(MAX_DOCUMENTS_PER_SYNC_LIMIT),
  /** Most extraction jobs per day (UTC); 0 = no extraction, documents are only stored. */
  maxExtractionJobsPerDay: z.number().int().min(0).max(MAX_EXTRACTION_JOBS_PER_DAY_LIMIT),
  /** Most characters sent to extraction per day (a document counts with at most `EXTRACTION_DOC_CHAR_CAP`). */
  maxCharsPerDay: z.number().int().min(0).max(MAX_CHARS_PER_DAY_LIMIT),
});
export type KnowledgeSourceLimits = z.infer<typeof KnowledgeSourceLimits>;

export const DEFAULT_KNOWLEDGE_SOURCE_LIMITS: KnowledgeSourceLimits = {
  maxDocumentsPerSync: DEFAULT_MAX_DOCUMENTS_PER_SYNC,
  maxExtractionJobsPerDay: DEFAULT_MAX_EXTRACTION_JOBS_PER_DAY,
  maxCharsPerDay: DEFAULT_MAX_CHARS_PER_DAY,
};

/** Counters of the cost brake; `day` is the UTC day they count for (they start again at 0 on a new day). */
export const KnowledgeSourceCounters = z.object({
  day: z.string(),
  extractionJobsToday: z.number().int().min(0),
  charsToday: z.number().int().min(0),
  /** Stored documents (not removed) and those that wait for an extraction. */
  documents: z.number().int().min(0),
  pendingExtraction: z.number().int().min(0),
  syncsTotal: z.number().int().min(0),
  extractionJobsTotal: z.number().int().min(0),
});
export type KnowledgeSourceCounters = z.infer<typeof KnowledgeSourceCounters>;

/** A host the source can run on, and an agent that can run the extraction (for the pickers). */
export const KnowledgeSourceHostOption = z.object({ id: z.uuid(), name: z.string(), online: z.boolean(), supportsConnectors: z.boolean(), hasRunner: z.boolean() });
export type KnowledgeSourceHostOption = z.infer<typeof KnowledgeSourceHostOption>;
export const KnowledgeSourceAgentOption = z.object({ id: z.uuid(), handle: z.string(), name: z.string(), capability: z.string(), model: z.string().nullable() });
export type KnowledgeSourceAgentOption = z.infer<typeof KnowledgeSourceAgentOption>;

/** Response of `POST …/sources/:id/test`: a quick `list` with one document on the host. */
export const KnowledgeSourceTestResponse = z.object({
  ok: z.boolean(),
  error: z.string().nullable(),
  /** Title of the document the test found. */
  sampleTitle: z.string().nullable(),
  runId: z.uuid(),
});
export type KnowledgeSourceTestResponse = z.infer<typeof KnowledgeSourceTestResponse>;

/** Response of the webhook: `debounced` if a sync of this source is running or was triggered a moment ago. */
export const KnowledgeWebhookResponse = z.object({ status: z.enum(["started", "debounced"]), runId: z.uuid().nullable() });
export type KnowledgeWebhookResponse = z.infer<typeof KnowledgeWebhookResponse>;

// ---------------------------------------------------------------- Stored documents

export const KnowledgeDocumentState = z.enum(["new", "changed", "extracted", "removed"]);
export type KnowledgeDocumentState = z.infer<typeof KnowledgeDocumentState>;

export const KnowledgeDocumentSummary = z.object({
  id: z.uuid(),
  sourceId: z.uuid(),
  sourceName: z.string(),
  externalId: z.string(),
  title: z.string(),
  url: z.string().nullable(),
  mime: z.string(),
  /** Date of the last change in the source. */
  sourceUpdatedAt: IsoTimestamp.nullable(),
  /** When hello-orca last saw the content change. */
  changedAt: IsoTimestamp,
  chars: z.number().int().min(0),
  state: KnowledgeDocumentState,
  /** Search hit: the best matching passage. */
  snippet: z.string().nullable().default(null),
});
export type KnowledgeDocumentSummary = z.infer<typeof KnowledgeDocumentSummary>;

export const KnowledgeDocumentDetail = KnowledgeDocumentSummary.extend({
  content: z.string(),
  metadata: ConnectorDocumentMetadata,
  chunkCount: z.number().int().min(0),
  extractedAt: IsoTimestamp.nullable(),
});
export type KnowledgeDocumentDetail = z.infer<typeof KnowledgeDocumentDetail>;

export const ListKnowledgeDocumentsQuery = z.object({
  sourceId: z.uuid().optional(),
  q: z.string().trim().max(200).optional(),
  state: KnowledgeDocumentState.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  offset: z.coerce.number().int().min(0).default(0),
});
export type ListKnowledgeDocumentsQuery = z.output<typeof ListKnowledgeDocumentsQuery>;

export const KnowledgeDocumentListResponse = z.object({ documents: z.array(KnowledgeDocumentSummary), total: z.number().int().min(0), limit: z.number().int(), offset: z.number().int() });
export type KnowledgeDocumentListResponse = z.infer<typeof KnowledgeDocumentListResponse>;

// ---------------------------------------------------------------- Host HTTP API (`/api/host/connector-runs/:runId/…`)

export const CONNECTOR_RUN_PATH = "/api/host/connector-runs";

/** Body of `POST /api/host/connector-runs/:runId/documents`: a batch of documents (bytes over HTTP, never over the socket). */
export const ConnectorDocumentBatch = z.object({ documents: z.array(ConnectorDocument).min(1).max(CONNECTOR_DOCUMENT_BATCH_MAX) });
export type ConnectorDocumentBatch = z.infer<typeof ConnectorDocumentBatch>;
export type ConnectorDocumentBatchInput = z.input<typeof ConnectorDocumentBatch>;

/** `stop: true` tells the connector to stop (the document limit was reached, or the run was cancelled). */
export const ConnectorDocumentBatchResponse = z.object({ accepted: z.number().int().min(0), stop: z.boolean() });
export type ConnectorDocumentBatchResponse = z.infer<typeof ConnectorDocumentBatchResponse>;

/** Body of `POST /api/host/connector-runs/:runId/finish`. */
export const ConnectorRunFinish = z.object({
  status: z.enum(["succeeded", "failed", "cancelled"]),
  cursor: z.string().max(500).nullable().default(null),
  seen: z.number().int().min(0).default(0),
  /** See `ConnectorOutputLine` `done`: with `true` the server marks documents of the source that this run did not deliver as removed. */
  complete: z.boolean().default(false),
  error: z.string().max(2000).optional(),
  /** Title of the first document (for the connection test). */
  sampleTitle: z.string().max(500).optional(),
});
export type ConnectorRunFinish = z.output<typeof ConnectorRunFinish>;
export type ConnectorRunFinishInput = z.input<typeof ConnectorRunFinish>;

// ---------------------------------------------------------------- Wire messages (WebSocket)

/** How the host gets the connector's code: bundled in the image, or an approved package that the container installs and checks. */
export const ConnectorPackage = z.discriminatedUnion("origin", [
  z.object({ origin: z.literal("builtin") }),
  z.object({ origin: z.literal("npm"), spec: z.string().max(200), version: z.string().max(60), integrity: z.string().max(200) }),
  z.object({ origin: z.literal("github"), spec: z.string().max(200), version: z.string().max(60), integrity: z.string().max(200) }),
]);
export type ConnectorPackage = z.infer<typeof ConnectorPackage>;

/**
 * Server → host: run a connector once in its own container. Secrets travel only in this message (over the host's TLS
 * socket), live in the container's environment and are not stored on the host. `pathKeys` name the settings that are host
 * folders: the host mounts each read-only and only below its configured `connectorRoots`.
 */
export const RunConnectorMessage = z.object({
  type: z.literal("runConnector"),
  runId: z.uuid(),
  projectId: z.uuid(),
  sourceId: z.uuid(),
  connector: z.object({ id: ConnectorId, name: z.string().max(100), version: z.string().max(60), package: ConnectorPackage }),
  mode: ConnectorRunMode,
  settings: ConnectorSettingValues,
  secrets: z.record(z.string().max(40), z.string().max(CONNECTOR_SETTING_VALUE_MAX)),
  pathKeys: z.array(z.string().max(40)).max(10),
  cursor: z.string().max(500).nullable(),
  limit: z.number().int().min(1).max(MAX_DOCUMENTS_PER_SYNC_LIMIT),
  network: ConnectorNetwork,
  /** Stop the run after this many milliseconds. */
  timeoutMs: z.number().int().min(10_000).max(60 * 60 * 1000),
});
export type RunConnectorMessage = z.infer<typeof RunConnectorMessage>;

export const CancelConnectorRunMessage = z.object({ type: z.literal("cancelConnectorRun"), runId: z.uuid() });
export type CancelConnectorRunMessage = z.infer<typeof CancelConnectorRunMessage>;

/** Host → server: the run could not start or has started (the result comes over HTTP). */
export const ConnectorRunStatusMessage = z.object({
  type: z.literal("connectorRunStatus"),
  runId: z.uuid(),
  status: z.enum(["running", "failed"]),
  error: z.string().max(2000).optional(),
});
export type ConnectorRunStatusMessage = z.infer<typeof ConnectorRunStatusMessage>;

// ---------------------------------------------------------------- Agent tools

export const KnowledgeDocumentsInput = z.object({
  /** Only documents of this source (ID from the briefing); without it all sources of the project. */
  sourceId: z.uuid().optional(),
  /** Without `since` the documents assigned to this job; with it everything that changed after the time. */
  since: IsoTimestamp.optional(),
  limit: z.number().int().min(1).max(100).default(30),
});
export type KnowledgeDocumentsInput = z.output<typeof KnowledgeDocumentsInput>;

export const KnowledgeDocumentsResult = z.object({
  tool: z.literal("knowledge_documents"),
  documents: z.array(
    z.object({
      id: z.uuid(),
      sourceId: z.uuid(),
      sourceName: z.string(),
      externalId: z.string(),
      title: z.string(),
      url: z.string().nullable(),
      state: KnowledgeDocumentState,
      chars: z.number().int().min(0),
      changedAt: IsoTimestamp,
      requirementHint: z.boolean(),
    }),
  ),
});
export type KnowledgeDocumentsResult = z.infer<typeof KnowledgeDocumentsResult>;

export const KnowledgeDocumentReadInput = z.object({
  id: z.uuid(),
  /** Start of the part to read (characters); read on with `nextOffset` for long documents. */
  offset: z.number().int().min(0).default(0),
});
export type KnowledgeDocumentReadInput = z.output<typeof KnowledgeDocumentReadInput>;

export const KnowledgeDocumentReadResult = z.object({
  tool: z.literal("knowledge_document_read"),
  id: z.uuid(),
  sourceId: z.uuid(),
  /** `sourceId:externalId`: the `sourceRef` for `knowledge_propose` with `sourceKind` `document`. */
  ref: z.string(),
  title: z.string(),
  url: z.string().nullable(),
  mime: z.string(),
  text: z.string(),
  totalChars: z.number().int().min(0),
  /** `null` when the end was reached. */
  nextOffset: z.number().int().nullable(),
  links: z.array(DocumentLink).max(100),
  labels: z.array(z.string()),
  requirementHint: z.boolean(),
  extra: z.record(z.string(), z.string()),
});
export type KnowledgeDocumentReadResult = z.infer<typeof KnowledgeDocumentReadResult>;

/** Input of `knowledge_flag`: an approved entry that no longer matches its sources (knowledge maintenance). */
export const KnowledgeFlagInput = z.object({
  entryId: z.uuid(),
  reason: z.string().trim().min(1).max(1000),
  /** A proposed replacement; it gets a `supersedes` relation to the flagged entry. */
  replacementId: z.uuid().optional(),
});
export type KnowledgeFlagInput = z.output<typeof KnowledgeFlagInput>;

export const KnowledgeFlagResult = z.object({ tool: z.literal("knowledge_flag"), entryId: z.uuid(), flagged: z.boolean(), linkedReplacement: z.boolean() });
export type KnowledgeFlagResult = z.infer<typeof KnowledgeFlagResult>;

// ---------------------------------------------------------------- Board link

/** Body of `POST …/knowledge/from-board-element`: saves a note (or text) element of a board as an entry. */
export const KnowledgeFromBoardElementRequest = z.object({
  boardId: z.uuid(),
  elementId: z.uuid(),
  kind: z.enum(["requirement", "decision", "rule", "fact", "content", "concept"]).default("fact"),
  title: z.string().trim().min(1).max(200).optional(),
});
export type KnowledgeFromBoardElementRequest = z.output<typeof KnowledgeFromBoardElementRequest>;
export type KnowledgeFromBoardElementRequestInput = z.input<typeof KnowledgeFromBoardElementRequest>;

// ---------------------------------------------------------------- Maintenance ("Wissenspflege")

export const MAINTENANCE_INTERVAL_DAYS_DEFAULT = 7;
export const MAINTENANCE_INTERVAL_DAYS_MAX = 90;

export const KnowledgeMaintenanceSettings = z.object({
  enabled: z.boolean(),
  intervalDays: z.number().int().min(1).max(MAINTENANCE_INTERVAL_DAYS_MAX),
  lastRunAt: IsoTimestamp.nullable(),
  lastJobId: z.uuid().nullable(),
  lastJobNumber: z.number().int().nullable(),
  /** Entries that are flagged as probably outdated (waiting for a human). */
  flaggedCount: z.number().int().min(0),
});
export type KnowledgeMaintenanceSettings = z.infer<typeof KnowledgeMaintenanceSettings>;

export const UpdateKnowledgeMaintenanceRequest = z
  .object({ enabled: z.boolean().optional(), intervalDays: z.number().int().min(1).max(MAINTENANCE_INTERVAL_DAYS_MAX).optional() })
  .refine((request) => request.enabled !== undefined || request.intervalDays !== undefined, { error: "Nothing to change." });
export type UpdateKnowledgeMaintenanceRequest = z.output<typeof UpdateKnowledgeMaintenanceRequest>;

/** Response of `POST …/knowledge/maintenance/run`. */
export const KnowledgeMaintenanceRunResponse = z.object({ jobId: z.uuid().nullable(), jobNumber: z.number().int().nullable(), candidates: z.number().int().min(0) });
export type KnowledgeMaintenanceRunResponse = z.infer<typeof KnowledgeMaintenanceRunResponse>;

// ---------------------------------------------------------------- Cost brake (pure)

export interface ExtractionCounters {
  /** UTC day (`YYYY-MM-DD`) the counters below count for. */
  readonly day: string;
  readonly extractionJobsToday: number;
  readonly charsToday: number;
}

export interface PendingDocument {
  readonly id: string;
  readonly chars: number;
}

export interface ExtractionPlan {
  /** Documents the next extraction job gets (oldest first). */
  readonly selected: readonly string[];
  /** Characters these documents count for. */
  readonly chars: number;
  /** Why no job starts (or why part of the documents waits): `null` if everything pending was selected. */
  readonly skipped: "disabled" | "no_documents" | "job_limit" | "char_budget" | "partial" | null;
  /** The counters after the job is counted (`day` rolled over if needed). */
  readonly counters: ExtractionCounters;
}

/** UTC day of a moment as `YYYY-MM-DD`. */
export function utcDay(now: Date): string {
  return now.toISOString().slice(0, 10);
}

/** What a document counts against the daily budget. */
export function extractionChars(chars: number): number {
  return Math.min(chars, EXTRACTION_DOC_CHAR_CAP);
}

/**
 * The cost brake: decides which pending documents the next extraction job gets. New day = counters start at 0. No job if the day's
 * job limit is reached or the budget has no room for even the first document; otherwise documents are taken in the given order
 * (oldest first) while the budget lasts, at most `EXTRACTION_DOCS_PER_JOB_MAX`; the rest stays pending for the next job or day.
 * Pure: the server and the tests use the same function.
 */
export function planExtraction(now: Date, counters: ExtractionCounters, limits: KnowledgeSourceLimits, pending: readonly PendingDocument[]): ExtractionPlan {
  const day = utcDay(now);
  const current: ExtractionCounters = counters.day === day ? counters : { day, extractionJobsToday: 0, charsToday: 0 };
  if (limits.maxExtractionJobsPerDay === 0 || limits.maxCharsPerDay === 0) {
    return { selected: [], chars: 0, skipped: "disabled", counters: current };
  }
  if (pending.length === 0) {
    return { selected: [], chars: 0, skipped: "no_documents", counters: current };
  }
  if (current.extractionJobsToday >= limits.maxExtractionJobsPerDay) {
    return { selected: [], chars: 0, skipped: "job_limit", counters: current };
  }
  let remaining = limits.maxCharsPerDay - current.charsToday;
  const selected: string[] = [];
  let used = 0;
  for (const document of pending) {
    const cost = extractionChars(document.chars);
    if (selected.length >= EXTRACTION_DOCS_PER_JOB_MAX || cost > remaining) {
      break;
    }
    selected.push(document.id);
    used += cost;
    remaining -= cost;
  }
  if (selected.length === 0) {
    return { selected: [], chars: 0, skipped: "char_budget", counters: current };
  }
  return {
    selected,
    chars: used,
    skipped: selected.length < pending.length ? "partial" : null,
    counters: { day, extractionJobsToday: current.extractionJobsToday + 1, charsToday: current.charsToday + used },
  };
}

// ---------------------------------------------------------------- Chunking (pure)

export const CHUNK_TARGET_CHARS = 1500;
export const CHUNK_MAX_CHARS = 2200;

/**
 * Splits a document into passages for full-text search: at headings and blank lines, packed up to about
 * `CHUNK_TARGET_CHARS`; an overlong paragraph is cut at sentence ends or, failing that, at `CHUNK_MAX_CHARS`.
 * Deterministic; empty text yields no chunks.
 */
export function chunkDocument(text: string): string[] {
  const blocks: string[] = [];
  let current = "";
  for (const raw of text.replace(/\r\n?/g, "\n").split(/\n{2,}/)) {
    const paragraph = raw.trim();
    if (paragraph === "") {
      continue;
    }
    for (const piece of splitLong(paragraph)) {
      const heading = /^#{1,6}\s/.test(piece);
      if (current !== "" && (heading || current.length + piece.length + 2 > CHUNK_TARGET_CHARS)) {
        blocks.push(current);
        current = "";
      }
      current = current === "" ? piece : `${current}\n\n${piece}`;
    }
  }
  if (current !== "") {
    blocks.push(current);
  }
  return blocks;
}

function splitLong(paragraph: string): string[] {
  if (paragraph.length <= CHUNK_MAX_CHARS) {
    return [paragraph];
  }
  const pieces: string[] = [];
  let rest = paragraph;
  while (rest.length > CHUNK_MAX_CHARS) {
    const window = rest.slice(0, CHUNK_MAX_CHARS);
    const sentenceEnd = Math.max(window.lastIndexOf(". "), window.lastIndexOf("\n"), window.lastIndexOf("? "), window.lastIndexOf("! "));
    const cut = sentenceEnd > CHUNK_MAX_CHARS / 2 ? sentenceEnd + 1 : CHUNK_MAX_CHARS;
    pieces.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest !== "") {
    pieces.push(rest);
  }
  return pieces;
}
