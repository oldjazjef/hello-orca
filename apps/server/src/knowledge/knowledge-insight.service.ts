import { Inject, Injectable, NotFoundException } from "@nestjs/common";
import {
  asOfDate,
  KNOWLEDGE_GRAPH_MAX_NODES,
  type KnowledgeScope,
  type KnowledgeCoverage,
  type KnowledgeCoverageItem,
  type KnowledgeEdgeKind,
  KnowledgeGraphQuery,
  type KnowledgeInsights,
  type KnowledgeInsightsInput,
  type KnowledgeGraphResponse,
  type KnowledgeKind,
  type KnowledgeSourceKind,
  type KnowledgeStatus,
  type KnowledgeTrace,
  type KnowledgeTraceItem,
  KnowledgeTraceStage,
} from "@orca/protocol";
import { and, asc, desc, eq, gte, inArray, lte, type SQL, sql } from "drizzle-orm";
import { toIso } from "../common/time.js";
import { DATABASE, type Database } from "../db/database.module.js";
import { knowledgeBases, knowledgeEdges, knowledgeEntries, knowledgeSources, projectKnowledgeSettings, projects } from "../db/schema.js";
import { computeClusters, computeMetrics, degreesOf, type GraphEntry, type GraphLink, isStale } from "./knowledge-graph.js";
import { selectInsights } from "./knowledge-insights.js";
import { topicWords } from "./knowledge-match.js";
import type { KnowledgeViewer } from "./knowledge-visibility.js";
import { KnowledgeService } from "./knowledge.service.js";

/** What a graph is drawn from: everything a project sees, or the entries of one base (workspace, instance). */
export type GraphSource = { readonly viewer: KnowledgeViewer; /** Narrows what the viewer sees further. */ readonly restrict?: SQL | undefined } | { readonly baseId: string };

/** Statuses of the graph when the query names none. */
const DEFAULT_STATUSES: readonly KnowledgeStatus[] = ["proposed", "approved", "outdated"];
/** Statuses whose entries still count for coverage. */
const LIVE_STATUSES: readonly KnowledgeStatus[] = ["proposed", "approved"];
const TRACE_SOURCE_KINDS: readonly KnowledgeSourceKind[] = ["plan", "job", "pull_request", "test"];

/** A related entry at the other end of an edge. */
interface Neighbour {
  readonly ownId: string;
  readonly kind: KnowledgeEdgeKind;
  readonly direction: "out" | "in";
  readonly id: string;
  readonly entryKind: KnowledgeKind;
  readonly title: string;
  readonly status: KnowledgeStatus;
}

/** Whether a requirement is open, implemented (an `implements` edge, a job or a pull request) or tested (a test). */
export function coverageState(counts: { readonly implementedBy: number; readonly jobs: number; readonly pullRequests: number; readonly tests: number }): KnowledgeCoverageItem["state"] {
  if (counts.tests > 0) {
    return "tested";
  }
  return counts.implementedBy > 0 || counts.jobs > 0 || counts.pullRequests > 0 ? "implemented" : "open";
}

/** Only these relations belong to the chain requirement → decision → …; `concerns` or `depends_on` do not carry evidence. */
const CHAIN_EDGE_KINDS = ["implements", "justifies"] as const;

interface GraphRow extends Omit<GraphEntry, "projectId"> {
  readonly createdAt: Date;
  readonly scope: KnowledgeScope;
  readonly projectId: string | null;
}

