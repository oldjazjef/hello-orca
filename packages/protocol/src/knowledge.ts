import { z } from "zod";
import { KnowledgeAsOf } from "./knowledge-external.js";
import { IsoTimestamp } from "./workspaces.js";

// Knowledge base ("Wissen", stage 1 = foundation): entries (requirements, decisions, rules, facts, content, concepts)
// with sources, typed relations (edges), a review workflow and a history. A base belongs to the instance, to a workspace
// or to a project; a project sees its own base, its workspace's base, the instance base and the bases of sibling projects
// that share with it. Search is PostgreSQL full-text search. Agents use it through the runner MCP tools `knowledge_*`
// (see `agent.ts`). Later stages (graph view, proactivity, connectors, external MCP) build on the same model.

/** Where a knowledge base lives: once per instance, once per workspace, once per project. */
export const KnowledgeScope = z.enum(["instance", "workspace", "project"]);
export type KnowledgeScope = z.infer<typeof KnowledgeScope>;

export const KnowledgeKind = z.enum(["requirement", "decision", "rule", "fact", "content", "concept"]);
export type KnowledgeKind = z.infer<typeof KnowledgeKind>;

/** `proposed` waits for a review; `rejected` entries are hidden from agents; `outdated` and `superseded` are kept for the history. */
export const KnowledgeStatus = z.enum(["proposed", "approved", "rejected", "outdated", "superseded"]);
export type KnowledgeStatus = z.infer<typeof KnowledgeStatus>;

/** `project_only` never leaves its project; `no_external` is never handed to the external MCP endpoint. */
export const KnowledgeConfidentiality = z.enum(["normal", "project_only", "no_external"]);
export type KnowledgeConfidentiality = z.infer<typeof KnowledgeConfidentiality>;

/**
 * Where an entry comes from. As a trusted source, `chat_message` only counts for messages written by owners or admins.
 */
export const KnowledgeSourceKind = z.enum(["manual", "chat_message", "plan", "reference", "repo_file", "job", "feedback", "human_answer", "pull_request", "test", "document", "board"]);
export type KnowledgeSourceKind = z.infer<typeof KnowledgeSourceKind>;

export const KnowledgeEdgeKind = z.enum(["justifies", "implements", "supersedes", "contradicts", "depends_on", "concerns", "similar_to"]);
export type KnowledgeEdgeKind = z.infer<typeof KnowledgeEdgeKind>;

export const KnowledgeAction = z.enum(["created", "edited", "approved", "rejected", "merged", "promoted", "status_changed", "flagged"]);
export type KnowledgeAction = z.infer<typeof KnowledgeAction>;

export const KnowledgeActorKind = z.enum(["user", "agent", "system"]);
export type KnowledgeActorKind = z.infer<typeof KnowledgeActorKind>;

/** How eagerly agents of a project use and extend the knowledge (stored now; stage 2 builds the UI on it). */
export const KnowledgeProactivity = z.enum(["off", "silent", "hints", "ask", "auto"]);
export type KnowledgeProactivity = z.infer<typeof KnowledgeProactivity>;

/** Who may review proposed entries of a project. */
export const KnowledgeReviewers = z.enum(["owner_admin", "members"]);
export type KnowledgeReviewers = z.infer<typeof KnowledgeReviewers>;

/** Which sibling projects (same workspace) see this project's knowledge. Default: none. */
export const KnowledgeShareWith = z.enum(["none", "all", "selected"]);
export type KnowledgeShareWith = z.infer<typeof KnowledgeShareWith>;

export const KNOWLEDGE_TITLE_MAX = 200;
export const KNOWLEDGE_BODY_MAX = 20_000;
export const KNOWLEDGE_TAG_MAX = 40;
export const KNOWLEDGE_TAGS_MAX = 20;
export const KNOWLEDGE_EXCERPT_MAX = 2000;
export const KNOWLEDGE_REASON_MAX = 1000;
export const KNOWLEDGE_BULK_MAX = 100;
export const KNOWLEDGE_LIST_MAX_LIMIT = 100;
export const KNOWLEDGE_LIST_DEFAULT_LIMIT = 30;
/** How many entries a hint names by default, and at most. */
export const DEFAULT_KNOWLEDGE_MAX_HINTS = 3;
export const KNOWLEDGE_MAX_HINTS_LIMIT = 5;
/** How many approved rules go into a job briefing. */
export const KNOWLEDGE_BRIEFING_RULES_MAX = 20;
/** Source kinds that are auto-approved by default. */
export const DEFAULT_TRUSTED_SOURCES: readonly KnowledgeSourceKind[] = ["repo_file", "human_answer", "chat_message"];
/** Text that replaces a detected secret. */
export const KNOWLEDGE_REDACTED = "[redacted]";

