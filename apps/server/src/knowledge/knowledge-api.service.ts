import { BadRequestException, Inject, Injectable, NotFoundException, type StreamableFile } from "@nestjs/common";
import {
  type BulkApproveKnowledgeResponse,
  type KnowledgeEntryDetail,
  type KnowledgeHealth,
  type KnowledgeFromBoardElementRequest,
  type KnowledgeFromMessageRequest,
  type KnowledgeListResponse,
  type KnowledgeReviewCountResponse,
  type KnowledgeScanResponse,
  type KnowledgeSettings,
  type ListKnowledgeQuery,
  type CreateKnowledgeEntryRequest,
  type UpdateKnowledgeEntryRequest,
  type UpdateKnowledgeSettingsRequest,
  type AddKnowledgeEdgeRequest,
  type AnswerKnowledgeHintRequest,
  KNOWLEDGE_STARTER_MAX,
  type KnowledgeBriefingJobResponse,
  type KnowledgeCoverage,
  type KnowledgeGraphQuery,
  type KnowledgeGraphResponse,
  type KnowledgeHint,
  type KnowledgeStarterResponse,
  type KnowledgeStarterSuggestionsResponse,
  type KnowledgeTrace,
} from "@orca/protocol";
import { and, eq, inArray, sql } from "drizzle-orm";
import { requireProject } from "../common/project-lookup.js";
import { DATABASE, type Database } from "../db/database.module.js";
import { boardElements, chatMessages, knowledgeBases, knowledgeEdges, knowledgeEntries, projects, workspaceMembers } from "../db/schema.js";
import type { WorkspaceMembership } from "../workspaces/workspace-access.guard.js";
import { KnowledgeJobStarter } from "./knowledge-job-starter.service.js";
import { KnowledgeExportService } from "./knowledge-export.service.js";
import { KnowledgeHealthService } from "./knowledge-health.service.js";
import { KnowledgeInsightService } from "./knowledge-insight.service.js";
import { rankForStarter } from "./knowledge-match.js";
import { KnowledgeProactivityService } from "./knowledge-proactivity.service.js";
import { KnowledgeReferencesService } from "./knowledge-references.service.js";
import { isTrustedSource } from "./knowledge-visibility.js";
import { KnowledgeService, type ManageContext } from "./knowledge.service.js";

/** Instruction of the knowledge scan job. */
export const KNOWLEDGE_SCAN_INSTRUCTION = [
  "Build up this project's knowledge base from what already exists (a knowledge scan).",
  "",
  "1. Read the documentation of every repository: CLAUDE.md, AGENTS.md, README files, the docs/ folder and architecture decision records (ADR files).",
  "2. Read the recent decisions and plans in the project chat with read_messages (scope \"main\", and page back with `before` while it is useful).",
  "3. Extract requirements, decisions, rules and facts (and, where it helps, concepts). Each entry must be one clear statement with a short title and a body that says what holds, why, and when it does not.",
  "4. Search before you write: call knowledge_search for each candidate and skip it (or relate it with relatesTo) if the knowledge already has it. Never create duplicates.",
  "5. Call knowledge_propose for every entry. Give the exact source: for a file use sourceKind \"repo_file\" and sourceRef \"<repository alias>/<path>:<line>\"; for a chat message use sourceKind \"human_answer\" only if a human answered a question, otherwise \"job\" with the message ID in sourceRef. Use relatesTo to connect decisions with the rules and requirements they justify.",
  "6. Never copy secrets (keys, tokens, passwords) into an entry.",
  "7. When you are done, post one short message with how many entries you proposed and what you skipped.",
  "",
  "Do not change any files in the repositories. Entries from sources the project does not trust yet wait for a human review.",
].join("\n");

/** Instruction of the project briefing job. */
export const KNOWLEDGE_BRIEFING_INSTRUCTION = [
  "Explain this project in 5 minutes from its knowledge base (a project briefing).",
  "",
  "1. Read the knowledge: call knowledge_rules for the approved rules and decisions, knowledge_search for requirements, facts and concepts (use several queries and the kinds requirement, decision, rule, fact, concept), and knowledge_related to follow what justifies, implements or contradicts an entry.",
  "2. Write one short briefing for a new team member, in this order: goals of the project; the key requirements; the decisions with their reasons; the rules everybody follows; open gaps (requirements nobody implemented, decisions without a reason, concepts without a rule or fact); contradictions between entries.",
  "3. Cite the entry IDs in square brackets for every statement, e.g. [6c1a8b1f-…]. Mark entries that are UNCERTAIN (proposed, not reviewed). Do not invent anything the knowledge does not say; say plainly where it is silent.",
  "4. Post the briefing as one message in the thread (post_message), Markdown, short sections, about 500 words at most.",
  "",
  "Do not change any files and do not create knowledge entries.",
].join("\n");

