import { KnowledgeAsOf } from "./knowledge-external.js";
import { z } from "zod";
import { IsoTimestamp } from "./workspaces.js";
import { KnowledgeEdgeKind, KnowledgeKind, KnowledgeScope, KnowledgeScopeFilter, KnowledgeSourceKind, KnowledgeStatus } from "./knowledge.js";

// Knowledge base, stage 2: graph view with metrics, proactive hints in the chat, traceability and coverage, the
// project starter and the briefing. The pure computations (clusters, density, gaps, matching) are on the server; the
// schemas below are what travels over HTTP.

/** At most this many nodes are returned by the graph endpoint; more set `truncated`. */
export const KNOWLEDGE_GRAPH_MAX_NODES = 2000;
/** Entries not confirmed or edited for this many days count as stale (default of the query). */
export const KNOWLEDGE_STALE_DAYS_DEFAULT = 90;

// ---------------------------------------------------------------- Graph

/** Query of `GET …/knowledge/graph`: like the list filters, plus a time window over the creation date of the entries. */
export const KnowledgeGraphQuery = z.object({
  kind: KnowledgeKind.optional(),
  /** Without a value: proposed, approved and outdated entries (rejected and superseded ones only when asked for). */
  status: KnowledgeStatus.optional(),
  scope: KnowledgeScopeFilter.default("all"),
  /** Entries created at or after this time. */
  since: IsoTimestamp.optional(),
  /** Entries created at or before this time. */
  until: IsoTimestamp.optional(),
  /** Time travel: the graph as of this day or moment. */
  asOf: KnowledgeAsOf.optional(),
  staleDays: z.coerce.number().int().min(1).max(3650).default(KNOWLEDGE_STALE_DAYS_DEFAULT),
});
export type KnowledgeGraphQuery = z.output<typeof KnowledgeGraphQuery>;
export type KnowledgeGraphQueryInput = z.input<typeof KnowledgeGraphQuery>;

export const KnowledgeGraphNode = z.object({
  id: z.uuid(),
  kind: KnowledgeKind,
  status: KnowledgeStatus,
  title: z.string(),
  scope: KnowledgeScope,
  /** The project whose base holds the entry; `null` for workspace and instance entries. */
  projectId: z.uuid().nullable(),
  /** Number of edges in the returned graph (both directions). */
  degree: z.number().int().min(0),
  createdAt: IsoTimestamp,
  updatedAt: IsoTimestamp,
  /** Not confirmed or edited for `staleDays`. */
  stale: z.boolean(),
  clusterId: z.number().int().min(0),
});
export type KnowledgeGraphNode = z.infer<typeof KnowledgeGraphNode>;

export const KnowledgeGraphEdge = z.object({ id: z.uuid(), from: z.uuid(), to: z.uuid(), kind: KnowledgeEdgeKind });
export type KnowledgeGraphEdge = z.infer<typeof KnowledgeGraphEdge>;

export const KnowledgeGapReason = z.enum(["requirement_not_implemented", "decision_not_justified", "decision_without_reason", "concept_without_rule_or_fact"]);
export type KnowledgeGapReason = z.infer<typeof KnowledgeGapReason>;

export const KnowledgeGraphCluster = z.object({
  id: z.number().int().min(0),
  size: z.number().int().min(1),
  /** The most frequent tag of its entries, otherwise the title of its best connected entry. */
  label: z.string(),
  /** Edges inside the cluster divided by the possible edges. */
  density: z.number().min(0).max(1),
});
export type KnowledgeGraphCluster = z.infer<typeof KnowledgeGraphCluster>;