// ---------------------------------------------------------------- Building blocks

const Title = z.string().trim().min(1, { error: "The title is empty." }).max(KNOWLEDGE_TITLE_MAX);
const Body = z.string().max(KNOWLEDGE_BODY_MAX);
const Tag = z.string().trim().min(1).max(KNOWLEDGE_TAG_MAX);
const Tags = z.array(Tag).max(KNOWLEDGE_TAGS_MAX);
const Confidence = z.number().min(0).max(1);

/** Who did something: a person, an agent job ("Agent (job #12)") or hello-orca itself. */
export const KnowledgeActor = z.object({
  kind: KnowledgeActorKind,
  userId: z.uuid().nullable(),
  jobId: z.uuid().nullable(),
  /** Display name at the time ("Agent (job #12)" for agents). */
  name: z.string().max(120),
});
export type KnowledgeActor = z.infer<typeof KnowledgeActor>;

/** A source of an entry: where the statement comes from. */
export const KnowledgeSource = z.object({
  id: z.uuid(),
  kind: KnowledgeSourceKind,
  /** Message ID, file path (with line), plan or job number, reference slug … */
  ref: z.string().min(1).max(500),
  url: z.string().max(2000).nullable(),
  excerpt: z.string().max(KNOWLEDGE_EXCERPT_MAX).nullable(),
});
export type KnowledgeSource = z.infer<typeof KnowledgeSource>;

/** A source as given when creating an entry. */
export const KnowledgeSourceInput = z.object({
  kind: KnowledgeSourceKind,
  ref: z.string().trim().min(1).max(500),
  url: z.string().trim().max(2000).nullish(),
  excerpt: z.string().max(KNOWLEDGE_EXCERPT_MAX).nullish(),
});
export type KnowledgeSourceInput = z.infer<typeof KnowledgeSourceInput>;

/** An entry in lists and search results. */
export const KnowledgeEntry = z.object({
  id: z.uuid(),
  baseId: z.uuid(),
  scope: KnowledgeScope,
  /** The project whose base holds the entry (`scope` project); otherwise `null`. */
  projectId: z.uuid().nullable(),
  workspaceId: z.uuid().nullable(),
  kind: KnowledgeKind,
  status: KnowledgeStatus,
  title: z.string(),
  body: z.string(),
  tags: z.array(z.string()),
  confidence: z.number().nullable(),
  confidentiality: KnowledgeConfidentiality,
  validFrom: IsoTimestamp.nullable(),
  validUntil: IsoTimestamp.nullable(),
  supersededBy: z.uuid().nullable(),
  createdBy: KnowledgeActor,
  createdAt: IsoTimestamp,
  updatedAt: IsoTimestamp,
  /** Number of sources. */
  sourceCount: z.number().int().min(0),
  /** Knowledge maintenance flagged the entry as probably outdated (why and when); cleared when someone edits or approves it. */
  flaggedReason: z.string().nullable().default(null),
  flaggedAt: IsoTimestamp.nullable().default(null),
  /** Search rank (only in search results, higher = better). */
  rank: z.number().nullable().default(null),
});
export type KnowledgeEntry = z.infer<typeof KnowledgeEntry>;

/** The entry at the other end of an edge. */
export const KnowledgeEdgeEnd = z.object({
  edgeId: z.uuid(),
  kind: KnowledgeEdgeKind,
  entryId: z.uuid(),
  title: z.string(),
  entryKind: KnowledgeKind,
  entryStatus: KnowledgeStatus,
});
export type KnowledgeEdgeEnd = z.infer<typeof KnowledgeEdgeEnd>;

export const KnowledgeHistoryEntry = z.object({
  id: z.uuid(),
  at: IsoTimestamp,
  actor: KnowledgeActor,
  action: KnowledgeAction,
  note: z.string().nullable(),
  /** Changed fields (before values for an edit, and details such as the target of a merge). */
  snapshot: z.record(z.string(), z.unknown()).nullable(),
});
export type KnowledgeHistoryEntry = z.infer<typeof KnowledgeHistoryEntry>;