/** What the project's HTTP API needs on top of `KnowledgeService`: permissions, from-message and the scan. */
@Injectable()
export class KnowledgeApiService {
  constructor(
    private readonly health: KnowledgeHealthService,
    private readonly exporter: KnowledgeExportService,
    @Inject(DATABASE) private readonly db: Database,
    private readonly knowledge: KnowledgeService,
    private readonly references: KnowledgeReferencesService,
    private readonly jobStarter: KnowledgeJobStarter,
    private readonly insight: KnowledgeInsightService,
    private readonly proactivity: KnowledgeProactivityService,
  ) {}

  private async context(membership: WorkspaceMembership, projectId: string): Promise<ManageContext> {
    await requireProject(this.db, membership.workspaceId, projectId);
    await this.references.ensure(projectId);
    return this.knowledge.projectContext(membership.workspaceId, projectId, await this.knowledge.actingUser(membership.userId), membership.role);
  }

  async list(membership: WorkspaceMembership, projectId: string, query: ListKnowledgeQuery): Promise<KnowledgeListResponse> {
    await requireProject(this.db, membership.workspaceId, projectId);
    await this.references.ensure(projectId);
    return this.knowledge.list(this.knowledge.viewerOf(membership.workspaceId, projectId), query);
  }

  async get(membership: WorkspaceMembership, projectId: string, entryId: string, asOf?: string): Promise<KnowledgeEntryDetail> {
    await requireProject(this.db, membership.workspaceId, projectId);
    return this.knowledge.detailVisible(this.knowledge.viewerOf(membership.workspaceId, projectId), entryId, asOf);
  }

  /** The health score of the project's own knowledge. */
  async healthOf(membership: WorkspaceMembership, projectId: string): Promise<KnowledgeHealth> {
    await requireProject(this.db, membership.workspaceId, projectId);
    await this.references.ensure(projectId);
    return this.health.health({ workspaceId: membership.workspaceId, projectId });
  }

  /** The Obsidian export of everything the project sees. */
  async exportProject(membership: WorkspaceMembership, projectId: string, includeProposed: boolean): Promise<StreamableFile> {
    const project = await requireProject(this.db, membership.workspaceId, projectId);
    await this.references.ensure(projectId);
    const viewer = this.knowledge.viewerOf(membership.workspaceId, projectId);
    return this.exporter.export(this.knowledge.visibleCondition(viewer), `${project.name} knowledge`, includeProposed);
  }

  async reviewCount(membership: WorkspaceMembership, projectId: string): Promise<KnowledgeReviewCountResponse> {
    await requireProject(this.db, membership.workspaceId, projectId);
    return { count: await this.knowledge.reviewCount(projectId) };
  }

  async settings(membership: WorkspaceMembership, projectId: string): Promise<KnowledgeSettings> {
    await requireProject(this.db, membership.workspaceId, projectId);
    return this.knowledge.settings(projectId);
  }

  async updateSettings(membership: WorkspaceMembership, projectId: string, request: UpdateKnowledgeSettingsRequest): Promise<KnowledgeSettings> {
    await requireProject(this.db, membership.workspaceId, projectId);
    return this.knowledge.updateSettings(membership.workspaceId, projectId, request);
  }

  async create(membership: WorkspaceMembership, projectId: string, request: CreateKnowledgeEntryRequest): Promise<KnowledgeEntryDetail> {
    return this.knowledge.create(await this.context(membership, projectId), request);
  }

  async update(membership: WorkspaceMembership, projectId: string, entryId: string, request: UpdateKnowledgeEntryRequest): Promise<KnowledgeEntryDetail> {
    return this.knowledge.update(await this.context(membership, projectId), entryId, request);
  }

  async approve(membership: WorkspaceMembership, projectId: string, entryId: string, edit?: UpdateKnowledgeEntryRequest): Promise<KnowledgeEntryDetail> {
    return this.knowledge.approve(await this.context(membership, projectId), entryId, edit);
  }

  async reject(membership: WorkspaceMembership, projectId: string, entryId: string, reason: string): Promise<KnowledgeEntryDetail> {
    return this.knowledge.reject(await this.context(membership, projectId), entryId, reason);
  }