export const KnowledgeGraphMetrics = z.object({
  nodeCount: z.number().int().min(0),
  edgeCount: z.number().int().min(0),
  /** Edges divided by the possible edges (n·(n−1)/2) over all nodes. */
  density: z.number().min(0).max(1),
  clusters: z.array(KnowledgeGraphCluster),
  gaps: z.array(z.object({ entryId: z.uuid(), reason: KnowledgeGapReason })),
  contradictions: z.array(z.object({ edgeId: z.uuid(), fromId: z.uuid(), toId: z.uuid() })),
  stale: z.array(z.object({ entryId: z.uuid(), days: z.number().int().min(0) })),
  /** Concepts used by entries of several projects, and `similar_to` edges between projects. */
  bridges: z.array(z.object({ entryId: z.uuid(), projectIds: z.array(z.uuid()), reason: z.enum(["concept_in_projects", "similar_across_projects"]) })),
});
export type KnowledgeGraphMetrics = z.infer<typeof KnowledgeGraphMetrics>;

export const KnowledgeGraphResponse = z.object({
  nodes: z.array(KnowledgeGraphNode),
  edges: z.array(KnowledgeGraphEdge),
  metrics: KnowledgeGraphMetrics,
  /** More entries matched than the cap allows; the newest are shown. */
  truncated: z.boolean(),
  /** Number of entries that match the filters (before the cap). */
  total: z.number().int().min(0),
  /** Oldest and newest creation date of the matching entries, for the time slider; `null` if there are none. */
  range: z.object({ from: IsoTimestamp, to: IsoTimestamp }).nullable(),
  /** Names of the projects behind `projectId` of the nodes. */
  projects: z.array(z.object({ id: z.uuid(), name: z.string() })),
});
export type KnowledgeGraphResponse = z.infer<typeof KnowledgeGraphResponse>;

// ---------------------------------------------------------------- Traceability and coverage

export const KnowledgeTraceStage = z.enum(["requirement", "decision", "plan", "job", "pull_request", "test"]);
export type KnowledgeTraceStage = z.infer<typeof KnowledgeTraceStage>;

/** One link of the chain: an entry (requirement, decision) or a source (plan, job, pull request, test). */
export const KnowledgeTraceItem = z.object({
  stage: KnowledgeTraceStage,
  /** The entry for `requirement` and `decision`; the entry that carries the source otherwise. */
  entryId: z.uuid(),
  label: z.string(),
  /** Source reference (`job #12`, a pull request number, a test path); `null` for entries. */
  ref: z.string().nullable(),
  url: z.string().nullable(),
  sourceKind: KnowledgeSourceKind.nullable(),
});
export type KnowledgeTraceItem = z.infer<typeof KnowledgeTraceItem>;

/** `GET …/knowledge/:id/trace`: requirement → decisions → plans → jobs → pull requests → tests around an entry. */
export const KnowledgeTrace = z.object({
  entryId: z.uuid(),
  stages: z.array(z.object({ stage: KnowledgeTraceStage, items: z.array(KnowledgeTraceItem) })),
});
export type KnowledgeTrace = z.infer<typeof KnowledgeTrace>;

export const KnowledgeCoverageState = z.enum(["open", "implemented", "tested"]);
export type KnowledgeCoverageState = z.infer<typeof KnowledgeCoverageState>;

export const KnowledgeCoverageItem = z.object({
  entryId: z.uuid(),
  title: z.string(),
  status: KnowledgeStatus,
  state: KnowledgeCoverageState,
  /** How many jobs, pull requests and tests are linked. */
  jobs: z.number().int().min(0),
  pullRequests: z.number().int().min(0),
  tests: z.number().int().min(0),
});
export type KnowledgeCoverageItem = z.infer<typeof KnowledgeCoverageItem>;

/** `GET …/knowledge/coverage`: the requirements the project sees, each open, implemented or tested. */
export const KnowledgeCoverage = z.object({
  items: z.array(KnowledgeCoverageItem),
  counts: z.object({ open: z.number().int().min(0), implemented: z.number().int().min(0), tested: z.number().int().min(0) }),
});
export type KnowledgeCoverage = z.infer<typeof KnowledgeCoverage>;

// ---------------------------------------------------------------- Proactive hints in the chat

export const KnowledgeHintStage = z.enum(["request", "plan", "job"]);
export type KnowledgeHintStage = z.infer<typeof KnowledgeHintStage>;

