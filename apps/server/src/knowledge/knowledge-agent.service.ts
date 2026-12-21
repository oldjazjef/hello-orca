import { Inject, Injectable } from "@nestjs/common";
import {
  type AgentToolResult,
  type KnowledgeBrief,
  type KnowledgeEntry,
  type KnowledgeGetInput,
  type KnowledgeInsightsInput,
  type KnowledgeLinkInput,
  type KnowledgeProposeInput,
  type KnowledgeRelatedInput,
  type KnowledgeRelatedItem,
  type KnowledgeRulesInput,
  type KnowledgeSearchInput,
  type KnowledgeStatus,
} from "@orca/protocol";
import { and, asc, eq, inArray, isNotNull, type SQL, sql } from "drizzle-orm";
import { DATABASE, type Database, type Transaction } from "../db/database.module.js";
import { agentQuestions, jobs, knowledgeBases, knowledgeEdges, knowledgeEntries, knowledgeSources, planTasks, plans, projectKnowledgeSettings, projects } from "../db/schema.js";
import { KnowledgeDocumentsService } from "./knowledge-documents.service.js";
import { KnowledgeInsightService } from "./knowledge-insight.service.js";
import { KnowledgeReferencesService } from "./knowledge-references.service.js";
import { type TraversalEdge, traverseKnowledge } from "./knowledge-traverse.js";
import { isTrustedSource } from "./knowledge-visibility.js";
import { KnowledgeService, VALID_NOW } from "./knowledge.service.js";

/** From this distance on, `knowledge_related` shortens the body. */
const RELATED_FAR_BODY_MAX = 300;

/** The job a knowledge tool call comes from. */
export interface KnowledgeToolJob {
  readonly id: string;
  readonly number: number;
  readonly projectId: string;
  readonly workspaceId: string;
}

/** Outcome of a tool: a result for the agent or an error text. */
export type KnowledgeToolOutcome = { readonly ok: true; readonly result: AgentToolResult } | { readonly ok: false; readonly error: string };

/** Statuses `knowledge_search` covers when the agent names none. */
const DEFAULT_STATUSES: readonly KnowledgeStatus[] = ["approved", "proposed"];

/**
 * The knowledge tools of the runner MCP (`knowledge_search`, `knowledge_get`, `knowledge_related`, `knowledge_rules`,
 * `knowledge_propose`, `knowledge_insights`). Agents see what their project sees, never rejected entries; their proposals are approved at
 * once only if the source kind is trusted in the project's settings.
 */