  async merge(membership: WorkspaceMembership, projectId: string, entryId: string, intoEntryId: string): Promise<KnowledgeEntryDetail> {
    return this.knowledge.merge(await this.context(membership, projectId), entryId, intoEntryId);
  }

  /** `instanceAdmin`: the caller may also promote into the instance base. */
  async promote(membership: WorkspaceMembership, projectId: string, entryId: string, to: "workspace" | "instance", instanceAdmin: boolean): Promise<KnowledgeEntryDetail> {
    const ctx = await this.context(membership, projectId);
    return this.knowledge.promote(instanceAdmin ? { ...ctx, promoteTo: [...ctx.promoteTo, "instance"] } : ctx, entryId, to);
  }

  async bulkApprove(membership: WorkspaceMembership, projectId: string, ids: readonly string[]): Promise<BulkApproveKnowledgeResponse> {
    return this.knowledge.bulkApprove(await this.context(membership, projectId), ids);
  }

  async addEdge(membership: WorkspaceMembership, projectId: string, entryId: string, request: AddKnowledgeEdgeRequest): Promise<KnowledgeEntryDetail> {
    return this.knowledge.addEdge(await this.context(membership, projectId), entryId, request);
  }

  async removeEdge(membership: WorkspaceMembership, projectId: string, entryId: string, edgeId: string): Promise<KnowledgeEntryDetail> {
    return this.knowledge.removeEdge(await this.context(membership, projectId), entryId, edgeId);
  }

  /**
   * "Save board note as knowledge": an entry from a note or text element of a board of the project, with the element as its
   * source (`board`, ref `boardId:elementId`). Like a manual entry: approved at once if the caller may review,
   * otherwise it waits for a review.
   */
  async fromBoardElement(membership: WorkspaceMembership, projectId: string, request: KnowledgeFromBoardElementRequest): Promise<KnowledgeEntryDetail> {
    const ctx = await this.context(membership, projectId);
    const [element] = await this.db
      .select({ id: boardElements.id, data: boardElements.data })
      .from(boardElements)
      .where(and(eq(boardElements.id, request.elementId), eq(boardElements.boardId, request.boardId), eq(boardElements.projectId, projectId)))
      .limit(1);
    if (element === undefined) {
      throw new NotFoundException("Board element not found.");
    }
    if (element.data.kind !== "note" && element.data.kind !== "text") {
      throw new BadRequestException("Only a note or a text element can be saved as knowledge.");
    }
    const text = element.data.text.trim();
    if (text === "") {
      throw new BadRequestException("The element has no text.");
    }
    const trusted = ctx.mayReview;
    const ref = `${request.boardId}:${request.elementId}`;
    const created = await this.db.transaction((tx) =>
      this.knowledge.insertEntry(
        tx,
        ctx.baseId,
        ctx.actor,
        {
          kind: request.kind,
          title: request.title ?? text.replace(/\s+/g, " ").slice(0, 120),
          body: text,
          status: trusted ? "approved" : "proposed",
          sources: [{ kind: "board", ref, excerpt: text.slice(0, 500) }],
        },
        "Saved from a board element.",
      ),
    );
    await this.knowledge.changed(projectId);
    return this.knowledge.detailForContext(ctx, created.id);
  }

  /**
   * "Save chat message as knowledge": an entry with the message as its source. It is approved if an owner or admin wrote
   * the message and `chat_message` is a trusted source of the project, otherwise it waits for a review.
   */
  async fromMessage(membership: WorkspaceMembership, projectId: string, request: KnowledgeFromMessageRequest): Promise<KnowledgeEntryDetail> {
    const ctx = await this.context(membership, projectId);
    const [message] = await this.db
      .select({ id: chatMessages.id, body: chatMessages.body, kind: chatMessages.kind, authorUserId: chatMessages.authorUserId })
      .from(chatMessages)
      .where(and(eq(chatMessages.id, request.messageId), eq(chatMessages.projectId, projectId)))
      .limit(1);
    if (message === undefined) {
      throw new NotFoundException("Message not found.");
    }
    const text = message.body.trim();
    if (text === "") {
      throw new BadRequestException("The message has no text.");
    }
    let authorIsManager = false;
    if (message.authorUserId !== null) {
      const [member] = await this.db
        .select({ role: workspaceMembers.role })
        .from(workspaceMembers)
        .where(and(eq(workspaceMembers.workspaceId, membership.workspaceId), eq(workspaceMembers.userId, message.authorUserId)))
        .limit(1);
      authorIsManager = member?.role === "owner" || member?.role === "admin";
    }
    const settings = await this.knowledge.settings(projectId);
    const trusted = message.kind === "human" && isTrustedSource(settings.trustedSources, "chat_message", { authorIsManager });
    const created = await this.db.transaction((tx) =>
      this.knowledge.insertEntry(
        tx,
        ctx.baseId,
        ctx.actor,
        {
          kind: request.kind,
          title: request.title ?? text.replace(/\s+/g, " ").slice(0, 120),
          body: text,
          status: trusted ? "approved" : "proposed",
          sources: [{ kind: "chat_message", ref: message.id, excerpt: text.slice(0, 500) }],
        },
        "Saved from a chat message.",
      ),
    );
    await this.knowledge.changed(projectId);
    return this.knowledge.detailForContext(ctx, created.id);
  }