/** An entry with its sources, relations in both directions and history. */
export const KnowledgeEntryDetail = KnowledgeEntry.extend({
  sources: z.array(KnowledgeSource),
  /** Edges that start at this entry (`this —kind→ other`). */
  edgesOut: z.array(KnowledgeEdgeEnd),
  /** Edges that end at this entry (`other —kind→ this`). */
  edgesIn: z.array(KnowledgeEdgeEnd),
  history: z.array(KnowledgeHistoryEntry),
});
export type KnowledgeEntryDetail = z.infer<typeof KnowledgeEntryDetail>;

// ---------------------------------------------------------------- Requests

/** Which bases a project's list covers. `all` = everything the project sees. */
export const KnowledgeScopeFilter = z.enum(["own", "shared", "workspace", "instance", "all"]);
export type KnowledgeScopeFilter = z.infer<typeof KnowledgeScopeFilter>;

/** Query of `GET …/knowledge`: full-text search `q` and filters; paged with `limit`/`offset`. */
export const ListKnowledgeQuery = z.object({
  q: z.string().trim().max(200).optional(),
  kind: KnowledgeKind.optional(),
  status: KnowledgeStatus.optional(),
  scope: KnowledgeScopeFilter.default("all"),
  /** Time travel: the knowledge as of this day or moment. */
  asOf: KnowledgeAsOf.optional(),
  limit: z.coerce.number().int().min(1).max(KNOWLEDGE_LIST_MAX_LIMIT).default(KNOWLEDGE_LIST_DEFAULT_LIMIT),
  offset: z.coerce.number().int().min(0).default(0),
});
export type ListKnowledgeQuery = z.output<typeof ListKnowledgeQuery>;
export type ListKnowledgeQueryInput = z.input<typeof ListKnowledgeQuery>;

export const KnowledgeListResponse = z.object({
  entries: z.array(KnowledgeEntry),
  /** All matches (without paging). */
  total: z.number().int().min(0),
  limit: z.number().int(),
  offset: z.number().int(),
});
export type KnowledgeListResponse = z.infer<typeof KnowledgeListResponse>;

/** Body of `POST …/knowledge`: a manual entry (approved directly if the creator may review, otherwise proposed). */
export const CreateKnowledgeEntryRequest = z.object({
  kind: KnowledgeKind,
  title: Title,
  body: Body.default(""),
  tags: Tags.default([]),
  confidence: Confidence.nullish(),
  confidentiality: KnowledgeConfidentiality.default("normal"),
  validFrom: IsoTimestamp.nullish(),
  validUntil: IsoTimestamp.nullish(),
  sources: z.array(KnowledgeSourceInput).max(20).default([]),
});
export type CreateKnowledgeEntryRequest = z.output<typeof CreateKnowledgeEntryRequest>;
export type CreateKnowledgeEntryRequestInput = z.input<typeof CreateKnowledgeEntryRequest>;

/** Body of `PUT …/knowledge/:id` and `POST …/approve-with-edit`: only the given fields change. */
export const UpdateKnowledgeEntryRequest = z
  .object({
    kind: KnowledgeKind.optional(),
    title: Title.optional(),
    body: Body.optional(),
    tags: Tags.optional(),
    confidence: Confidence.nullable().optional(),
    confidentiality: KnowledgeConfidentiality.optional(),
    validFrom: IsoTimestamp.nullable().optional(),
    validUntil: IsoTimestamp.nullable().optional(),
    /** Status change by a reviewer, e.g. `outdated`. Use the review actions for approving, rejecting and merging. */
    status: z.enum(["outdated", "approved"]).optional(),
  })
  .refine((request) => Object.values(request).some((value) => value !== undefined), { error: "Nothing to change." });
export type UpdateKnowledgeEntryRequest = z.output<typeof UpdateKnowledgeEntryRequest>;

export const RejectKnowledgeRequest = z.object({ reason: z.string().trim().min(1, { error: "A reason is required." }).max(KNOWLEDGE_REASON_MAX) });
export type RejectKnowledgeRequest = z.infer<typeof RejectKnowledgeRequest>;

