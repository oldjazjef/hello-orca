import { BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import {
  type BulkApproveKnowledgeResponse,
  type KnowledgeEntryDetail,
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
} from "@orca/protocol";
import { and, eq } from "drizzle-orm";
import { ChatService } from "../chat/chat.service.js";
import { requireProject } from "../common/project-lookup.js";
import { DATABASE, type Database } from "../db/database.module.js";
import { chatMessages, workspaceMembers } from "../db/schema.js";
import { JobScheduler } from "../jobs/job-scheduler.js";
import { JobsService } from "../jobs/jobs.service.js";
import { teamOverviews } from "../plans/coordinator.js";
import type { WorkspaceMembership } from "../workspaces/workspace-access.guard.js";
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

/** What the project's HTTP API needs on top of `KnowledgeService`: permissions, from-message and the scan. */
@Injectable()
export class KnowledgeApiService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly knowledge: KnowledgeService,
    private readonly references: KnowledgeReferencesService,
    private readonly chat: ChatService,
    private readonly jobs: JobsService,
    private readonly scheduler: JobScheduler,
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

  async get(membership: WorkspaceMembership, projectId: string, entryId: string): Promise<KnowledgeEntryDetail> {
    await requireProject(this.db, membership.workspaceId, projectId);
    return this.knowledge.detailVisible(this.knowledge.viewerOf(membership.workspaceId, projectId), entryId);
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
    await requireProject(this.db, membership.workspaceId, projectId);
    const teams = await teamOverviews(this.db, projectId);
    const target = teams.flatMap((overview) => overview.agents.map((agent) => ({ agent, team: overview.team }))).find((candidate) => candidate.agent.capability === "claude") ?? teams.flatMap((overview) => overview.agents.map((agent) => ({ agent, team: overview.team })))[0];
    if (target === undefined) {
      throw new BadRequestException("The project has no agent that could run the scan. Create a team with an agent first.");
    }
    const actor = await this.knowledge.actingUser(membership.userId);
    const created = await this.db.transaction(async (tx) => {
      const root = await this.chat.insert(tx, {
        projectId,
        threadId: null,
        chatId: null,
        kind: "system",
        body: `Knowledge scan started by ${actor.kind === "user" ? actor.name : "a member"} for @${target.agent.handle}.`,
      });
      const job = await this.jobs.insertJob(tx, {
        projectId,
        agent: target.agent,
        team: target.team,
        instruction: KNOWLEDGE_SCAN_INSTRUCTION,
        repositoryAliases: await this.jobs.repositoryAliasesFor(tx, projectId, target.agent),
        createdByUserId: membership.userId,
        threadRoot: root,
      });
      return { root, job };
    });
    await this.knowledge.recordScan(projectId, created.job.id);
    await this.chat.announce([created.root]);
    await this.jobs.announce(projectId, created.job.id);
    await this.scheduler.schedule(projectId);
    await this.knowledge.changed(projectId);
    return { jobId: created.job.id, jobNumber: created.job.number };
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
