import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import {
  type AddKnowledgeEdgeRequest,
  asOfDate,
  type BulkApproveKnowledgeResponse,
  type CreateKnowledgeEntryRequest,
  DEFAULT_KNOWLEDGE_SETTINGS,
  KNOWLEDGE_BRIEFING_RULES_MAX,
  type KnowledgeAction,
  type KnowledgeBriefing,
  type KnowledgeEdgeEnd,
  type KnowledgeEdgeKind,
  type KnowledgeEntry,
  type KnowledgeEntryDetail,
  type KnowledgeKind,
  type KnowledgeListResponse,
  type KnowledgeReviewActivity,
  type KnowledgeScope,
  type KnowledgeSettings,
  type KnowledgeSource,
  type KnowledgeSourceInput,
  type KnowledgeStatus,
  type ListKnowledgeQuery,
  redactSecrets,
  type UpdateKnowledgeEntryRequest,
  type UpdateKnowledgeSettingsRequest,
} from "@orca/protocol";
import { and, asc, desc, eq, inArray, isNull, lte, ne, or, type SQL, sql } from "drizzle-orm";
import { toIso } from "../common/time.js";
import { DATABASE, type Database, type Transaction } from "../db/database.module.js";
import {
  type KnowledgeBaseRow,
  type KnowledgeEntryRow,
  knowledgeBases,
  knowledgeEdges,
  knowledgeEntries,
  knowledgeHistory,
  jobs,
  knowledgeSources,
  projectKnowledgeSettings,
  projects,
  users,
} from "../db/schema.js";
import { PUBSUB, type PubSub } from "../realtime/pubsub.js";
import { knowledgeEmbeddings } from "./knowledge-embeddings-table.js";
import { KnowledgeEmbeddingsService, type QueryEmbedding } from "./knowledge-embeddings.service.js";
import { rankBriefingRules } from "./knowledge-match.js";
import { reciprocalRankFusion } from "./knowledge-fusion.js";
import { entryAsOf, matchesText } from "./knowledge-time-travel.js";
import { type KnowledgeViewer, type SharingSettings } from "./knowledge-visibility.js";

/** Who does something: a person, an agent job or hello-orca itself. */
export type KnowledgeActing =
  | { readonly kind: "user"; readonly userId: string; readonly name: string }
  | { readonly kind: "agent"; readonly jobId: string; readonly jobNumber: number }
  | { readonly kind: "system" };

/** What the caller of a write operation may do in one base. */
export interface ManageContext {
  readonly baseId: string;
  readonly scope: KnowledgeScope;
  /** Project of a project base; workspace of a workspace base. */
  readonly projectId: string | null;
  readonly workspaceId: string | null;
  readonly actor: KnowledgeActing;
  /** May approve, reject, merge and edit freely. */
  readonly mayReview: boolean;
  /** May promote entries to these scopes. */
  readonly promoteTo: readonly ("workspace" | "instance")[];
  /** The project looking (to check that related entries are visible); without it relations stay within the base. */
  readonly viewer: KnowledgeViewer | undefined;
}

/** A row with everything needed for an entry view. */
interface EntryRecord {
  readonly entry: Omit<KnowledgeEntryRow, "search">;
  readonly scope: KnowledgeScope;
  readonly baseProjectId: string | null;
  readonly workspaceId: string | null;
  readonly sourceCount: number;
  readonly rank: number | null;
}

/** Input of the low-level creation shared by all callers. */
export interface NewKnowledgeEntry {
  readonly kind: KnowledgeKind;
  readonly title: string;
  readonly body: string;
  readonly tags?: readonly string[] | undefined;
  readonly confidence?: number | null | undefined;
  readonly confidentiality?: KnowledgeEntryRow["confidentiality"] | undefined;
  readonly validFrom?: string | null | undefined;
  readonly validUntil?: string | null | undefined;
  readonly status: KnowledgeStatus;
  readonly sources?: readonly KnowledgeSourceInput[] | undefined;
  readonly relations?: readonly { readonly toId: string; readonly kind: KnowledgeEdgeKind }[] | undefined;
}

/** The columns of an entry without the generated search vector. */
const entryColumns = {
  id: knowledgeEntries.id,
  baseId: knowledgeEntries.baseId,
  kind: knowledgeEntries.kind,
  status: knowledgeEntries.status,
  title: knowledgeEntries.title,
  body: knowledgeEntries.body,
  tags: knowledgeEntries.tags,
  confidence: knowledgeEntries.confidence,
  confidentiality: knowledgeEntries.confidentiality,
  validFrom: knowledgeEntries.validFrom,
  validUntil: knowledgeEntries.validUntil,
  supersededBy: knowledgeEntries.supersededBy,
  createdByKind: knowledgeEntries.createdByKind,
  createdByUserId: knowledgeEntries.createdByUserId,
  createdByJobId: knowledgeEntries.createdByJobId,
  createdByName: knowledgeEntries.createdByName,
  createdAt: knowledgeEntries.createdAt,
  updatedAt: knowledgeEntries.updatedAt,
  flaggedReason: knowledgeEntries.flaggedReason,
  flaggedAt: knowledgeEntries.flaggedAt,
  maintenanceCheckedAt: knowledgeEntries.maintenanceCheckedAt,
};