export const MergeKnowledgeRequest = z.object({ intoEntryId: z.uuid() });
export type MergeKnowledgeRequest = z.infer<typeof MergeKnowledgeRequest>;

export const PromoteKnowledgeRequest = z.object({ to: z.enum(["workspace", "instance"]) });
export type PromoteKnowledgeRequest = z.infer<typeof PromoteKnowledgeRequest>;

export const BulkApproveKnowledgeRequest = z.object({ ids: z.array(z.uuid()).min(1).max(KNOWLEDGE_BULK_MAX) });
export type BulkApproveKnowledgeRequest = z.infer<typeof BulkApproveKnowledgeRequest>;

export const BulkApproveKnowledgeResponse = z.object({ approved: z.number().int().min(0), skipped: z.number().int().min(0) });
export type BulkApproveKnowledgeResponse = z.infer<typeof BulkApproveKnowledgeResponse>;

export const AddKnowledgeEdgeRequest = z.object({ toId: z.uuid(), kind: KnowledgeEdgeKind });
export type AddKnowledgeEdgeRequest = z.infer<typeof AddKnowledgeEdgeRequest>;

/** Body of `POST …/knowledge/from-message`: saves a chat message as an entry with the message as its source. */
export const KnowledgeFromMessageRequest = z.object({
  messageId: z.uuid(),
  kind: KnowledgeKind.default("fact"),
  title: Title.optional(),
});
export type KnowledgeFromMessageRequest = z.output<typeof KnowledgeFromMessageRequest>;
export type KnowledgeFromMessageRequestInput = z.input<typeof KnowledgeFromMessageRequest>;

/** Number of proposed entries of the project's base that wait for a review. */
export const KnowledgeReviewCountResponse = z.object({ count: z.number().int().min(0) });
export type KnowledgeReviewCountResponse = z.infer<typeof KnowledgeReviewCountResponse>;

// ---------------------------------------------------------------- Settings

/** The job started by the last scan. */
export const KnowledgeLastScan = z.object({ jobId: z.uuid(), jobNumber: z.number().int().min(1), at: IsoTimestamp });
export type KnowledgeLastScan = z.infer<typeof KnowledgeLastScan>;

/** Knowledge settings of a project. */
export const KnowledgeSettings = z.object({
  proactivity: KnowledgeProactivity,
  /** Source kinds whose entries are approved without a review (`chat_message`: only messages of owners and admins). */
  trustedSources: z.array(KnowledgeSourceKind).max(KnowledgeSourceKind.options.length),
  reviewers: KnowledgeReviewers,
  shareWith: KnowledgeShareWith,
  /** Projects of the same workspace that see this project's knowledge when `shareWith` is `selected`. */
  shareProjectIds: z.array(z.uuid()).max(200),
  /** Whether proposed entries count as "waits on you" in the chat activity. */
  reviewCountsAsWaiting: z.boolean(),
  lastScan: KnowledgeLastScan.nullable(),
  /** How many entries a hint or a question names at most (1 to 5). */
  maxHints: z.number().int().min(1).max(KNOWLEDGE_MAX_HINTS_LIMIT).default(DEFAULT_KNOWLEDGE_MAX_HINTS),
  /** Entries the project never wants suggested again ("Never for this project"). */
  suppressedEntryIds: z.array(z.uuid()).max(500).default([]),
});
export type KnowledgeSettings = z.infer<typeof KnowledgeSettings>;

export const DEFAULT_KNOWLEDGE_SETTINGS: KnowledgeSettings = {
  // Knowledge appears in the chat only when someone asks for it; `hints` and `ask` are opt-in.
  proactivity: "silent",
  trustedSources: [...DEFAULT_TRUSTED_SOURCES],
  reviewers: "owner_admin",
  shareWith: "none",
  shareProjectIds: [],
  reviewCountsAsWaiting: true,
  lastScan: null,
  maxHints: DEFAULT_KNOWLEDGE_MAX_HINTS,
  suppressedEntryIds: [],
};