/** `hints`: information only; `ask`: asks whether to apply; `auto`: tells which rules were applied. */
export const KnowledgeHintMode = z.enum(["hints", "ask", "auto"]);
export type KnowledgeHintMode = z.infer<typeof KnowledgeHintMode>;

/** `pending`: an `ask` card that waits for an answer; `info`: nothing to answer. */
export const KnowledgeHintStatus = z.enum(["pending", "applied", "declined", "never", "info"]);
export type KnowledgeHintStatus = z.infer<typeof KnowledgeHintStatus>;

export const KnowledgeHintEntry = z.object({
  entryId: z.uuid(),
  kind: KnowledgeKind,
  title: z.string(),
  /** First sentence of the entry. */
  snippet: z.string(),
  scope: KnowledgeScope,
  projectId: z.uuid().nullable(),
  /** Name of the project (or workspace / instance) the entry comes from. */
  origin: z.string(),
});
export type KnowledgeHintEntry = z.infer<typeof KnowledgeHintEntry>;

/** The "Related knowledge" card under a request, a plan or a job start. Shown on a chat message of kind `system`. */
export const KnowledgeHint = z.object({
  id: z.uuid(),
  mode: KnowledgeHintMode,
  stage: KnowledgeHintStage,
  status: KnowledgeHintStatus,
  entries: z.array(KnowledgeHintEntry).min(1).max(5),
  /** `ask`: the decision entries created when the person said yes. */
  appliedEntryIds: z.array(z.uuid()).default([]),
  answeredBy: z.string().nullable().default(null),
});
export type KnowledgeHint = z.infer<typeof KnowledgeHint>;

export const KnowledgeHintChoice = z.enum(["yes", "no", "never"]);
export type KnowledgeHintChoice = z.infer<typeof KnowledgeHintChoice>;

/** Body of `POST …/knowledge/hints/:hintId/answer`: "Yes, apply" / "No" / "Never for this project". */
export const AnswerKnowledgeHintRequest = z.object({ choice: KnowledgeHintChoice });
export type AnswerKnowledgeHintRequest = z.infer<typeof AnswerKnowledgeHintRequest>;

// ---------------------------------------------------------------- Starter and briefing

/** An entry of another base that fits a new project. */
export const KnowledgeStarterSuggestion = z.object({
  entryId: z.uuid(),
  kind: KnowledgeKind,
  title: z.string(),
  body: z.string(),
  tags: z.array(z.string()),
  scope: KnowledgeScope,
  origin: z.string(),
  /** How well it fits the project's name and description (higher = better). */
  score: z.number(),
});
export type KnowledgeStarterSuggestion = z.infer<typeof KnowledgeStarterSuggestion>;

export const KnowledgeStarterSuggestionsResponse = z.object({ suggestions: z.array(KnowledgeStarterSuggestion) });
export type KnowledgeStarterSuggestionsResponse = z.infer<typeof KnowledgeStarterSuggestionsResponse>;

export const KNOWLEDGE_STARTER_MAX = 30;

/** Body of `POST …/knowledge/starter`: copies the chosen entries into the project as approved entries. */
export const KnowledgeStarterRequest = z.object({ entryIds: z.array(z.uuid()).min(1).max(KNOWLEDGE_STARTER_MAX) });
export type KnowledgeStarterRequest = z.infer<typeof KnowledgeStarterRequest>;

export const KnowledgeStarterResponse = z.object({ created: z.number().int().min(0), skipped: z.number().int().min(0) });
export type KnowledgeStarterResponse = z.infer<typeof KnowledgeStarterResponse>;

/** Response of `POST …/knowledge/briefing`: the job that explains the project from its knowledge. */
export const KnowledgeBriefingJobResponse = z.object({ jobId: z.uuid(), jobNumber: z.number().int().min(1) });
export type KnowledgeBriefingJobResponse = z.infer<typeof KnowledgeBriefingJobResponse>;