/** Escape for `ILIKE`: `%`, `_` and `\` stand for themselves. */
function likeContains(text: string): string {
  return `%${text.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
}

/** Time travel reads at most this many entries (the newest). */
const AS_OF_MAX_ENTRIES = 5000;
/** Hybrid search: how many hits each side contributes, and how far (cosine distance) a vector hit may be. */
const HYBRID_FULL_TEXT_MAX = 100;
const HYBRID_VECTOR_MAX = 30;
const VECTOR_MAX_DISTANCE = 0.75;

function unique(values: readonly string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter((value) => value !== ""))];
}

/** Only entries that are valid now. */
export const VALID_NOW = sql`(${knowledgeEntries.validUntil} is null or ${knowledgeEntries.validUntil} > now()) and (${knowledgeEntries.validFrom} is null or ${knowledgeEntries.validFrom} <= now())`;

/** How many approved rules (the most recently confirmed) are ranked for a job briefing. */
const BRIEFING_CANDIDATES_MAX = 500;

/**
 * The knowledge bases: bases (created on first use), entries with sources, relations and history, the review workflow,
 * visibility across projects, full-text search and the project settings. Agents' tools and the sync of references use
 * the same primitives.
 */
@Injectable()
export class KnowledgeService {
  constructor(
    @Inject(DATABASE) readonly db: Database,
    @Inject(PUBSUB) private readonly pubsub: PubSub,
    private readonly embeddings: KnowledgeEmbeddingsService,
  ) {}

  // ------------------------------------------------------------------ Bases and contexts

  /** The base of a scope; created on first use. */
  async baseFor(scope: "instance"): Promise<KnowledgeBaseRow>;
  async baseFor(scope: "workspace" | "project", id: string): Promise<KnowledgeBaseRow>;
  async baseFor(scope: KnowledgeScope, id?: string): Promise<KnowledgeBaseRow> {
    const where =
      scope === "instance"
        ? eq(knowledgeBases.scope, "instance")
        : scope === "workspace"
          ? and(eq(knowledgeBases.scope, "workspace"), eq(knowledgeBases.workspaceId, id ?? ""))
          : and(eq(knowledgeBases.scope, "project"), eq(knowledgeBases.projectId, id ?? ""));
    const [existing] = await this.db.select().from(knowledgeBases).where(where).limit(1);
    if (existing !== undefined) {
      return existing;
    }
    await this.db
      .insert(knowledgeBases)
      .values({ scope, workspaceId: scope === "workspace" ? (id ?? null) : null, projectId: scope === "project" ? (id ?? null) : null })
      .onConflictDoNothing();
    const [created] = await this.db.select().from(knowledgeBases).where(where).limit(1);
    if (created === undefined) {
      throw new Error("Knowledge base not created.");
    }
    return created;
  }

  /** Name of a person for the history. */
  async actingUser(userId: string): Promise<KnowledgeActing> {
    const [user] = await this.db.select({ name: users.displayName }).from(users).where(eq(users.id, userId)).limit(1);
    return { kind: "user", userId, name: user?.name ?? "" };
  }

  /** Context for writing in a project's base. `role` is the caller's role in the workspace. */
  async projectContext(workspaceId: string, projectId: string, actor: KnowledgeActing, role: "owner" | "admin" | "member"): Promise<ManageContext> {
    const base = await this.baseFor("project", projectId);
    const settings = await this.settings(projectId);
    const manager = role === "owner" || role === "admin";
    return {
      baseId: base.id,
      scope: "project",
      projectId,
      workspaceId,
      actor,
      mayReview: settings.reviewers === "members" || manager,
      promoteTo: manager ? ["workspace"] : [],
      viewer: { projectId, workspaceId, agent: false },
    };
  }

  /** The viewer of a project for read access. */
  viewerOf(workspaceId: string, projectId: string, agent = false): KnowledgeViewer {
    return { projectId, workspaceId, agent };
  }

  // ------------------------------------------------------------------ Settings

  /** The project's knowledge settings (defaults while nothing was saved). */
  async settings(projectId: string): Promise<KnowledgeSettings> {
    const [row] = await this.db.select().from(projectKnowledgeSettings).where(eq(projectKnowledgeSettings.projectId, projectId)).limit(1);
    if (row === undefined) {
      return { ...DEFAULT_KNOWLEDGE_SETTINGS, trustedSources: [...DEFAULT_KNOWLEDGE_SETTINGS.trustedSources] };
    }
    let lastScan: KnowledgeSettings["lastScan"] = null;
    if (row.lastScanJobId !== null && row.lastScanAt !== null) {
      const [job] = await this.db.select({ number: jobs.number }).from(jobs).where(eq(jobs.id, row.lastScanJobId)).limit(1);
      lastScan = job === undefined ? null : { jobId: row.lastScanJobId, jobNumber: job.number, at: toIso(row.lastScanAt) };
    }
    return {
      proactivity: row.proactivity,
      trustedSources: row.trustedSources,
      reviewers: row.reviewers,
      shareWith: row.shareWith,
      shareProjectIds: row.shareProjectIds,
      reviewCountsAsWaiting: row.reviewCountsAsWaiting,
      lastScan,
      maxHints: row.maxHints,
      suppressedEntryIds: row.suppressedEntryIds,
    };
  }

  async updateSettings(workspaceId: string, projectId: string, request: UpdateKnowledgeSettingsRequest): Promise<KnowledgeSettings> {
    if (request.shareProjectIds !== undefined) {
      const ids = unique(request.shareProjectIds).filter((id) => id !== projectId);
      const found = ids.length === 0 ? [] : await this.db.select({ id: projects.id }).from(projects).where(and(eq(projects.workspaceId, workspaceId), inArray(projects.id, ids)));
      if (found.length !== ids.length) {
        throw new BadRequestException("Only other projects of this workspace can be chosen to share with.");
      }
    }
    const values = {
      ...(request.proactivity === undefined ? {} : { proactivity: request.proactivity }),
      ...(request.trustedSources === undefined ? {} : { trustedSources: [...new Set(request.trustedSources)] }),
      ...(request.reviewers === undefined ? {} : { reviewers: request.reviewers }),
      ...(request.shareWith === undefined ? {} : { shareWith: request.shareWith }),
      ...(request.shareProjectIds === undefined ? {} : { shareProjectIds: unique(request.shareProjectIds).filter((id) => id !== projectId) }),
      ...(request.reviewCountsAsWaiting === undefined ? {} : { reviewCountsAsWaiting: request.reviewCountsAsWaiting }),
      ...(request.maxHints === undefined ? {} : { maxHints: request.maxHints }),
      ...(request.suppressedEntryIds === undefined ? {} : { suppressedEntryIds: unique(request.suppressedEntryIds) }),
    };
    await this.db
      .insert(projectKnowledgeSettings)
      .values({ projectId, ...values })
      .onConflictDoUpdate({ target: projectKnowledgeSettings.projectId, set: { ...values, updatedAt: new Date() } });
    await this.changed(projectId);
    return this.settings(projectId);
  }

  /** "Never for this project": entries that are not suggested again. */
  async suppress(projectId: string, entryIds: readonly string[]): Promise<void> {
    const current = (await this.settings(projectId)).suppressedEntryIds;
    const suppressedEntryIds = unique([...current, ...entryIds]).slice(-500);
    await this.db
      .insert(projectKnowledgeSettings)
      .values({ projectId, suppressedEntryIds })
      .onConflictDoUpdate({ target: projectKnowledgeSettings.projectId, set: { suppressedEntryIds, updatedAt: new Date() } });
  }

  /** Remembers the job of the latest scan. */
  async recordScan(projectId: string, jobId: string): Promise<void> {
    await this.db
      .insert(projectKnowledgeSettings)
      .values({ projectId, lastScanJobId: jobId, lastScanAt: new Date() })
      .onConflictDoUpdate({ target: projectKnowledgeSettings.projectId, set: { lastScanJobId: jobId, lastScanAt: new Date(), updatedAt: new Date() } });
  }

  /** Sharing settings of every project that has a base visible to others (for the pure rules; used by tests and tools). */
  async sharingOf(projectId: string): Promise<SharingSettings> {
    const settings = await this.settings(projectId);
    return { shareWith: settings.shareWith, shareProjectIds: settings.shareProjectIds };
  }

  // ------------------------------------------------------------------ Reading

  /**
   * SQL form of `isEntryVisible`: the entries a project's viewer sees. Needs the joins of `select`
   * (`knowledgeBases`, the owning `projects` row and its `projectKnowledgeSettings`).
   */
  visibleCondition(viewer: KnowledgeViewer): SQL {
    const shared = sql`(${knowledgeBases.scope} = 'project' AND ${projects.workspaceId} = ${viewer.workspaceId} AND ${knowledgeEntries.confidentiality} <> 'project_only' AND (coalesce(${projectKnowledgeSettings.shareWith}::text, 'none') = 'all' OR (coalesce(${projectKnowledgeSettings.shareWith}::text, 'none') = 'selected' AND ${viewer.projectId}::uuid = ANY(coalesce(${projectKnowledgeSettings.shareProjectIds}, '{}'::uuid[])))))`;
    const visible = sql`(
      (${knowledgeBases.scope} = 'project' AND ${knowledgeBases.projectId} = ${viewer.projectId})
      OR (${knowledgeBases.scope} = 'instance' AND ${knowledgeEntries.confidentiality} <> 'project_only')
      OR (${knowledgeBases.scope} = 'workspace' AND ${knowledgeBases.workspaceId} = ${viewer.workspaceId} AND ${knowledgeEntries.confidentiality} <> 'project_only')
      OR ${shared}
    )`;
    return viewer.agent ? sql`(${visible} AND ${knowledgeEntries.status} <> 'rejected')` : visible;
  }

  scopeCondition(viewer: KnowledgeViewer, scope: ListKnowledgeQuery["scope"]): SQL | undefined {
    switch (scope) {
      case "all":
        return undefined;
      case "own":
        return sql`(${knowledgeBases.scope} = 'project' AND ${knowledgeBases.projectId} = ${viewer.projectId})`;
      case "shared":
        return sql`(${knowledgeBases.scope} = 'project' AND ${knowledgeBases.projectId} <> ${viewer.projectId})`;
      case "workspace":
        return sql`${knowledgeBases.scope} = 'workspace'`;
      case "instance":
        return sql`${knowledgeBases.scope} = 'instance'`;
    }
  }

  /** The select with all joins the conditions need. */
  private selectRecords(query: string | undefined) {
    const tsQuery = query === undefined || query === "" ? undefined : sql`websearch_to_tsquery('simple', ${query})`;
    return this.db
      .select({
        entry: entryColumns,
        scope: knowledgeBases.scope,
        baseProjectId: knowledgeBases.projectId,
        baseWorkspaceId: knowledgeBases.workspaceId,
        ownerWorkspaceId: projects.workspaceId,
        sourceCount: sql<number>`(select count(*)::int from knowledge_sources s where s.entry_id = ${knowledgeEntries.id})`,
        rank: tsQuery === undefined ? sql<number | null>`null` : sql<number | null>`ts_rank(${knowledgeEntries.search}, ${tsQuery})`,
      })
      .from(knowledgeEntries)
      .innerJoin(knowledgeBases, eq(knowledgeBases.id, knowledgeEntries.baseId))
      .leftJoin(projects, eq(projects.id, knowledgeBases.projectId))
      .leftJoin(projectKnowledgeSettings, eq(projectKnowledgeSettings.projectId, knowledgeBases.projectId));
  }

  private searchCondition(query: string | undefined): SQL | undefined {
    if (query === undefined || query === "") {
      return undefined;
    }
    return or(sql`${knowledgeEntries.search} @@ websearch_to_tsquery('simple', ${query})`, sql`${knowledgeEntries.title} ILIKE ${likeContains(query)}`);
  }

  /** List and search over a condition (visibility or one base). */
  async listWhere(base: SQL | undefined, query: Pick<ListKnowledgeQuery, "q" | "kind" | "status" | "limit" | "offset" | "asOf">, extra: readonly (SQL | undefined)[] = []): Promise<KnowledgeListResponse> {
    if (query.asOf !== undefined) {
      return this.listAsOf(and(base, ...extra), query, asOfDate(query.asOf));
    }
    const embedding = query.q === undefined || query.q === "" ? undefined : await this.embeddings.queryEmbedding(query.q);
    if (embedding !== undefined) {
      return this.listHybrid(and(base, ...extra, query.kind === undefined ? undefined : eq(knowledgeEntries.kind, query.kind), query.status === undefined ? undefined : eq(knowledgeEntries.status, query.status)), { ...query, q: query.q ?? "" }, embedding);
    }
    const where = and(
      base,
      ...extra,
      query.kind === undefined ? undefined : eq(knowledgeEntries.kind, query.kind),
      query.status === undefined ? undefined : eq(knowledgeEntries.status, query.status),
      this.searchCondition(query.q),
    );
    const total = await this.db
      .select({ value: sql<number>`count(*)::int` })
      .from(knowledgeEntries)
      .innerJoin(knowledgeBases, eq(knowledgeBases.id, knowledgeEntries.baseId))
      .leftJoin(projects, eq(projects.id, knowledgeBases.projectId))
      .leftJoin(projectKnowledgeSettings, eq(projectKnowledgeSettings.projectId, knowledgeBases.projectId))
      .where(where);
    const searching = query.q !== undefined && query.q !== "";
    const rows = await this.selectRecords(query.q)
      .where(where)
      .orderBy(...(searching ? [desc(sql`ts_rank(${knowledgeEntries.search}, websearch_to_tsquery('simple', ${query.q ?? ""}))`)] : []), desc(knowledgeEntries.updatedAt), asc(knowledgeEntries.id))
      .limit(query.limit)
      .offset(query.offset);
    return {
      entries: rows.map((row) => toEntry(toRecord(row))),
      total: total[0]?.value ?? 0,
      limit: query.limit,
      offset: query.offset,
    };
  }

  /**
   * Full-text and vector hits, fused by reciprocal rank (`q` is set). `where` carries visibility and filters and applies
   * to both sides. `total` counts the fused hits (the vector side only takes the closest ones).
   */
  private async listHybrid(where: SQL | undefined, query: { readonly q: string; readonly limit: number; readonly offset: number }, embedding: QueryEmbedding): Promise<KnowledgeListResponse> {
    const fullText = await this.idsQuery()
      .where(and(where, this.searchCondition(query.q)))
      .orderBy(desc(sql`ts_rank(${knowledgeEntries.search}, websearch_to_tsquery('simple', ${query.q}))`), desc(knowledgeEntries.updatedAt), asc(knowledgeEntries.id))
      .limit(HYBRID_FULL_TEXT_MAX);
    const distance = sql`${knowledgeEmbeddings.embedding} <=> ${`[${embedding.vector.join(",")}]`}::vector`;
    const close = await this.idsQuery()
      .innerJoin(knowledgeEmbeddings, eq(knowledgeEmbeddings.entryId, knowledgeEntries.id))
      .where(and(where, eq(knowledgeEmbeddings.model, embedding.model), sql`${distance} < ${VECTOR_MAX_DISTANCE}`))
      .orderBy(distance, asc(knowledgeEntries.id))
      .limit(HYBRID_VECTOR_MAX);
    const fused = reciprocalRankFusion([fullText.map((row) => row.id), close.map((row) => row.id)]);
    const page = fused.slice(query.offset, query.offset + query.limit);
    const rows = page.length === 0 ? [] : await this.selectRecords(undefined).where(inArray(knowledgeEntries.id, page.map((item) => item.id)));
    const byId = new Map(rows.map((row) => [row.entry.id, row]));
    return {
      entries: page.flatMap((item) => {
        const row = byId.get(item.id);
        return row === undefined ? [] : [{ ...toEntry(toRecord(row)), rank: item.score }];
      }),
      total: fused.length,
      limit: query.limit,
      offset: query.offset,
    };
  }

  private idsQuery() {
    return this.db
      .select({ id: knowledgeEntries.id })
      .from(knowledgeEntries)
      .innerJoin(knowledgeBases, eq(knowledgeBases.id, knowledgeEntries.baseId))
      .leftJoin(projects, eq(projects.id, knowledgeBases.projectId))
      .leftJoin(projectKnowledgeSettings, eq(projectKnowledgeSettings.projectId, knowledgeBases.projectId))
      .$dynamic();
  }

  /**
   * Time travel: the entries matching `where` (today's visibility) that existed at `at`, as they were then. Newest first,
   * at most `AS_OF_MAX_ENTRIES`.
   */
  async recordsAsOf(where: SQL | undefined, at: Date): Promise<EntryRecord[]> {
    const rows = await this.selectRecords(undefined)
      .where(and(where, lte(knowledgeEntries.createdAt, at)))
      .orderBy(desc(knowledgeEntries.createdAt), asc(knowledgeEntries.id))
      .limit(AS_OF_MAX_ENTRIES);
    if (rows.length === 0) {
      return [];
    }
    const ids = rows.map((row) => row.entry.id);
    const steps = await this.db
      .select({ entryId: knowledgeHistory.entryId, at: knowledgeHistory.at, action: knowledgeHistory.action, note: knowledgeHistory.note, snapshot: knowledgeHistory.snapshot })
      .from(knowledgeHistory)
      .where(inArray(knowledgeHistory.entryId, ids))
      .orderBy(asc(knowledgeHistory.at), asc(knowledgeHistory.id));
    const history = new Map<string, typeof steps>();
    for (const step of steps) {
      const list = history.get(step.entryId) ?? [];
      list.push(step);
      history.set(step.entryId, list);
    }
    const counts = new Map(
      (
        await this.db
          .select({ entryId: knowledgeSources.entryId, count: sql<number>`count(*)::int` })
          .from(knowledgeSources)
          .where(and(inArray(knowledgeSources.entryId, ids), lte(knowledgeSources.createdAt, at)))
          .groupBy(knowledgeSources.entryId)
      ).map((row) => [row.entryId, row.count]),
    );
    return rows.flatMap((row) => {
      const record = toRecord(row);
      const entry = entryAsOf(record.entry, history.get(record.entry.id) ?? [], at);
      return entry === undefined ? [] : [{ ...record, entry, sourceCount: counts.get(entry.id) ?? 0, rank: null }];
    });
  }

  private async listAsOf(where: SQL | undefined, query: Pick<ListKnowledgeQuery, "q" | "kind" | "status" | "limit" | "offset">, at: Date): Promise<KnowledgeListResponse> {
    const records = (await this.recordsAsOf(where, at))
      .filter((record) => (query.kind === undefined || record.entry.kind === query.kind) && (query.status === undefined || record.entry.status === query.status) && (query.q === undefined || matchesText(record.entry, query.q)))
      .sort((a, b) => b.entry.updatedAt.getTime() - a.entry.updatedAt.getTime() || a.entry.id.localeCompare(b.entry.id));
    return { entries: records.slice(query.offset, query.offset + query.limit).map(toEntry), total: records.length, limit: query.limit, offset: query.offset };
  }

  /** List and search for a project: the knowledge it sees, optionally narrowed by scope. */
  async list(viewer: KnowledgeViewer, query: ListKnowledgeQuery): Promise<KnowledgeListResponse> {
    return this.listWhere(this.visibleCondition(viewer), query, [this.scopeCondition(viewer, query.scope)]);
  }

  /** List of one base (workspace or instance endpoints); `scope` of the query is ignored. */
  async listBase(baseId: string, query: ListKnowledgeQuery): Promise<KnowledgeListResponse> {
    return this.listWhere(eq(knowledgeEntries.baseId, baseId), query);
  }

  /** One entry as a record if it satisfies the condition. */
  async recordWhere(entryId: string, visible: SQL | undefined): Promise<EntryRecord | undefined> {
    const [row] = await this.selectRecords(undefined)
      .where(and(eq(knowledgeEntries.id, entryId), visible))
      .limit(1);
    return row === undefined ? undefined : toRecord(row);
  }

  /** Entry with sources, relations (both directions) and history; 404 if the viewer does not see it. */
  async detailVisible(viewer: KnowledgeViewer, entryId: string, asOf?: string): Promise<KnowledgeEntryDetail> {
    return this.detailWhere(entryId, this.visibleCondition(viewer), viewer, asOf);
  }

  async detailInBase(baseId: string, entryId: string, asOf?: string): Promise<KnowledgeEntryDetail> {
    return this.detailWhere(entryId, eq(knowledgeEntries.baseId, baseId), undefined, asOf);
  }

  private async detailWhere(entryId: string, visible: SQL, viewer: KnowledgeViewer | undefined, asOf: string | undefined): Promise<KnowledgeEntryDetail> {
    const at = asOf === undefined ? undefined : asOfDate(asOf);
    const record = at === undefined ? await this.recordWhere(entryId, visible) : (await this.recordsAsOf(and(visible, eq(knowledgeEntries.id, entryId)), at))[0];
    if (record === undefined) {
      throw new NotFoundException("Knowledge entry not found.");
    }
    return this.detailOf(record, viewer, at);
  }

  /** The list view of a record. */
  entryOf(record: EntryRecord): KnowledgeEntry {
    return toEntry(record);
  }

  /** Entry detail; relations to entries the viewer does not see are left out (without a viewer: all). */
  async detailOf(record: EntryRecord, viewer: KnowledgeViewer | undefined, at?: Date): Promise<KnowledgeEntryDetail> {
    const id = record.entry.id;
    const sources = await this.db
      .select()
      .from(knowledgeSources)
      .where(and(eq(knowledgeSources.entryId, id), at === undefined ? undefined : lte(knowledgeSources.createdAt, at)))
      .orderBy(asc(knowledgeSources.createdAt), asc(knowledgeSources.id));
    const history = await this.db
      .select()
      .from(knowledgeHistory)
      .where(and(eq(knowledgeHistory.entryId, id), at === undefined ? undefined : lte(knowledgeHistory.at, at)))
      .orderBy(asc(knowledgeHistory.at), asc(knowledgeHistory.id));
    const [edgesOut, edgesIn] = await Promise.all([this.edgeEnds(id, "out", viewer, at), this.edgeEnds(id, "in", viewer, at)]);
    return {
      ...toEntry(record),
      sources: sources.map(toSource),
      edgesOut,
      edgesIn,
      history: history.map((row) => ({
        id: row.id,
        at: toIso(row.at),
        actor: { kind: row.actorKind, userId: row.actorUserId, jobId: row.actorJobId, name: row.actorName },
        action: row.action,
        note: row.note,
        snapshot: row.snapshot,
      })),
    };
  }

  /** The entries at the other end of the edges of an entry. */
  async edgeEnds(entryId: string, direction: "out" | "in", viewer: KnowledgeViewer | undefined, at?: Date): Promise<KnowledgeEdgeEnd[]> {
    const own = direction === "out" ? knowledgeEdges.fromId : knowledgeEdges.toId;
    const other = direction === "out" ? knowledgeEdges.toId : knowledgeEdges.fromId;
    const rows = await this.db
      .select({
        edgeId: knowledgeEdges.id,
        kind: knowledgeEdges.kind,
        entryId: knowledgeEntries.id,
        title: knowledgeEntries.title,
        entryKind: knowledgeEntries.kind,
        entryStatus: knowledgeEntries.status,
      })
      .from(knowledgeEdges)
      .innerJoin(knowledgeEntries, eq(knowledgeEntries.id, other))
      .innerJoin(knowledgeBases, eq(knowledgeBases.id, knowledgeEntries.baseId))
      .leftJoin(projects, eq(projects.id, knowledgeBases.projectId))
      .leftJoin(projectKnowledgeSettings, eq(projectKnowledgeSettings.projectId, knowledgeBases.projectId))
      .where(and(eq(own, entryId), viewer === undefined ? undefined : this.visibleCondition(viewer), at === undefined ? undefined : lte(knowledgeEdges.createdAt, at)))
      .orderBy(asc(knowledgeEdges.createdAt), asc(knowledgeEdges.id));
    if (at === undefined || rows.length === 0) {
      return rows;
    }
    // The other ends as they were then; those that did not exist yet drop out.
    const past = new Map((await this.recordsAsOf(inArray(knowledgeEntries.id, rows.map((row) => row.entryId)), at)).map((record) => [record.entry.id, record.entry]));
    return rows.flatMap((row) => {
      const entry = past.get(row.entryId);
      return entry === undefined ? [] : [{ ...row, title: entry.title, entryKind: entry.kind, entryStatus: entry.status }];
    });
  }

  /** Number of proposed entries in the project's own base. */
  async reviewCount(projectId: string): Promise<number> {
    const [row] = await this.db
      .select({ value: sql<number>`count(*)::int` })
      .from(knowledgeEntries)
      .innerJoin(knowledgeBases, eq(knowledgeBases.id, knowledgeEntries.baseId))
      .where(and(eq(knowledgeBases.projectId, projectId), eq(knowledgeEntries.status, "proposed")));
    return row?.value ?? 0;
  }

  /** Proposed entries per project of the workspace, for projects that count reviews as "waits on you". */
  async reviewActivity(workspaceId: string): Promise<KnowledgeReviewActivity[]> {
    const rows = await this.db
      .select({ projectId: projects.id, count: sql<number>`count(*)::int` })
      .from(knowledgeEntries)
      .innerJoin(knowledgeBases, eq(knowledgeBases.id, knowledgeEntries.baseId))
      .innerJoin(projects, eq(projects.id, knowledgeBases.projectId))
      .leftJoin(projectKnowledgeSettings, eq(projectKnowledgeSettings.projectId, projects.id))
      .where(and(eq(projects.workspaceId, workspaceId), eq(knowledgeEntries.status, "proposed"), isNull(projects.archivedAt), sql`coalesce(${projectKnowledgeSettings.reviewCountsAsWaiting}, true)`))
      .groupBy(projects.id);
    return rows.filter((row) => row.count > 0);
  }

  /**
   * The briefing for a job: proactivity and the approved, currently valid rules the project sees, chosen by the job's
   * instruction (`rankBriefingRules`); `undefined` if proactivity is `off`.
   */
  async briefing(workspaceId: string, projectId: string, instruction: string): Promise<KnowledgeBriefing | undefined> {
    const settings = await this.settings(projectId);
    if (settings.proactivity === "off") {
      return undefined;
    }
    const viewer = this.viewerOf(workspaceId, projectId, true);
    const rows = await this.selectRecords(undefined)
      .where(
        and(
          this.visibleCondition(viewer),
          eq(knowledgeEntries.status, "approved"),
          eq(knowledgeEntries.kind, "rule"),
          VALID_NOW,
        ),
      )
      .orderBy(desc(knowledgeEntries.updatedAt), asc(knowledgeEntries.id))
      .limit(BRIEFING_CANDIDATES_MAX);
    const candidates = rows.map((row) => {
      const entry = toEntry(toRecord(row));
      return { id: entry.id, title: entry.title, body: entry.body, tags: entry.tags, global: entry.scope === "instance", confirmedAt: entry.updatedAt };
    });
    return {
      proactivity: settings.proactivity,
      rules: rankBriefingRules(instruction, candidates, KNOWLEDGE_BRIEFING_RULES_MAX).map((entry) => ({ id: entry.id, title: entry.title.slice(0, 200), body: entry.body.length > 600 ? `${entry.body.slice(0, 599)}…` : entry.body })),
    };
  }

  // ------------------------------------------------------------------ Writing

  /**
   * Creates an entry with sources and history in the transaction. Secrets in title, body and excerpts are replaced by
   * `[redacted]`; the history note says which kinds were found. Returns the ID and what was redacted.
   */
  async insertEntry(tx: Transaction, baseId: string, actor: KnowledgeActing, input: NewKnowledgeEntry, note?: string): Promise<{ id: string; redacted: string[] }> {
    const title = redactSecrets(input.title);
    const body = redactSecrets(input.body);
    const found = new Set<string>([...title.found, ...body.found]);
    const sources = (input.sources ?? []).map((source) => {
      const excerpt = source.excerpt === undefined || source.excerpt === null ? null : redactSecrets(source.excerpt);
      for (const kind of excerpt?.found ?? []) {
        found.add(kind);
      }
      return { kind: source.kind, ref: source.ref, url: source.url ?? null, excerpt: excerpt?.text ?? null };
    });
    const who = actorColumns(actor);
    const [row] = await tx
      .insert(knowledgeEntries)
      .values({
        baseId,
        kind: input.kind,
        status: input.status,
        title: title.text.slice(0, 200),
        body: body.text,
        tags: unique(input.tags ?? []),
        confidence: input.confidence ?? null,
        confidentiality: input.confidentiality ?? "normal",
        validFrom: input.validFrom === undefined || input.validFrom === null ? null : new Date(input.validFrom),
        validUntil: input.validUntil === undefined || input.validUntil === null ? null : new Date(input.validUntil),
        createdByKind: who.kind,
        createdByUserId: who.userId,
        createdByJobId: who.jobId,
        createdByName: who.name,
      })
      .returning({ id: knowledgeEntries.id });
    if (row === undefined) {
      throw new Error("Knowledge entry not created.");
    }
    if (sources.length > 0) {
      await tx.insert(knowledgeSources).values(sources.map((source) => ({ ...source, entryId: row.id })));
    }
    for (const relation of input.relations ?? []) {
      if (relation.toId !== row.id) {
        await tx.insert(knowledgeEdges).values({ fromId: row.id, toId: relation.toId, kind: relation.kind }).onConflictDoNothing();
      }
    }
    const redacted = [...found];
    const notes = [note, redacted.length === 0 ? undefined : `Secrets redacted: ${redacted.join(", ")}.`].filter((part): part is string => part !== undefined);
    await this.addHistory(tx, row.id, actor, "created", notes.length === 0 ? null : notes.join(" "), { status: input.status, kind: input.kind });
    return { id: row.id, redacted };
  }

  /** Adds a source to an entry (redacting secrets in the excerpt) and notes it in the history; does not touch `updatedAt`. */
  async addSource(tx: Transaction, entryId: string, source: { kind: KnowledgeSourceInput["kind"]; ref: string; url: string | null; excerpt: string | null }, actor: KnowledgeActing): Promise<void> {
    const excerpt = source.excerpt === null ? null : redactSecrets(source.excerpt).text;
    await tx.insert(knowledgeSources).values({ entryId, kind: source.kind, ref: source.ref.slice(0, 500), url: source.url, excerpt });
    await this.addHistory(tx, entryId, actor, "edited", `Source added: ${source.kind} ${source.ref}.`, { source: { kind: source.kind, ref: source.ref } });
  }

  async addHistory(tx: Transaction, entryId: string, actor: KnowledgeActing, action: KnowledgeAction, note: string | null, snapshot: Record<string, unknown> | null): Promise<void> {
    const who = actorColumns(actor);
    // clock_timestamp(): several steps of one transaction keep their order (now() is the same for all of them).
    await tx.insert(knowledgeHistory).values({ entryId, at: sql`clock_timestamp()`, actorKind: who.kind, actorUserId: who.userId, actorJobId: who.jobId, actorName: who.name, action, note, snapshot });
  }

  /** Manual entry: approved directly if the creator may review, otherwise proposed. */
  async create(ctx: ManageContext, request: CreateKnowledgeEntryRequest): Promise<KnowledgeEntryDetail> {
    const sources = request.sources.length === 0 ? [{ kind: "manual" as const, ref: ctx.actor.kind === "user" ? ctx.actor.userId : "manual" }] : request.sources;
    const created = await this.db.transaction((tx) =>
      this.insertEntry(tx, ctx.baseId, ctx.actor, {
        ...request,
        status: ctx.mayReview ? "approved" : "proposed",
        sources,
      }),
    );
    await this.changedFor(ctx);
    return this.detailForContext(ctx, created.id);
  }

  async detailForContext(ctx: ManageContext, entryId: string): Promise<KnowledgeEntryDetail> {
    return ctx.viewer === undefined ? this.detailInBase(ctx.baseId, entryId) : this.detailVisible(ctx.viewer, entryId);
  }

  /** The entry of the context's base (404 otherwise). */
  private async ownEntry(ctx: ManageContext, entryId: string, executor: Database | Transaction = this.db): Promise<KnowledgeEntryRow> {
    const [row] = await executor.select().from(knowledgeEntries).where(and(eq(knowledgeEntries.id, entryId), eq(knowledgeEntries.baseId, ctx.baseId))).limit(1);
    if (row === undefined) {
      throw new NotFoundException("Knowledge entry not found.");
    }
    return row;
  }

  private requireReview(ctx: ManageContext): void {
    if (!ctx.mayReview) {
      throw new ForbiddenException("You may not review knowledge in this project.");
    }
  }

  /** Edit: reviewers change anything; others only their own proposed entries (which stay proposed). */
  async update(ctx: ManageContext, entryId: string, request: UpdateKnowledgeEntryRequest, action: KnowledgeAction = "edited"): Promise<KnowledgeEntryDetail> {
    await this.db.transaction(async (tx) => {
      const row = await this.ownEntry(ctx, entryId, tx);
      const own = ctx.actor.kind === "user" && row.createdByUserId === ctx.actor.userId && row.status === "proposed";
      if (!ctx.mayReview && !own) {
        throw new ForbiddenException("You may not edit this entry.");
      }
      if (!ctx.mayReview && request.status !== undefined) {
        throw new ForbiddenException("Only reviewers may change the status.");
      }
      await this.applyUpdate(tx, ctx.actor, row, request, action);
    });
    await this.changedFor(ctx);
    return this.detailForContext(ctx, entryId);
  }

  private async applyUpdate(tx: Transaction, actor: KnowledgeActing, row: KnowledgeEntryRow, request: UpdateKnowledgeEntryRequest, action: KnowledgeAction, ignoreStatus = false): Promise<void> {
    const found = new Set<string>();
    const changes: Partial<typeof knowledgeEntries.$inferInsert> = {};
    const before: Record<string, unknown> = {};
    if (request.kind !== undefined && request.kind !== row.kind) {
      changes.kind = request.kind;
      before["kind"] = row.kind;
    }
    if (request.title !== undefined) {
      const redacted = redactSecrets(request.title);
      redacted.found.forEach((kind) => found.add(kind));
      if (redacted.text !== row.title) {
        changes.title = redacted.text.slice(0, 200);
        before["title"] = row.title;
      }
    }
    if (request.body !== undefined) {
      const redacted = redactSecrets(request.body);
      redacted.found.forEach((kind) => found.add(kind));
      if (redacted.text !== row.body) {
        changes.body = redacted.text;
        before["body"] = row.body;
      }
    }
    if (request.tags !== undefined && JSON.stringify(unique(request.tags)) !== JSON.stringify(row.tags)) {
      changes.tags = unique(request.tags);
      before["tags"] = row.tags;
    }
    if (request.confidence !== undefined && request.confidence !== row.confidence) {
      changes.confidence = request.confidence;
      before["confidence"] = row.confidence;
    }
    if (request.confidentiality !== undefined && request.confidentiality !== row.confidentiality) {
      changes.confidentiality = request.confidentiality;
      before["confidentiality"] = row.confidentiality;
    }
    if (request.validFrom !== undefined) {
      changes.validFrom = request.validFrom === null ? null : new Date(request.validFrom);
      before["validFrom"] = row.validFrom === null ? null : toIso(row.validFrom);
    }
    if (request.validUntil !== undefined) {
      changes.validUntil = request.validUntil === null ? null : new Date(request.validUntil);
      before["validUntil"] = row.validUntil === null ? null : toIso(row.validUntil);
    }
    const redactedNote = found.size === 0 ? undefined : `Secrets redacted: ${[...found].join(", ")}.`;
    if (Object.keys(changes).length > 0) {
      await tx.update(knowledgeEntries).set({ ...changes, flaggedReason: null, flaggedAt: null, updatedAt: new Date() }).where(eq(knowledgeEntries.id, row.id));
      await this.addHistory(tx, row.id, actor, action, redactedNote ?? null, { changed: Object.keys(before), before });
    }
    if (!ignoreStatus && request.status !== undefined && request.status !== row.status) {
      await tx.update(knowledgeEntries).set({ status: request.status, flaggedReason: null, flaggedAt: null, updatedAt: new Date() }).where(eq(knowledgeEntries.id, row.id));
      await this.addHistory(tx, row.id, actor, request.status === "approved" ? "approved" : "status_changed", null, { from: row.status, to: request.status });
    }
  }

  async approve(ctx: ManageContext, entryId: string, edit?: UpdateKnowledgeEntryRequest): Promise<KnowledgeEntryDetail> {
    this.requireReview(ctx);
    await this.db.transaction(async (tx) => {
      const row = await this.ownEntry(ctx, entryId, tx);
      if (row.status === "approved") {
        return;
      }
      if (row.status === "superseded") {
        throw new ConflictException("A superseded entry cannot be approved.");
      }
      if (edit !== undefined) {
        await this.applyUpdate(tx, ctx.actor, row, edit, "edited", true);
      }
      await tx.update(knowledgeEntries).set({ status: "approved", flaggedReason: null, flaggedAt: null, updatedAt: new Date() }).where(eq(knowledgeEntries.id, row.id));
      await this.addHistory(tx, row.id, ctx.actor, "approved", edit === undefined ? null : "Approved with edits.", { from: row.status });
    });
    await this.changedFor(ctx);
    return this.detailForContext(ctx, entryId);
  }

  async reject(ctx: ManageContext, entryId: string, reason: string): Promise<KnowledgeEntryDetail> {
    this.requireReview(ctx);
    await this.db.transaction(async (tx) => {
      const row = await this.ownEntry(ctx, entryId, tx);
      if (row.status === "superseded") {
        throw new ConflictException("A superseded entry cannot be rejected.");
      }
      if (row.status !== "rejected") {
        await tx.update(knowledgeEntries).set({ status: "rejected", updatedAt: new Date() }).where(eq(knowledgeEntries.id, row.id));
        await this.addHistory(tx, row.id, ctx.actor, "rejected", reason, { from: row.status });
      }
    });
    await this.changedFor(ctx);
    return this.detailForContext(ctx, entryId);
  }

  /** Approves proposed entries of the base; others (missing, not proposed) are skipped. */
  async bulkApprove(ctx: ManageContext, ids: readonly string[]): Promise<BulkApproveKnowledgeResponse> {
    this.requireReview(ctx);
    const approved = await this.db.transaction(async (tx) => {
      const rows = await tx
        .select()
        .from(knowledgeEntries)
        .where(and(inArray(knowledgeEntries.id, [...new Set(ids)]), eq(knowledgeEntries.baseId, ctx.baseId), eq(knowledgeEntries.status, "proposed")));
      for (const row of rows) {
        await tx.update(knowledgeEntries).set({ status: "approved", updatedAt: new Date() }).where(eq(knowledgeEntries.id, row.id));
        await this.addHistory(tx, row.id, ctx.actor, "approved", "Bulk approval.", { from: "proposed" });
      }
      return rows.length;
    });
    if (approved > 0) {
      await this.changedFor(ctx);
    }
    return { approved, skipped: new Set(ids).size - approved };
  }

  /**
   * Merges an entry into another one of the same base: sources and relations move to the target, the merged entry
   * becomes `superseded` (and the target `supersedes` it).
   */
  async merge(ctx: ManageContext, entryId: string, intoEntryId: string): Promise<KnowledgeEntryDetail> {
    this.requireReview(ctx);
    if (entryId === intoEntryId) {
      throw new BadRequestException("An entry cannot be merged into itself.");
    }
    await this.db.transaction(async (tx) => {
      const source = await this.ownEntry(ctx, entryId, tx);
      const target = await this.ownEntry(ctx, intoEntryId, tx);
      if (source.status === "superseded" || target.status === "superseded" || target.status === "rejected") {
        throw new ConflictException("These entries cannot be merged in their current state.");
      }
      // Sources: those the target already has are dropped, the rest moves.
      await tx.execute(sql`delete from knowledge_sources s where s.entry_id = ${source.id} and exists (select 1 from knowledge_sources t where t.entry_id = ${target.id} and t.kind = s.kind and t.ref = s.ref)`);
      await tx.update(knowledgeSources).set({ entryId: target.id }).where(eq(knowledgeSources.entryId, source.id));
      // Relations: move to the target unless they would loop or already exist.
      const edges = await tx.select().from(knowledgeEdges).where(or(eq(knowledgeEdges.fromId, source.id), eq(knowledgeEdges.toId, source.id)));
      for (const edge of edges) {
        const fromId = edge.fromId === source.id ? target.id : edge.fromId;
        const toId = edge.toId === source.id ? target.id : edge.toId;
        if (fromId !== toId) {
          await tx.insert(knowledgeEdges).values({ fromId, toId, kind: edge.kind }).onConflictDoNothing();
        }
      }
      await tx.delete(knowledgeEdges).where(or(eq(knowledgeEdges.fromId, source.id), eq(knowledgeEdges.toId, source.id)));
      await tx.insert(knowledgeEdges).values({ fromId: target.id, toId: source.id, kind: "supersedes" }).onConflictDoNothing();
      await tx.update(knowledgeEntries).set({ status: "superseded", supersededBy: target.id, updatedAt: new Date() }).where(eq(knowledgeEntries.id, source.id));
      await tx.update(knowledgeEntries).set({ updatedAt: new Date() }).where(eq(knowledgeEntries.id, target.id));
      await this.addHistory(tx, source.id, ctx.actor, "merged", `Merged into "${target.title}".`, { into: target.id, from: source.status });
      await this.addHistory(tx, target.id, ctx.actor, "merged", `Merged "${source.title}" into this entry.`, { merged: source.id });
    });
    await this.changedFor(ctx);
    return this.detailForContext(ctx, intoEntryId);
  }

  /** Moves an entry from the project's base into the workspace's or the instance base. */
  async promote(ctx: ManageContext, entryId: string, to: "workspace" | "instance"): Promise<KnowledgeEntryDetail> {
    if (!ctx.promoteTo.includes(to)) {
      throw new ForbiddenException(to === "instance" ? "Only instance admins may promote knowledge to the instance." : "Only owners and admins may promote knowledge.");
    }
    if (ctx.workspaceId === null) {
      throw new BadRequestException("Only entries of a project can be promoted.");
    }
    const target = to === "workspace" ? await this.baseFor("workspace", ctx.workspaceId) : await this.baseFor("instance");
    await this.db.transaction(async (tx) => {
      const row = await this.ownEntry(ctx, entryId, tx);
      if (row.confidentiality === "project_only") {
        throw new ConflictException("An entry that is only for this project cannot be promoted. Change its confidentiality first.");
      }
      if (row.status !== "approved") {
        throw new ConflictException("Only approved entries can be promoted.");
      }
      await tx.update(knowledgeEntries).set({ baseId: target.id, updatedAt: new Date() }).where(eq(knowledgeEntries.id, row.id));
      await this.addHistory(tx, row.id, ctx.actor, "promoted", `Promoted to the ${to}.`, { to });
    });
    await this.changedFor(ctx);
    if (to === "workspace") {
      await this.workspaceChanged(ctx.workspaceId);
    } else {
      await this.allChanged();
    }
    const record = await this.recordWhere(entryId, undefined);
    if (record === undefined) {
      throw new NotFoundException("Knowledge entry not found.");
    }
    return this.detailOf(record, ctx.viewer);
  }

  async addEdge(ctx: ManageContext, entryId: string, request: AddKnowledgeEdgeRequest): Promise<KnowledgeEntryDetail> {
    if (!ctx.mayReview) {
      await this.assertOwnProposal(ctx, entryId);
    }
    if (request.toId === entryId) {
      throw new BadRequestException("An entry cannot relate to itself.");
    }
    await this.ownEntry(ctx, entryId);
    const target = await this.recordWhere(request.toId, ctx.viewer === undefined ? eq(knowledgeEntries.baseId, ctx.baseId) : this.visibleCondition(ctx.viewer));
    if (target === undefined) {
      throw new NotFoundException("The related entry was not found.");
    }
    await this.db.transaction(async (tx) => {
      const inserted = await tx.insert(knowledgeEdges).values({ fromId: entryId, toId: request.toId, kind: request.kind }).onConflictDoNothing().returning({ id: knowledgeEdges.id });
      if (inserted.length > 0) {
        await this.addHistory(tx, entryId, ctx.actor, "edited", `Relation added: ${request.kind} "${target.entry.title}".`, { edge: { kind: request.kind, toId: request.toId } });
      }
    });
    await this.changedFor(ctx);
    return this.detailForContext(ctx, entryId);
  }

  async removeEdge(ctx: ManageContext, entryId: string, edgeId: string): Promise<KnowledgeEntryDetail> {
    if (!ctx.mayReview) {
      await this.assertOwnProposal(ctx, entryId);
    }
    await this.ownEntry(ctx, entryId);
    await this.db.transaction(async (tx) => {
      const [edge] = await tx
        .select()
        .from(knowledgeEdges)
        .where(and(eq(knowledgeEdges.id, edgeId), or(eq(knowledgeEdges.fromId, entryId), eq(knowledgeEdges.toId, entryId))))
        .limit(1);
      if (edge === undefined) {
        throw new NotFoundException("Relation not found.");
      }
      await tx.delete(knowledgeEdges).where(eq(knowledgeEdges.id, edge.id));
      await this.addHistory(tx, entryId, ctx.actor, "edited", `Relation removed: ${edge.kind}.`, { edge: { kind: edge.kind, fromId: edge.fromId, toId: edge.toId } });
    });
    await this.changedFor(ctx);
    return this.detailForContext(ctx, entryId);
  }

  private async assertOwnProposal(ctx: ManageContext, entryId: string): Promise<void> {
    const row = await this.ownEntry(ctx, entryId);
    if (!(ctx.actor.kind === "user" && row.createdByUserId === ctx.actor.userId && row.status === "proposed")) {
      throw new ForbiddenException("You may not change this entry.");
    }
  }

  // ------------------------------------------------------------------ Notifications

  /** Tells the clients of a project to reload its knowledge views. */
  async changed(projectId: string): Promise<void> {
    await this.pubsub.publish({ type: "knowledgeChanged", projectId });
  }

  private async changedFor(ctx: ManageContext): Promise<void> {
    if (ctx.projectId !== null) {
      await this.changed(ctx.projectId);
    } else if (ctx.workspaceId !== null) {
      await this.workspaceChanged(ctx.workspaceId);
    } else {
      await this.allChanged();
    }
  }

  async workspaceChanged(workspaceId: string): Promise<void> {
    const rows = await this.db.select({ id: projects.id }).from(projects).where(and(eq(projects.workspaceId, workspaceId), isNull(projects.archivedAt)));
    for (const row of rows) {
      await this.changed(row.id);
    }
  }

  async allChanged(): Promise<void> {
    const rows = await this.db.select({ id: projects.id }).from(projects).where(isNull(projects.archivedAt));
    for (const row of rows) {
      await this.changed(row.id);
    }
  }

  // ------------------------------------------------------------------ Helpers

  /** Proposed entry from feedback or an agent in the project base without a context (system level). */
  async findBySource(baseId: string, kind: KnowledgeSource["kind"], ref: string): Promise<{ id: string; status: KnowledgeStatus } | undefined> {
    const [row] = await this.db
      .select({ id: knowledgeEntries.id, status: knowledgeEntries.status })
      .from(knowledgeEntries)
      .innerJoin(knowledgeSources, eq(knowledgeSources.entryId, knowledgeEntries.id))
      .where(and(eq(knowledgeEntries.baseId, baseId), eq(knowledgeSources.kind, kind), eq(knowledgeSources.ref, ref), ne(knowledgeEntries.status, "superseded")))
      .limit(1);
    return row;
  }
}

function actorColumns(actor: KnowledgeActing): { kind: "user" | "agent" | "system"; userId: string | null; jobId: string | null; name: string } {
  switch (actor.kind) {
    case "user":
      return { kind: "user", userId: actor.userId, jobId: null, name: actor.name };
    case "agent":
      return { kind: "agent", userId: null, jobId: actor.jobId, name: `Agent (job #${String(actor.jobNumber)})` };
    case "system":
      return { kind: "system", userId: null, jobId: null, name: "hello-orca" };
  }
}