  /** Starts the knowledge scan: a normal job that reads the repositories and the chat and proposes entries. */
  async scan(membership: WorkspaceMembership, projectId: string): Promise<KnowledgeScanResponse> {
    const started = await this.startJob(membership, projectId, KNOWLEDGE_SCAN_INSTRUCTION, "Knowledge scan");
    await this.knowledge.recordScan(projectId, started.jobId);
    await this.knowledge.changed(projectId);
    return started;
  }

  /** Starts the briefing: a normal job that explains the project from its knowledge; its result is posted like any job result. */
  async briefing(membership: WorkspaceMembership, projectId: string): Promise<KnowledgeBriefingJobResponse> {
    return this.startJob(membership, projectId, KNOWLEDGE_BRIEFING_INSTRUCTION, "Project briefing");
  }

  /** A job for the project's first Claude agent (otherwise any agent) with a note in the chat as its thread root. */
  private async startJob(membership: WorkspaceMembership, projectId: string, instruction: string, label: string): Promise<{ jobId: string; jobNumber: number }> {
    await requireProject(this.db, membership.workspaceId, projectId);
    const actor = await this.knowledge.actingUser(membership.userId);
    return this.jobStarter.start({ projectId, instruction, label, userId: membership.userId, startedBy: actor.kind === "user" ? actor.name : "a member" });
  }

  async graph(membership: WorkspaceMembership, projectId: string, query: KnowledgeGraphQuery): Promise<KnowledgeGraphResponse> {
    await requireProject(this.db, membership.workspaceId, projectId);
    await this.references.ensure(projectId);
    return this.insight.graph({ viewer: this.knowledge.viewerOf(membership.workspaceId, projectId) }, query);
  }

  async trace(membership: WorkspaceMembership, projectId: string, entryId: string): Promise<KnowledgeTrace> {
    await requireProject(this.db, membership.workspaceId, projectId);
    return this.insight.trace(this.knowledge.viewerOf(membership.workspaceId, projectId), entryId);
  }

  async coverage(membership: WorkspaceMembership, projectId: string): Promise<KnowledgeCoverage> {
    await requireProject(this.db, membership.workspaceId, projectId);
    await this.references.ensure(projectId);
    return this.insight.coverage(this.knowledge.viewerOf(membership.workspaceId, projectId));
  }

  async answerHint(membership: WorkspaceMembership, projectId: string, hintId: string, request: AnswerKnowledgeHintRequest): Promise<KnowledgeHint> {
    await requireProject(this.db, membership.workspaceId, projectId);
    return this.proactivity.answer(membership, projectId, hintId, request);
  }

  /** Approved rules and decisions of other bases the project sees, best fit for its name and description first. */
  async starterSuggestions(membership: WorkspaceMembership, projectId: string): Promise<KnowledgeStarterSuggestionsResponse> {
    const project = await requireProject(this.db, membership.workspaceId, projectId);
    const viewer = this.knowledge.viewerOf(membership.workspaceId, projectId, true);
    const list = await this.knowledge.listWhere(this.knowledge.visibleCondition(viewer), { q: undefined, kind: undefined, status: "approved", limit: 200, offset: 0 }, [
      sql`${knowledgeEntries.kind} in ('rule', 'decision')`,
      sql`not (${knowledgeBases.scope} = 'project' and ${knowledgeBases.projectId} = ${projectId})`,
    ]);
    const ranked = rankForStarter(`${project.name} ${project.description}`, list.entries);
    const byId = new Map(list.entries.map((entry) => [entry.id, entry]));
    const projectIds = [...new Set(list.entries.flatMap((entry) => (entry.projectId === null ? [] : [entry.projectId])))];
    const names = new Map((projectIds.length === 0 ? [] : await this.db.select({ id: projects.id, name: projects.name }).from(projects).where(inArray(projects.id, projectIds))).map((row) => [row.id, row.name]));
    const copied = await this.alreadyCopied(projectId, list.entries.map((entry) => entry.id));
    return {
      suggestions: ranked
        .filter((item) => !copied.has(item.id))
        .slice(0, KNOWLEDGE_STARTER_MAX)
        .flatMap((item) => {
          const entry = byId.get(item.id);
          if (entry === undefined) {
            return [];
          }
          const origin = entry.scope === "project" ? (names.get(entry.projectId ?? "") ?? "") : entry.scope === "workspace" ? "Workspace" : "Instance";
          return [{ entryId: entry.id, kind: entry.kind, title: entry.title, body: entry.body, tags: entry.tags, scope: entry.scope, origin, score: item.score }];
        }),
    };
  }