@Injectable()
export class KnowledgeAgentService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly knowledge: KnowledgeService,
    private readonly references: KnowledgeReferencesService,
    private readonly documents: KnowledgeDocumentsService,
    private readonly insight: KnowledgeInsightService,
  ) {}

  async search(job: KnowledgeToolJob, input: KnowledgeSearchInput): Promise<KnowledgeToolOutcome> {
    await this.references.ensure(job.projectId);
    const viewer = this.knowledge.viewerOf(job.workspaceId, job.projectId, true);
    const list = await this.knowledge.listWhere(
      this.knowledge.visibleCondition(viewer),
      { q: input.query, kind: input.kind, status: input.status, limit: input.limit, offset: 0 },
      [input.status === undefined ? inArray(knowledgeEntries.status, [...DEFAULT_STATUSES]) : undefined],
    );
    return { ok: true, result: { tool: "knowledge_search", entries: await this.briefs(list.entries), total: list.total } };
  }

  async get(job: KnowledgeToolJob, input: KnowledgeGetInput): Promise<KnowledgeToolOutcome> {
    const viewer = this.knowledge.viewerOf(job.workspaceId, job.projectId, true);
    const record = await this.knowledge.recordWhere(input.id, this.knowledge.visibleCondition(viewer));
    if (record === undefined) {
      return { ok: false, error: "There is no knowledge entry with this ID that this project may see." };
    }
    const detail = await this.knowledge.detailOf(record, viewer);
    const [brief] = await this.briefs([detail]);
    if (brief === undefined) {
      return { ok: false, error: "There is no knowledge entry with this ID that this project may see." };
    }
    return { ok: true, result: { tool: "knowledge_get", entry: { ...brief, body: detail.body, validFrom: detail.validFrom, validUntil: detail.validUntil, supersededBy: detail.supersededBy } } };
  }

  async related(job: KnowledgeToolJob, input: KnowledgeRelatedInput): Promise<KnowledgeToolOutcome> {
    const viewer = this.knowledge.viewerOf(job.workspaceId, job.projectId, true);
    const visible = this.knowledge.visibleCondition(viewer);
    if ((await this.knowledge.recordWhere(input.id, visible)) === undefined) {
      return { ok: false, error: "There is no knowledge entry with this ID that this project may see." };
    }
    return { ok: true, result: { tool: "knowledge_related", ...(await this.relatedTo(input, visible)) } };
  }

  /** The entries around an entry that the caller checked, going only over entries that satisfy `visible`. */
  async relatedTo(input: KnowledgeRelatedInput, visible: SQL): Promise<{ related: KnowledgeRelatedItem[]; truncated: boolean }> {
    const { items, truncated } = await traverseKnowledge(input.id, input, (ids) => this.edgesOf(ids, input, visible));
    const ids = [...new Set(items.map((item) => item.entryId))];
    const list = ids.length === 0 ? undefined : await this.knowledge.listWhere(and(visible, inArray(knowledgeEntries.id, ids)), { q: undefined, kind: undefined, status: undefined, limit: ids.length, offset: 0 });
    const byId = new Map((await this.briefs(list?.entries ?? [])).map((entry) => [entry.id, entry]));
    const related = items.flatMap((item) => {
      const entry = byId.get(item.entryId);
      if (entry === undefined) {
        return [];
      }
      const body = item.depth > 1 && entry.body.length > RELATED_FAR_BODY_MAX ? `${entry.body.slice(0, RELATED_FAR_BODY_MAX - 1)}…` : entry.body;
      return [{ direction: item.direction, kind: item.kind, depth: item.depth, path: item.path, entry: { ...entry, body } }];
    });
    return { related, truncated };
  }

  /** The relations of the entries `ids` to entries that satisfy `visible`. */
  private async edgesOf(ids: readonly string[], input: Pick<KnowledgeRelatedInput, "direction" | "kinds">, visible: SQL): Promise<TraversalEdge[]> {
    const directions = input.direction === "both" ? (["out", "in"] as const) : [input.direction];
    const edges = await Promise.all(
      directions.map(async (direction) => {
        const own = direction === "out" ? knowledgeEdges.fromId : knowledgeEdges.toId;
        const other = direction === "out" ? knowledgeEdges.toId : knowledgeEdges.fromId;
        const rows = await this.db
          .select({ nodeId: own, kind: knowledgeEdges.kind, otherId: knowledgeEntries.id, otherTitle: knowledgeEntries.title })
          .from(knowledgeEdges)
          .innerJoin(knowledgeEntries, eq(knowledgeEntries.id, other))
          .innerJoin(knowledgeBases, eq(knowledgeBases.id, knowledgeEntries.baseId))
          .leftJoin(projects, eq(projects.id, knowledgeBases.projectId))
          .leftJoin(projectKnowledgeSettings, eq(projectKnowledgeSettings.projectId, knowledgeBases.projectId))
          .where(and(inArray(own, [...ids]), input.kinds === undefined ? undefined : inArray(knowledgeEdges.kind, input.kinds), visible));
        return rows.map((row) => ({ ...row, direction }));
      }),
    );
    return edges.flat();
  }

  async insights(job: KnowledgeToolJob, input: KnowledgeInsightsInput): Promise<KnowledgeToolOutcome> {
    await this.references.ensure(job.projectId);
    const viewer = this.knowledge.viewerOf(job.workspaceId, job.projectId, true);
    return { ok: true, result: { tool: "knowledge_insights", ...(await this.insight.insights(viewer, input)) } };
  }

  async rules(job: KnowledgeToolJob, input: KnowledgeRulesInput): Promise<KnowledgeToolOutcome> {
    await this.references.ensure(job.projectId);
    const viewer = this.knowledge.viewerOf(job.workspaceId, job.projectId, true);
    const list = await this.knowledge.listWhere(this.knowledge.visibleCondition(viewer), { q: input.topic === "" ? undefined : input.topic, kind: undefined, status: "approved", limit: input.limit, offset: 0 }, [
      inArray(knowledgeEntries.kind, ["rule", "decision"]),
      VALID_NOW,
    ]);
    return { ok: true, result: { tool: "knowledge_rules", entries: await this.briefs(list.entries) } };
  }

  /**
   * `knowledge_propose`: a new entry in the project's base. Approved at once if the source kind is trusted in the
   * project's settings, otherwise proposed. An entry with the same kind and title that is not rejected is returned
   * instead of a duplicate. Runs in the caller's transaction; the caller announces the change after the commit.
   */
  async propose(tx: Transaction, job: KnowledgeToolJob, input: KnowledgeProposeInput): Promise<KnowledgeToolOutcome> {
    if (input.sourceKind !== "job" && input.sourceRef === undefined) {
      return { ok: false, error: `sourceRef is required for sourceKind "${input.sourceKind}" (file path with line, or message ID).` };
    }
    const viewer = this.knowledge.viewerOf(job.workspaceId, job.projectId, true);
    for (const relation of input.relatesTo ?? []) {
      if ((await this.knowledge.recordWhere(relation.id, this.knowledge.visibleCondition(viewer))) === undefined) {
        return { ok: false, error: `relatesTo: there is no knowledge entry ${relation.id} that this project may see.` };
      }
    }
    const base = await this.knowledge.baseFor("project", job.projectId);
    const document = input.sourceKind === "document" && input.sourceRef !== undefined ? await this.documents.byRef(job.projectId, input.sourceRef) : undefined;
    if (input.sourceKind === "document" && document === undefined) {
      return { ok: false, error: 'sourceRef for sourceKind "document" must be the "ref" that knowledge_document_read returned (a document of this project).' };
    }
    if (input.supersedes !== undefined) {
      const [old] = await tx
        .select({ id: knowledgeEntries.id })
        .from(knowledgeEntries)
        .where(and(eq(knowledgeEntries.id, input.supersedes), eq(knowledgeEntries.baseId, base.id), inArray(knowledgeEntries.status, ["proposed", "approved"])))
        .limit(1);
      if (old === undefined) {
        return { ok: false, error: "supersedes: there is no proposed or approved entry with this ID in this project's own base." };
      }
    }
    const settings = await this.knowledge.settings(job.projectId);
    const duplicate = await this.db
      .select({ id: knowledgeEntries.id, status: knowledgeEntries.status })
      .from(knowledgeEntries)
      .where(and(eq(knowledgeEntries.baseId, base.id), eq(knowledgeEntries.kind, input.kind), sql`lower(${knowledgeEntries.title}) = lower(${input.title})`, inArray(knowledgeEntries.status, ["proposed", "approved"])))
      .limit(1);
    const existing = duplicate[0];
    if (existing !== undefined) {
      return { ok: true, result: { tool: "knowledge_propose", id: existing.id, status: existing.status, redacted: [], created: false } };
    }
    // An agent's claim "a human answered this" counts only if a person really answered a question of this job.
    const claimBacked = input.sourceKind !== "human_answer" || (await this.jobHasAnsweredQuestion(tx, job.id));
    const status: KnowledgeStatus = claimBacked && isTrustedSource(settings.trustedSources, input.sourceKind) ? "approved" : "proposed";
    const actor = { kind: "agent", jobId: job.id, jobNumber: job.number } as const;
    // Traceability: an entry that relates to others also names its job, and the plan if the job is a subtask of one.
    const planNumber = await this.planNumberOf(tx, job.id);
    const created = await this.knowledge.insertEntry(tx, base.id, actor, {
        kind: input.kind,
        title: input.title,
        body: input.body,
        tags: input.tags,
        status,
        sources: [
          { kind: input.sourceKind, ref: input.sourceRef ?? `job #${String(job.number)}`, ...(document === undefined ? {} : { url: document.url, excerpt: document.title }) },
          ...(input.sourceKind !== "job" && (input.relatesTo?.length ?? 0) > 0 ? [{ kind: "job" as const, ref: `job #${String(job.number)}` }] : []),
          ...(planNumber === undefined ? [] : [{ kind: "plan" as const, ref: `plan #${String(planNumber)}` }]),
        ],
        relations: [...(input.relatesTo ?? []).map((relation) => ({ toId: relation.id, kind: relation.kind })), ...(input.supersedes === undefined ? [] : [{ toId: input.supersedes, kind: "supersedes" as const }])],
    });
    return { ok: true, result: { tool: "knowledge_propose", id: created.id, status, redacted: created.redacted, created: true } };
  }

  /** Number of the plan (its coordinator job) that the job is a subtask of; `undefined` for jobs outside a plan. */
  private async planNumberOf(tx: Transaction, jobId: string): Promise<number | undefined> {
    const [row] = await tx
      .select({ number: jobs.number })
      .from(planTasks)
      .innerJoin(plans, eq(plans.id, planTasks.planId))
      .innerJoin(jobs, eq(jobs.id, plans.coordinatorJobId))
      .where(eq(planTasks.jobId, jobId))
      .limit(1);
    return row?.number;
  }

  /**
   * `knowledge_link`: attaches a job, plan, pull request or test as a source to an entry of the project's own base
   * (traceability from a requirement to its implementation). Runs in the caller's transaction.
   */
  async link(tx: Transaction, job: KnowledgeToolJob, input: KnowledgeLinkInput): Promise<KnowledgeToolOutcome> {
    const [row] = await tx
      .select({ id: knowledgeEntries.id, title: knowledgeEntries.title })
      .from(knowledgeEntries)
      .innerJoin(knowledgeBases, eq(knowledgeBases.id, knowledgeEntries.baseId))
      .where(and(eq(knowledgeEntries.id, input.entryId), eq(knowledgeBases.projectId, job.projectId), inArray(knowledgeEntries.status, ["proposed", "approved", "outdated"])))
      .limit(1);
    if (row === undefined) {
      return { ok: false, error: "There is no knowledge entry with this ID in this project's own base that can be linked." };
    }
    if (input.ref === undefined && input.kind !== "job") {
      return { ok: false, error: `ref is required for kind "${input.kind}" (pull request number or URL, test file path, plan number).` };
    }
    const ref = input.ref ?? `job #${String(job.number)}`;
    const existing = await tx
      .select({ id: knowledgeSources.id })
      .from(knowledgeSources)
      .where(and(eq(knowledgeSources.entryId, row.id), eq(knowledgeSources.kind, input.kind), eq(knowledgeSources.ref, ref)))
      .limit(1);
    if (existing.length > 0) {
      return { ok: true, result: { tool: "knowledge_link", entryId: row.id, kind: input.kind, ref, created: false } };
    }
    await this.knowledge.addSource(tx, row.id, { kind: input.kind, ref, url: input.url ?? null, excerpt: input.note ?? null }, { kind: "agent", jobId: job.id, jobNumber: job.number });
    return { ok: true, result: { tool: "knowledge_link", entryId: row.id, kind: input.kind, ref, created: true } };
  }

  private async jobHasAnsweredQuestion(tx: Transaction, jobId: string): Promise<boolean> {
    const rows = await tx
      .select({ id: agentQuestions.id })
      .from(agentQuestions)
      .where(and(eq(agentQuestions.jobId, jobId), isNotNull(agentQuestions.answeredAt)))
      .limit(1);
    return rows.length > 0;
  }

  /** Tells the clients that the project's knowledge changed (after the transaction of a proposal committed). */
  async announce(projectId: string): Promise<void> {
    await this.knowledge.changed(projectId);
  }

  /** Short entries for agents, with their first sources. */
  async briefs(entries: readonly KnowledgeEntry[]): Promise<KnowledgeBrief[]> {
    if (entries.length === 0) {
      return [];
    }
    const sources = await this.db
      .select({ entryId: knowledgeSources.entryId, kind: knowledgeSources.kind, ref: knowledgeSources.ref, url: knowledgeSources.url })
      .from(knowledgeSources)
      .where(inArray(knowledgeSources.entryId, entries.map((entry) => entry.id)))
      .orderBy(asc(knowledgeSources.createdAt), asc(knowledgeSources.id));
    return entries.map((entry) => ({
      id: entry.id,
      kind: entry.kind,
      status: entry.status,
      uncertain: entry.status === "proposed",
      scope: entry.scope,
      title: entry.title,
      body: entry.body.length > 2000 ? `${entry.body.slice(0, 1999)}…` : entry.body,
      tags: entry.tags,
      confidence: entry.confidence,
      sources: sources.filter((source) => source.entryId === entry.id).slice(0, 5).map(({ kind, ref, url }) => ({ kind, ref, url })),
    }));
  }
}