/** Body of `PUT …/knowledge/settings`: only the given fields change. */
export const UpdateKnowledgeSettingsRequest = z
  .object({
    proactivity: KnowledgeProactivity.optional(),
    trustedSources: z.array(KnowledgeSourceKind).max(KnowledgeSourceKind.options.length).optional(),
    reviewers: KnowledgeReviewers.optional(),
    shareWith: KnowledgeShareWith.optional(),
    shareProjectIds: z.array(z.uuid()).max(200).optional(),
    reviewCountsAsWaiting: z.boolean().optional(),
    maxHints: z.number().int().min(1).max(KNOWLEDGE_MAX_HINTS_LIMIT).optional(),
    /** Replaces the list of entries that are never suggested again (to take one off it). */
    suppressedEntryIds: z.array(z.uuid()).max(500).optional(),
  })
  .refine((request) => Object.values(request).some((value) => value !== undefined), { error: "Nothing to change." });
export type UpdateKnowledgeSettingsRequest = z.output<typeof UpdateKnowledgeSettingsRequest>;

/** Response of `POST …/knowledge/scan`: the job that reads the repositories and proposes entries. */
export const KnowledgeScanResponse = z.object({ jobId: z.uuid(), jobNumber: z.number().int().min(1) });
export type KnowledgeScanResponse = z.infer<typeof KnowledgeScanResponse>;

/** One approved rule for the job briefing. */
export const KnowledgeBriefingRule = z.object({ id: z.uuid(), title: z.string().max(KNOWLEDGE_TITLE_MAX), body: z.string().max(600) });
export type KnowledgeBriefingRule = z.infer<typeof KnowledgeBriefingRule>;

/** What `assignJob` carries for the job briefing (absent when proactivity is `off`). */
export const KnowledgeBriefing = z.object({
  proactivity: KnowledgeProactivity,
  rules: z.array(KnowledgeBriefingRule).max(KNOWLEDGE_BRIEFING_RULES_MAX),
});
export type KnowledgeBriefing = z.infer<typeof KnowledgeBriefing>;

/** Number of proposed entries per project that count as "waits on you" (in the chat activity response). */
export const KnowledgeReviewActivity = z.object({ projectId: z.uuid(), count: z.number().int().min(1) });
export type KnowledgeReviewActivity = z.infer<typeof KnowledgeReviewActivity>;

// ---------------------------------------------------------------- Secrets

/**
 * Patterns of secrets that must never be stored in the knowledge base: API keys (`sk-…`, `ghp_…`, `github_pat_…`,
 * AWS `AKIA…`), private key blocks, JWTs and `password=`/`token:` assignments. The first group of an assignment
 * pattern is kept (the name), the value is replaced.
 */