  /** Entries of other bases that this project's entries already point to with `similar_to` (copied before). */
  private async alreadyCopied(projectId: string, ids: readonly string[]): Promise<Set<string>> {
    if (ids.length === 0) {
      return new Set();
    }
    const rows = await this.db
      .select({ toId: knowledgeEdges.toId })
      .from(knowledgeEdges)
      .innerJoin(knowledgeEntries, eq(knowledgeEntries.id, knowledgeEdges.fromId))
      .innerJoin(knowledgeBases, eq(knowledgeBases.id, knowledgeEntries.baseId))
      .where(and(inArray(knowledgeEdges.toId, [...ids]), eq(knowledgeBases.projectId, projectId), eq(knowledgeEdges.kind, "similar_to")));
    return new Set(rows.map((row) => row.toId));
  }

  /** Copies the chosen rules and decisions into the project as approved entries (or proposed ones if the caller may not review). */
  async starter(membership: WorkspaceMembership, projectId: string, entryIds: readonly string[]): Promise<KnowledgeStarterResponse> {
    const ctx = await this.context(membership, projectId);
    const viewer = this.knowledge.viewerOf(membership.workspaceId, projectId, true);
    const visible = this.knowledge.visibleCondition(viewer);
    const unique = [...new Set(entryIds)];
    const copied = await this.alreadyCopied(projectId, unique);
    let created = 0;
    for (const id of unique) {
      const source = copied.has(id) ? undefined : await this.knowledge.recordWhere(id, visible);
      if (source === undefined || source.baseProjectId === projectId || source.entry.status !== "approved" || (source.entry.kind !== "rule" && source.entry.kind !== "decision")) {
        continue;
      }
      const origin = source.scope === "project" ? ((await this.db.select({ name: projects.name }).from(projects).where(eq(projects.id, source.baseProjectId ?? "")).limit(1))[0]?.name ?? "another project") : source.scope === "workspace" ? "the workspace" : "the instance";
      await this.db.transaction((tx) =>
        this.knowledge.insertEntry(
          tx,
          ctx.baseId,
          ctx.actor,
          {
            kind: source.entry.kind,
            title: source.entry.title,
            body: source.entry.body,
            tags: source.entry.tags,
            status: ctx.mayReview ? "approved" : "proposed",
            sources: [{ kind: "manual", ref: `entry:${source.entry.id}`, excerpt: `Copied from ${origin}.` }],
            relations: [{ toId: source.entry.id, kind: "similar_to" }],
          },
          `Copied from ${origin} (project starter).`,
        ),
      );
      created += 1;
    }
    if (created > 0) {
      await this.knowledge.changed(projectId);
    }
    return { created, skipped: unique.length - created };
  }
}

/** Context for the workspace base: owners and admins write (and review), all members read. */
export async function workspaceBaseContext(knowledge: KnowledgeService, membership: WorkspaceMembership): Promise<ManageContext> {
  const base = await knowledge.baseFor("workspace", membership.workspaceId);
  const manager = membership.role === "owner" || membership.role === "admin";
  return {
    baseId: base.id,
    scope: "workspace",
    projectId: null,
    workspaceId: membership.workspaceId,
    actor: await knowledge.actingUser(membership.userId),
    mayReview: manager,
    promoteTo: [],
    viewer: undefined,
  };
}

/** Context for the instance base: instance admins write (and review). */
export async function instanceBaseContext(knowledge: KnowledgeService, userId: string, isInstanceAdmin: boolean): Promise<ManageContext> {
  const base = await knowledge.baseFor("instance");
  return { baseId: base.id, scope: "instance", projectId: null, workspaceId: null, actor: await knowledge.actingUser(userId), mayReview: isInstanceAdmin, promoteTo: [], viewer: undefined };
}