function toRecord(row: {
  entry: Omit<KnowledgeEntryRow, "search">;
  scope: KnowledgeScope;
  baseProjectId: string | null;
  baseWorkspaceId: string | null;
  ownerWorkspaceId: string | null;
  sourceCount: number;
  rank: number | null;
}): EntryRecord {
  return {
    entry: row.entry,
    scope: row.scope,
    baseProjectId: row.baseProjectId,
    workspaceId: row.baseWorkspaceId ?? row.ownerWorkspaceId,
    sourceCount: row.sourceCount,
    rank: row.rank,
  };
}

function toEntry(record: EntryRecord): KnowledgeEntry {
  const row = record.entry;
  return {
    id: row.id,
    baseId: row.baseId,
    scope: record.scope,
    projectId: record.baseProjectId,
    workspaceId: record.workspaceId,
    kind: row.kind,
    status: row.status,
    title: row.title,
    body: row.body,
    tags: row.tags,
    confidence: row.confidence,
    confidentiality: row.confidentiality,
    validFrom: row.validFrom === null ? null : toIso(row.validFrom),
    validUntil: row.validUntil === null ? null : toIso(row.validUntil),
    supersededBy: row.supersededBy,
    createdBy: { kind: row.createdByKind, userId: row.createdByUserId, jobId: row.createdByJobId, name: row.createdByName },
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
    sourceCount: record.sourceCount,
    flaggedReason: row.flaggedReason,
    flaggedAt: row.flaggedAt === null ? null : toIso(row.flaggedAt),
    rank: record.rank,
  };
}

function toSource(row: { id: string; kind: KnowledgeSource["kind"]; ref: string; url: string | null; excerpt: string | null }): KnowledgeSource {
  return { id: row.id, kind: row.kind, ref: row.ref, url: row.url, excerpt: row.excerpt };
}

export type { EntryRecord };