/** The graph, the trace and the coverage of the knowledge: read-only views over entries, edges and sources. */
@Injectable()
export class KnowledgeInsightService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly knowledge: KnowledgeService,
  ) {}

  private baseCondition(source: GraphSource, scope: KnowledgeGraphQuery["scope"]): SQL | undefined {
    if ("viewer" in source) {
      return and(this.knowledge.visibleCondition(source.viewer), this.knowledge.scopeCondition(source.viewer, scope), source.restrict);
    }
    return eq(knowledgeEntries.baseId, source.baseId);
  }

  private from() {
    return this.db
      .select({
        id: knowledgeEntries.id,
        kind: knowledgeEntries.kind,
        status: knowledgeEntries.status,
        title: knowledgeEntries.title,
        tags: knowledgeEntries.tags,
        bodyLength: sql<number>`length(btrim(${knowledgeEntries.body}))`,
        createdAt: knowledgeEntries.createdAt,
        updatedAt: knowledgeEntries.updatedAt,
        scope: knowledgeBases.scope,
        projectId: knowledgeBases.projectId,
      })
      .from(knowledgeEntries)
      .innerJoin(knowledgeBases, eq(knowledgeBases.id, knowledgeEntries.baseId))
      .leftJoin(projects, eq(projects.id, knowledgeBases.projectId))
      .leftJoin(projectKnowledgeSettings, eq(projectKnowledgeSettings.projectId, knowledgeBases.projectId));
  }

  /** The graph: nodes (capped), the edges between them and the metrics. */
  async graph(source: GraphSource, query: KnowledgeGraphQuery, now: Date = new Date()): Promise<KnowledgeGraphResponse> {
    if (query.asOf !== undefined) {
      return this.graphAsOf(source, query, asOfDate(query.asOf));
    }
    const base = and(
      this.baseCondition(source, query.scope),
      query.kind === undefined ? undefined : eq(knowledgeEntries.kind, query.kind),
      query.status === undefined ? inArray(knowledgeEntries.status, [...DEFAULT_STATUSES]) : eq(knowledgeEntries.status, query.status),
    );
    const window = and(query.since === undefined ? undefined : gte(knowledgeEntries.createdAt, new Date(query.since)), query.until === undefined ? undefined : lte(knowledgeEntries.createdAt, new Date(query.until)));
    const where = and(base, window);
    const [counted] = await this.db
      .select({ total: sql<number>`count(*)::int` })
      .from(knowledgeEntries)
      .innerJoin(knowledgeBases, eq(knowledgeBases.id, knowledgeEntries.baseId))
      .leftJoin(projects, eq(projects.id, knowledgeBases.projectId))
      .leftJoin(projectKnowledgeSettings, eq(projectKnowledgeSettings.projectId, knowledgeBases.projectId))
      .where(where);
    const [bounds] = await this.db
      .select({ from: sql<Date | null>`min(${knowledgeEntries.createdAt})`, to: sql<Date | null>`max(${knowledgeEntries.createdAt})` })
      .from(knowledgeEntries)
      .innerJoin(knowledgeBases, eq(knowledgeBases.id, knowledgeEntries.baseId))
      .leftJoin(projects, eq(projects.id, knowledgeBases.projectId))
      .leftJoin(projectKnowledgeSettings, eq(projectKnowledgeSettings.projectId, knowledgeBases.projectId))
      .where(base);
    const total = counted?.total ?? 0;
    const rows = await this.from().where(where).orderBy(desc(knowledgeEntries.createdAt), asc(knowledgeEntries.id)).limit(KNOWLEDGE_GRAPH_MAX_NODES);
    const ids = rows.map((row) => row.id);
    const edgeRows =
      ids.length === 0
        ? []
        : await this.db
            .select({ id: knowledgeEdges.id, from: knowledgeEdges.fromId, to: knowledgeEdges.toId, kind: knowledgeEdges.kind })
            .from(knowledgeEdges)
            .where(and(inArray(knowledgeEdges.fromId, ids), inArray(knowledgeEdges.toId, ids)))
            .orderBy(asc(knowledgeEdges.createdAt), asc(knowledgeEdges.id));
    return this.assemble(rows, edgeRows, {
      total,
      range: bounds?.from == null || bounds.to == null ? null : { from: toIso(new Date(bounds.from)), to: toIso(new Date(bounds.to)) },
      now,
      staleDays: query.staleDays,
    });
  }

  /** The graph of the past: entries and relations that existed at `at`, with the values of then; ages count from `at`. */
  private async graphAsOf(source: GraphSource, query: KnowledgeGraphQuery, at: Date): Promise<KnowledgeGraphResponse> {
    const statuses = query.status === undefined ? DEFAULT_STATUSES : [query.status];
    const matching = (await this.knowledge.recordsAsOf(this.baseCondition(source, query.scope), at)).filter(
      (record) => statuses.includes(record.entry.status) && (query.kind === undefined || record.entry.kind === query.kind),
    );
    const times = matching.map((record) => record.entry.createdAt.getTime());
    const since = query.since === undefined ? -Infinity : new Date(query.since).getTime();
    const until = query.until === undefined ? Infinity : new Date(query.until).getTime();
    const windowed = matching.filter((record) => record.entry.createdAt.getTime() >= since && record.entry.createdAt.getTime() <= until);
    const rows = windowed.slice(0, KNOWLEDGE_GRAPH_MAX_NODES).map((record) => ({
      id: record.entry.id,
      kind: record.entry.kind,
      status: record.entry.status,
      title: record.entry.title,
      tags: record.entry.tags,
      bodyLength: record.entry.body.trim().length,
      createdAt: record.entry.createdAt,
      updatedAt: record.entry.updatedAt,
      scope: record.scope,
      projectId: record.baseProjectId,
    }));
    const ids = rows.map((row) => row.id);
    const edgeRows =
      ids.length === 0
        ? []
        : await this.db
            .select({ id: knowledgeEdges.id, from: knowledgeEdges.fromId, to: knowledgeEdges.toId, kind: knowledgeEdges.kind })
            .from(knowledgeEdges)
            .where(and(inArray(knowledgeEdges.fromId, ids), inArray(knowledgeEdges.toId, ids), lte(knowledgeEdges.createdAt, at)))
            .orderBy(asc(knowledgeEdges.createdAt), asc(knowledgeEdges.id));
    return this.assemble(rows, edgeRows, {
      total: windowed.length,
      range: times.length === 0 ? null : { from: toIso(new Date(Math.min(...times))), to: toIso(new Date(Math.max(...times))) },
      now: at,
      staleDays: query.staleDays,
    });
  }

  private async assemble(
    rows: readonly GraphRow[],
    edgeRows: GraphLink[],
    info: { readonly total: number; readonly range: KnowledgeGraphResponse["range"]; readonly now: Date; readonly staleDays: number },
  ): Promise<KnowledgeGraphResponse> {
    const entries: GraphEntry[] = rows.map((row) => ({ id: row.id, kind: row.kind, status: row.status, title: row.title, tags: row.tags, bodyLength: row.bodyLength, projectId: row.projectId, updatedAt: row.updatedAt }));
    const links: GraphLink[] = edgeRows;
    const clusters = computeClusters(entries, links);
    const degrees = degreesOf(entries, links);
    const projectIds = [...new Set(rows.flatMap((row) => (row.projectId === null ? [] : [row.projectId])))];
    const projectRows = projectIds.length === 0 ? [] : await this.db.select({ id: projects.id, name: projects.name }).from(projects).where(inArray(projects.id, projectIds));
    return {
      nodes: rows.map((row) => ({
        id: row.id,
        kind: row.kind,
        status: row.status,
        title: row.title,
        scope: row.scope,
        projectId: row.projectId,
        degree: degrees.get(row.id) ?? 0,
        createdAt: toIso(row.createdAt),
        updatedAt: toIso(row.updatedAt),
        stale: isStale(row, info.now, info.staleDays),
        clusterId: clusters.get(row.id) ?? 0,
      })),
      edges: edgeRows,
      metrics: computeMetrics(entries, links, clusters, info.now, info.staleDays),
      truncated: info.total > rows.length,
      total: info.total,
      range: info.range,
      projects: projectRows,
    };
  }

  /** The graph metrics for agents (`knowledge_insights`), over the same graph as the graph view. */
  async insights(viewer: KnowledgeViewer, input: KnowledgeInsightsInput, restrict?: SQL): Promise<KnowledgeInsights> {
    const graph = await this.graph({ viewer, restrict }, KnowledgeGraphQuery.parse({}));
    const topic = input.topic === "" ? undefined : input.topic;
    return selectInsights(graph, input, topic === undefined ? undefined : await this.matching(graph.nodes.map((node) => node.id), topic));
  }

  /** The entries among `ids` that match a topic: any of its words (as a prefix) in title, text or tags. */
  private async matching(ids: readonly string[], topic: string): Promise<Set<string>> {
    if (ids.length === 0) {
      return new Set();
    }
    const words = topicWords(topic);
    const query = words.length === 0 ? sql`websearch_to_tsquery('simple', ${topic})` : sql`to_tsquery('simple', ${words.map((word) => `${word}:*`).join(" | ")})`;
    const rows = await this.db
      .select({ id: knowledgeEntries.id })
      .from(knowledgeEntries)
      .where(and(inArray(knowledgeEntries.id, [...ids]), sql`${knowledgeEntries.search} @@ ${query}`));
    return new Set(rows.map((row) => row.id));
  }

  /** Entries at the other end of the edges of `ids`, in both directions, that the viewer sees. */
  private async neighbours(ids: readonly string[], viewer: KnowledgeViewer): Promise<Neighbour[]> {
    if (ids.length === 0) {
      return [];
    }
    const result: Neighbour[] = [];
    for (const direction of ["out", "in"] as const) {
      const own = direction === "out" ? knowledgeEdges.fromId : knowledgeEdges.toId;
      const other = direction === "out" ? knowledgeEdges.toId : knowledgeEdges.fromId;
      const rows = await this.db
        .select({ ownId: own, kind: knowledgeEdges.kind, id: knowledgeEntries.id, entryKind: knowledgeEntries.kind, title: knowledgeEntries.title, status: knowledgeEntries.status })
        .from(knowledgeEdges)
        .innerJoin(knowledgeEntries, eq(knowledgeEntries.id, other))
        .innerJoin(knowledgeBases, eq(knowledgeBases.id, knowledgeEntries.baseId))
        .leftJoin(projects, eq(projects.id, knowledgeBases.projectId))
        .leftJoin(projectKnowledgeSettings, eq(projectKnowledgeSettings.projectId, knowledgeBases.projectId))
        .where(and(inArray(own, [...ids]), inArray(knowledgeEdges.kind, [...CHAIN_EDGE_KINDS]), this.knowledge.visibleCondition(viewer)))
        .orderBy(asc(knowledgeEdges.createdAt), asc(knowledgeEdges.id));
      result.push(...rows.map((row) => ({ ...row, direction })));
    }
    return result;
  }

  private async traceSources(entryIds: readonly string[]) {
    if (entryIds.length === 0) {
      return [];
    }
    return this.db
      .select({ entryId: knowledgeSources.entryId, kind: knowledgeSources.kind, ref: knowledgeSources.ref, url: knowledgeSources.url })
      .from(knowledgeSources)
      .where(and(inArray(knowledgeSources.entryId, [...entryIds]), inArray(knowledgeSources.kind, [...TRACE_SOURCE_KINDS])))
      .orderBy(asc(knowledgeSources.createdAt), asc(knowledgeSources.id));
  }

  /**
   * The chain around an entry: the requirement it belongs to (the entry itself, or the requirements it is related to),
   * the decisions around them, and the plans, jobs, pull requests and tests that are attached as sources to any of these
   * entries or their direct neighbours.
   */
  async trace(viewer: KnowledgeViewer, entryId: string): Promise<KnowledgeTrace> {
    const record = await this.knowledge.recordWhere(entryId, this.knowledge.visibleCondition(viewer));
    if (record === undefined) {
      throw new NotFoundException("Knowledge entry not found.");
    }
    const self = { id: record.entry.id, kind: record.entry.kind, title: record.entry.title };
    const around = await this.neighbours([self.id], viewer);
    const live = (status: KnowledgeStatus): boolean => status === "approved" || status === "proposed" || status === "outdated";
    const requirements = new Map<string, string>();
    if (self.kind === "requirement") {
      requirements.set(self.id, self.title);
    }
    for (const neighbour of around) {
      if (neighbour.entryKind === "requirement" && live(neighbour.status)) {
        requirements.set(neighbour.id, neighbour.title);
      }
    }
    const requirementNeighbours = await this.neighbours([...requirements.keys()], viewer);
    const decisions = new Map<string, string>();
    if (self.kind === "decision") {
      decisions.set(self.id, self.title);
    }
    for (const neighbour of [...around, ...requirementNeighbours]) {
      if (neighbour.entryKind === "decision" && live(neighbour.status)) {
        decisions.set(neighbour.id, neighbour.title);
      }
    }
    const carriers = new Map<string, string>([[self.id, self.title], ...requirements, ...decisions]);
    for (const neighbour of [...around, ...requirementNeighbours]) {
      if (live(neighbour.status)) {
        carriers.set(neighbour.id, neighbour.title);
      }
    }
    const sources = await this.traceSources([...carriers.keys()]);
    const stages: Record<KnowledgeTraceStage, KnowledgeTraceItem[]> = { requirement: [], decision: [], plan: [], job: [], pull_request: [], test: [] };
    for (const [id, title] of requirements) {
      stages.requirement.push({ stage: "requirement", entryId: id, label: title, ref: null, url: null, sourceKind: null });
    }
    for (const [id, title] of decisions) {
      stages.decision.push({ stage: "decision", entryId: id, label: title, ref: null, url: null, sourceKind: null });
    }
    const seen = new Set<string>();
    for (const source of sources) {
      const stage = source.kind === "plan" || source.kind === "job" || source.kind === "pull_request" || source.kind === "test" ? source.kind : undefined;
      const key = `${source.kind}:${source.ref}`;
      if (stage === undefined || seen.has(key)) {
        continue;
      }
      seen.add(key);
      stages[stage].push({ stage, entryId: source.entryId, label: source.ref, ref: source.ref, url: source.url, sourceKind: source.kind });
    }
    return { entryId, stages: KnowledgeTraceStage.options.map((stage) => ({ stage, items: stages[stage] })) };
  }

  /** The requirements the project sees, each open, implemented or tested (derived from edges and sources). */
  async coverage(viewer: KnowledgeViewer): Promise<KnowledgeCoverage> {
    const rows = await this.from()
      .where(and(this.knowledge.visibleCondition(viewer), eq(knowledgeEntries.kind, "requirement"), inArray(knowledgeEntries.status, [...LIVE_STATUSES])))
      .orderBy(asc(knowledgeEntries.title), asc(knowledgeEntries.id))
      .limit(500);
    const ids = rows.map((row) => row.id);
    const around = await this.neighbours(ids, viewer);
    const carriers = new Map<string, Set<string>>(ids.map((id) => [id, new Set([id])]));
    for (const neighbour of around) {
      if (neighbour.status === "approved" || neighbour.status === "proposed") {
        carriers.get(neighbour.ownId)?.add(neighbour.id);
      }
    }
    const sources = await this.traceSources([...new Set([...carriers.values()].flatMap((set) => [...set]))]);
    const items: KnowledgeCoverageItem[] = rows.map((row) => {
      const mine = carriers.get(row.id) ?? new Set<string>();
      const own = sources.filter((source) => mine.has(source.entryId));
      const count = (kind: KnowledgeSourceKind): number => new Set(own.filter((source) => source.kind === kind).map((source) => source.ref)).size;
      const implementedBy = around.filter((neighbour) => neighbour.ownId === row.id && neighbour.direction === "in" && neighbour.kind === "implements").length;
      const counts = { implementedBy, jobs: count("job"), pullRequests: count("pull_request"), tests: count("test") };
      return { entryId: row.id, title: row.title, status: row.status, state: coverageState(counts), jobs: counts.jobs, pullRequests: counts.pullRequests, tests: counts.tests };
    });
    return {
      items,
      counts: { open: items.filter((item) => item.state === "open").length, implemented: items.filter((item) => item.state === "implemented").length, tested: items.filter((item) => item.state === "tested").length },
    };
  }
}