const SECRET_PATTERNS: readonly { readonly name: string; readonly pattern: RegExp }[] = [
  { name: "hello-orca access token", pattern: /\borca_pat_[A-Za-z0-9_-]{20,}/g },
  { name: "private key", pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|$)/g },
  { name: "GitHub fine-grained token", pattern: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g },
  { name: "GitHub token", pattern: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g },
  { name: "API key", pattern: /\bsk-(?:[A-Za-z0-9]+-)*[A-Za-z0-9_-]{16,}\b/g },
  { name: "AWS access key", pattern: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g },
  { name: "JWT", pattern: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g },
  { name: "bearer token", pattern: /\b(Bearer\s+)[A-Za-z0-9._~+/-]{20,}=*/g },
  {
    name: "credential assignment",
    pattern: /\b((?:[A-Za-z0-9]+[_-])*(?:password|passwd|pwd|secret|token|api[_-]?key|apikey|access[_-]?key)s?["']?\s*[:=]\s*["']?)(?!\[redacted\])(?!\d+\b)[^\s"'`,;]{6,}/gi,
  },
];

/** Result of `redactSecrets`: the cleaned text and the kinds of secrets found (without duplicates). */
export interface RedactionResult {
  readonly text: string;
  readonly found: readonly string[];
}

/** Replaces secrets in a text with `[redacted]`; pure, so the server and tests use the same function. */
export function redactSecrets(text: string): RedactionResult {
  let result = text;
  const found: string[] = [];
  for (const { name, pattern } of SECRET_PATTERNS) {
    result = result.replace(pattern, (...args: unknown[]) => {
      if (!found.includes(name)) {
        found.push(name);
      }
      const prefix = typeof args[1] === "string" ? args[1] : "";
      return `${prefix}${KNOWLEDGE_REDACTED}`;
    });
  }
  return { text: result, found };
}

// ---------------------------------------------------------------- Agent tools (runner MCP)

export const KnowledgeToolName = z.enum(["knowledge_search", "knowledge_get", "knowledge_related", "knowledge_rules", "knowledge_propose", "knowledge_link", "knowledge_documents", "knowledge_document_read", "knowledge_flag", "knowledge_insights"]);
export type KnowledgeToolName = z.infer<typeof KnowledgeToolName>;

export const KNOWLEDGE_TOOL_LIMIT_MAX = 30;
export const KNOWLEDGE_TOOL_LIMIT_DEFAULT = 10;

/** Input of `knowledge_search`: full-text search over the knowledge the project sees (proposed entries count as uncertain). */
export const KnowledgeSearchInput = z.object({
  query: z.string().trim().min(1).max(200),
  kind: KnowledgeKind.optional(),
  /** Without a value: approved and proposed entries. */
  status: KnowledgeStatus.optional(),
  limit: z.number().int().min(1).max(KNOWLEDGE_TOOL_LIMIT_MAX).default(KNOWLEDGE_TOOL_LIMIT_DEFAULT),
});
export type KnowledgeSearchInput = z.infer<typeof KnowledgeSearchInput>;

export const KnowledgeGetInput = z.object({ id: z.uuid() });
export type KnowledgeGetInput = z.infer<typeof KnowledgeGetInput>;

export const KNOWLEDGE_RELATED_DEPTH_MAX = 3;
export const KNOWLEDGE_RELATED_LIMIT_DEFAULT = 50;
export const KNOWLEDGE_RELATED_LIMIT_MAX = 100;

/** Which edges `knowledge_related` follows, seen from the entry it stands on: `out` from it, `in` towards it. */
export const KnowledgeRelatedDirection = z.enum(["in", "out", "both"]);
export type KnowledgeRelatedDirection = z.infer<typeof KnowledgeRelatedDirection>;

/** Input of `knowledge_related`: the entries around an entry, up to `depth` relations away. */
export const KnowledgeRelatedInput = z.object({
  id: z.uuid(),
  depth: z.number().int().min(1).max(KNOWLEDGE_RELATED_DEPTH_MAX).default(1),
  /** Only follow these relations; without a value: all. */
  kinds: z.array(KnowledgeEdgeKind).min(1).max(KnowledgeEdgeKind.options.length).optional(),
  direction: KnowledgeRelatedDirection.default("both"),
  limit: z.number().int().min(1).max(KNOWLEDGE_RELATED_LIMIT_MAX).default(KNOWLEDGE_RELATED_LIMIT_DEFAULT),
});
export type KnowledgeRelatedInput = z.output<typeof KnowledgeRelatedInput>;

/** Input of `knowledge_rules`: approved rules and decisions the project must follow, optionally about a topic. */
export const KnowledgeRulesInput = z.object({
  topic: z.string().trim().max(200).optional(),
  limit: z.number().int().min(1).max(KNOWLEDGE_TOOL_LIMIT_MAX).default(KNOWLEDGE_TOOL_LIMIT_DEFAULT),
});
export type KnowledgeRulesInput = z.infer<typeof KnowledgeRulesInput>;

/** An entry the agent wants to relate the new one to. */
export const KnowledgeRelation = z.object({ id: z.uuid(), kind: KnowledgeEdgeKind });
export type KnowledgeRelation = z.infer<typeof KnowledgeRelation>;

/** Source kinds an agent may claim for a proposal. */
export const KnowledgeAgentSourceKind = z.enum(["job", "repo_file", "human_answer", "document"]);
export type KnowledgeAgentSourceKind = z.infer<typeof KnowledgeAgentSourceKind>;

/**
 * Input of `knowledge_propose`: a new entry. It is approved at once only if `sourceKind` is one of the project's
 * trusted sources; otherwise it waits for a review. Secrets in the text are redacted.
 */
export const KnowledgeProposeInput = z.object({
  kind: KnowledgeKind,
  title: Title,
  body: Body.min(1, { error: "The body is empty." }),
  tags: Tags.optional(),
  sourceKind: KnowledgeAgentSourceKind.default("job"),
  /** File path with line (`repo_file`), message ID (`human_answer`) or a short note. Without a value: this job. */
  sourceRef: z.string().trim().min(1).max(500).optional(),
  relatesTo: z.array(KnowledgeRelation).max(10).optional(),
  /** An existing entry of the project this one replaces (knowledge maintenance): adds a `supersedes` relation; the old entry stays until a human decides. */
  supersedes: z.uuid().optional(),
});
export type KnowledgeProposeInput = z.output<typeof KnowledgeProposeInput>;

/** What an agent may attach to an existing entry (traceability: requirement → plan → job → pull request → test). */
export const KnowledgeLinkSourceKind = z.enum(["job", "plan", "pull_request", "test"]);
export type KnowledgeLinkSourceKind = z.infer<typeof KnowledgeLinkSourceKind>;

/**
 * Input of `knowledge_link`: attaches a job, plan, pull request or test file to an entry of the project (usually a
 * requirement or decision) as a source. Without `ref` the agent's own job is attached.
 */
export const KnowledgeLinkInput = z.object({
  entryId: z.uuid(),
  kind: KnowledgeLinkSourceKind,
  /** Pull request number or URL, test file path (with line), plan or job number. Without a value: this job. */
  ref: z.string().trim().min(1).max(500).optional(),
  url: z.string().trim().max(2000).optional(),
  note: z.string().max(KNOWLEDGE_EXCERPT_MAX).optional(),
});
export type KnowledgeLinkInput = z.output<typeof KnowledgeLinkInput>;

export const KnowledgeLinkResult = z.object({ tool: z.literal("knowledge_link"), entryId: z.uuid(), kind: KnowledgeLinkSourceKind, ref: z.string(), /** `false`: the source was already there. */ created: z.boolean() });
export type KnowledgeLinkResult = z.infer<typeof KnowledgeLinkResult>;

/** An entry as the agent sees it (shortened). `uncertain`: still proposed, not reviewed by a human. */
export const KnowledgeBrief = z.object({
  id: z.uuid(),
  kind: KnowledgeKind,
  status: KnowledgeStatus,
  uncertain: z.boolean(),
  scope: KnowledgeScope,
  title: z.string(),
  body: z.string(),
  tags: z.array(z.string()),
  confidence: z.number().nullable(),
  sources: z.array(z.object({ kind: KnowledgeSourceKind, ref: z.string(), url: z.string().nullable() })).max(5),
});
export type KnowledgeBrief = z.infer<typeof KnowledgeBrief>;

export const KnowledgeSearchResult = z.object({ tool: z.literal("knowledge_search"), entries: z.array(KnowledgeBrief).max(KNOWLEDGE_TOOL_LIMIT_MAX), total: z.number().int().min(0) });
export type KnowledgeSearchResult = z.infer<typeof KnowledgeSearchResult>;

export const KnowledgeGetResult = z.object({
  tool: z.literal("knowledge_get"),
  entry: KnowledgeBrief.extend({ body: z.string(), validFrom: IsoTimestamp.nullable(), validUntil: IsoTimestamp.nullable(), supersededBy: z.uuid().nullable() }),
});
export type KnowledgeGetResult = z.infer<typeof KnowledgeGetResult>;

/** One relation on the way from the start entry, as it is stored (`fromId —kind→ toId`). */
export const KnowledgePathStep = z.object({ fromId: z.uuid(), kind: KnowledgeEdgeKind, toId: z.uuid() });
export type KnowledgePathStep = z.infer<typeof KnowledgePathStep>;

/** An entry reached from the start entry: `direction` and `kind` are those of the last step of `path`. */
export const KnowledgeRelatedItem = z.object({
  direction: z.enum(["out", "in"]),
  kind: KnowledgeEdgeKind,
  depth: z.number().int().min(1).max(KNOWLEDGE_RELATED_DEPTH_MAX),
  path: z.array(KnowledgePathStep).min(1).max(KNOWLEDGE_RELATED_DEPTH_MAX),
  /** From depth 2 on, the body is cut short (read it with `knowledge_get`). */
  entry: KnowledgeBrief,
});
export type KnowledgeRelatedItem = z.infer<typeof KnowledgeRelatedItem>;

export const KnowledgeRelatedResult = z.object({
  tool: z.literal("knowledge_related"),
  related: z.array(KnowledgeRelatedItem).max(KNOWLEDGE_RELATED_LIMIT_MAX),
  /** `true`: `limit` cut the result. */
  truncated: z.boolean(),
});
export type KnowledgeRelatedResult = z.infer<typeof KnowledgeRelatedResult>;

export const KnowledgeRulesResult = z.object({ tool: z.literal("knowledge_rules"), entries: z.array(KnowledgeBrief).max(KNOWLEDGE_TOOL_LIMIT_MAX) });
export type KnowledgeRulesResult = z.infer<typeof KnowledgeRulesResult>;

export const KnowledgeProposeResult = z.object({
  tool: z.literal("knowledge_propose"),
  id: z.uuid(),
  status: KnowledgeStatus,
  /** Kinds of secrets that were replaced by `[redacted]`. */
  redacted: z.array(z.string()),
  /** `false` if an entry with the same title and kind already existed and was returned instead. */
  created: z.boolean(),
});
export type KnowledgeProposeResult = z.infer<typeof KnowledgeProposeResult>;

export const KnowledgeGapReason = z.enum(["requirement_not_implemented", "decision_not_justified", "decision_without_reason", "concept_without_rule_or_fact"]);
export type KnowledgeGapReason = z.infer<typeof KnowledgeGapReason>;

/** Why an entry ties projects together. */
export const KnowledgeBridgeReason = z.enum(["concept_in_projects", "similar_across_projects"]);
export type KnowledgeBridgeReason = z.infer<typeof KnowledgeBridgeReason>;

export const KnowledgeInsightKind = z.enum(["gaps", "contradictions", "stale", "clusters", "bridges"]);
export type KnowledgeInsightKind = z.infer<typeof KnowledgeInsightKind>;

/** Input of `knowledge_insights`: what the knowledge graph shows, optionally only around a topic. */
export const KnowledgeInsightsInput = z.object({
  topic: z.string().trim().max(200).optional(),
  /** Without a value: all. */
  kinds: z.array(KnowledgeInsightKind).min(1).max(KnowledgeInsightKind.options.length).optional(),
  /** Per list. */
  limit: z.number().int().min(1).max(KNOWLEDGE_TOOL_LIMIT_MAX).default(KNOWLEDGE_TOOL_LIMIT_DEFAULT),
});
export type KnowledgeInsightsInput = z.output<typeof KnowledgeInsightsInput>;

/** The graph metrics for agents. A list is missing if it was not asked for. */
export const KnowledgeInsights = z.object({
  clusters: z.array(z.object({ id: z.number().int().min(0), label: z.string(), size: z.number().int().min(1), density: z.number() })).max(KNOWLEDGE_TOOL_LIMIT_MAX).optional(),
  gaps: z.array(z.object({ entryId: z.uuid(), title: z.string(), kind: KnowledgeKind, reason: KnowledgeGapReason })).max(KNOWLEDGE_TOOL_LIMIT_MAX).optional(),
  contradictions: z.array(z.object({ aId: z.uuid(), aTitle: z.string(), bId: z.uuid(), bTitle: z.string() })).max(KNOWLEDGE_TOOL_LIMIT_MAX).optional(),
  stale: z.array(z.object({ entryId: z.uuid(), title: z.string(), lastConfirmed: IsoTimestamp })).max(KNOWLEDGE_TOOL_LIMIT_MAX).optional(),
  bridges: z.array(z.object({ entryId: z.uuid(), title: z.string(), reason: KnowledgeBridgeReason })).max(KNOWLEDGE_TOOL_LIMIT_MAX).optional(),
  /** Entries that match `topic`; `null` without a topic. */
  matched: z.number().int().min(0).nullable(),
  /** `true`: `limit` cut at least one list. */
  truncated: z.boolean(),
});
export type KnowledgeInsights = z.infer<typeof KnowledgeInsights>;

export const KnowledgeInsightsResult = KnowledgeInsights.extend({ tool: z.literal("knowledge_insights") });
export type KnowledgeInsightsResult = z.infer<typeof KnowledgeInsightsResult>;

/** Text of an entry for an agent, with the ID to cite. */
export function knowledgeBriefText(entry: KnowledgeBrief): string {
  const flag = entry.uncertain ? " (UNCERTAIN: proposed, not yet reviewed by a human)" : entry.status === "approved" ? "" : ` (${entry.status})`;
  const sources = entry.sources.length === 0 ? "" : `\nSources: ${entry.sources.map((source) => `${source.kind}:${source.ref}`).join("; ")}`;
  return `[${entry.id}] ${entry.kind}: ${entry.title}${flag}\n${entry.body}${sources}`;
}
