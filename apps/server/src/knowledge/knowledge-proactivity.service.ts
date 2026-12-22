import { ConflictException, Inject, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { type AnswerKnowledgeHintRequest, type KnowledgeHint, type KnowledgeHintEntry, type KnowledgeHintMode, type KnowledgeHintStage, type KnowledgeSettings, type ProposePlanInput } from "@orca/protocol";
import { and, eq, inArray, sql } from "drizzle-orm";
import { ChatService } from "../chat/chat.service.js";
import { DATABASE, type Database } from "../db/database.module.js";
import { chatMessages, knowledgeBases, knowledgeEdges, knowledgeEntries, knowledgeHints, projects, workspaces } from "../db/schema.js";
import { firstSentence, matchKnowledge, topicWords } from "./knowledge-match.js";
import { hintBody, toHint } from "./knowledge-hint.js";
import { KnowledgeService, VALID_NOW } from "./knowledge.service.js";
import type { WorkspaceMembership } from "../workspaces/workspace-access.guard.js";

/** How many candidates the database hands to the matcher. */
const CANDIDATE_LIMIT = 300;

/** A request with the knowledge that matched it. */
export interface ProactiveMatch {
  readonly settings: KnowledgeSettings;
  readonly workspaceId: string;
  /** Everything that matched (own and other bases), best first. */
  readonly entries: readonly KnowledgeHintEntry[];
}

/** Where a card goes. */
export interface HintTarget {
  readonly projectId: string;
  /** The thread root (the message that started the work). */
  readonly threadId: string;
  readonly stage: KnowledgeHintStage;
  /**
   * Set for a request in the main channel or a chat: the card stands in that chat right under the request (and not in the
   * request's thread, where nobody would see a pending question). `threadId` still identifies the work for the dedupe.
   */
  readonly inChat?: { readonly chatId: string | null };
}

/** What a job or plan stage hands over. */
export interface HintJob {
  readonly projectId: string;
  readonly threadRootMessageId: string;
  readonly instruction: string;
}

/**
 * Proactive knowledge (stage 2): when a person posts a request, when the coordinator proposes a plan and when a job
 * starts, the approved rules and decisions that fit the text are looked up. Depending on the project's proactivity the
 * chat gets a "Related knowledge" card (`hints`) or a question whether to apply them here (`ask`). `auto` hands the rules
 * to the coordinator as binding context without a card; `silent` (the default) and `off` post nothing either: unless a
 * project opts in, knowledge appears in the chat only when someone asks for it. The coordinator additionally gets the
 * matches (all levels except `off`) with the instruction to say when a request goes against an approved rule.
 */
@Injectable()
export class KnowledgeProactivityService {
  private readonly logger = new Logger("KnowledgeProactivity");

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly knowledge: KnowledgeService,
    private readonly chat: ChatService,
  ) {}

  /** The approved rules and decisions that fit `text`, empty if the project's proactivity is `off`. */
  async match(workspaceId: string, projectId: string, text: string, exclude: ReadonlySet<string> = new Set()): Promise<ProactiveMatch | undefined> {
    const settings = await this.knowledge.settings(projectId);
    if (settings.proactivity === "off") {
      return undefined;
    }
    const words = topicWords(text);
    if (words.length < 2) {
      return { settings, workspaceId, entries: [] };
    }
    const tsQuery = words
      .map((word) => word.replace(/[^\p{L}\p{N}]/gu, ""))
      .filter((word) => word !== "")
      .map((word) => `${word}:*`)
      .join(" | ");
    const viewer = this.knowledge.viewerOf(workspaceId, projectId, true);
    const list = await this.knowledge.listWhere(
      this.knowledge.visibleCondition(viewer),
      { q: undefined, kind: undefined, status: "approved", limit: CANDIDATE_LIMIT, offset: 0 },
      [sql`${knowledgeEntries.kind} in ('rule', 'decision')`, VALID_NOW, sql`${knowledgeEntries.search} @@ to_tsquery('simple', ${tsQuery})`],
    );
    const excluded = new Set([...settings.suppressedEntryIds, ...exclude]);
    const matches = matchKnowledge(text, list.entries, settings.maxHints, excluded);
    const byId = new Map(list.entries.map((entry) => [entry.id, entry]));
    const origins = await this.originNames(workspaceId, list.entries.filter((entry) => matches.some((match) => match.id === entry.id)));
    const entries: KnowledgeHintEntry[] = matches.flatMap((match) => {
      const entry = byId.get(match.id);
      return entry === undefined
        ? []
        : [{ entryId: entry.id, kind: entry.kind, title: entry.title, snippet: firstSentence(entry.body), scope: entry.scope, projectId: entry.projectId, origin: origins.get(entry.id) ?? "" }];
    });
    return { settings, workspaceId, entries };
  }

  private async originNames(workspaceId: string, entries: readonly { id: string; scope: "instance" | "workspace" | "project"; projectId: string | null }[]): Promise<Map<string, string>> {
    const projectIds = [...new Set(entries.flatMap((entry) => (entry.projectId === null ? [] : [entry.projectId])))];
    const names = new Map((projectIds.length === 0 ? [] : await this.db.select({ id: projects.id, name: projects.name }).from(projects).where(inArray(projects.id, projectIds))).map((row) => [row.id, row.name]));
    const [workspace] = await this.db.select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1);
    return new Map(entries.map((entry) => [entry.id, entry.scope === "project" ? (names.get(entry.projectId ?? "") ?? "") : entry.scope === "workspace" ? (workspace?.name ?? "Workspace") : "Instance"]));
  }

  /** The note that goes to the coordinator with a request: the matching entries, and what to do with them. */
  coordinatorNote(match: ProactiveMatch | undefined, projectId: string): string {
    if (match === undefined || match.entries.length === 0) {
      return "";
    }
    const lines = match.entries.map((entry) => `- [${entry.entryId}] ${entry.kind}: ${entry.title}${entry.snippet === "" ? "" : ` — ${entry.snippet}`}${entry.projectId === projectId ? "" : ` (from ${entry.origin}, not yet applied in this project)`}`);
    const mode = match.settings.proactivity;
    const apply =
      mode === "auto"
        ? "These approved entries apply to this task: follow them. Do not list them in your answer unless the human asks which knowledge applies."
        : mode === "ask"
          ? "Entries marked \"not yet applied in this project\" come from elsewhere and are not binding here until a human applies them (hello-orca asks them in the chat); entries of this project are binding."
          : mode === "silent"
            ? "Follow the approved entries of this project. Do not list them in your answer unless the human asks about the knowledge."
            : "Follow the approved entries of this project; mention the ones that matter.";
    return [
      "",
      "",
      "Knowledge that fits this request (approved by the team):",
      ...lines,
      apply,
      "Check the request against these entries. If it clearly goes against one of them, say so first and plainly (\"This request goes against approved rule <title> [<id>]\"), and ask the human how to continue before you plan or change anything.",
    ].join("\n");
  }

  /** Text of a plan or a job as the matcher reads it. */
  private planText(input: ProposePlanInput): string {
    return [input.summary, ...input.tasks.map((task) => `${task.title ?? ""} ${task.instruction}`)].join("\n");
  }

  /** Entries already shown in a thread (so that a plan or job does not repeat the request's card). */
  private async shownIn(rootId: string): Promise<Set<string>> {
    // A sub-task's root lives in its work's thread: cards of the whole work count.
    const [root] = await this.db.select({ threadId: chatMessages.threadId }).from(chatMessages).where(eq(chatMessages.id, rootId)).limit(1);
    const threadId = root?.threadId ?? rootId;
    const rows = await this.db.select({ entries: knowledgeHints.entries }).from(knowledgeHints).where(eq(knowledgeHints.threadId, threadId));
    return new Set(rows.flatMap((row) => row.entries.map((entry) => entry.entryId)));
  }

  /** Entries of other bases that an own entry already points to with an edge: they were applied here. */
  private async appliedHere(projectId: string, entryIds: readonly string[]): Promise<Set<string>> {
    if (entryIds.length === 0) {
      return new Set();
    }
    const rows = await this.db
      .select({ toId: knowledgeEdges.toId })
      .from(knowledgeEdges)
      .innerJoin(knowledgeEntries, eq(knowledgeEntries.id, knowledgeEdges.fromId))
      .innerJoin(knowledgeBases, eq(knowledgeBases.id, knowledgeEntries.baseId))
      .where(and(inArray(knowledgeEdges.toId, [...entryIds]), eq(knowledgeBases.projectId, projectId), inArray(knowledgeEdges.kind, ["similar_to", "implements"])));
    return new Set(rows.map((row) => row.toId));
  }

  /**
   * Posts the card for a request, plan or job: `hints` as information, `ask` as a question about the entries
   * of other bases. Returns `undefined` if there is nothing to show. Never throws: a hint must not break the work.
   */
  async post(workspaceId: string, target: HintTarget, text: string, precomputed?: ProactiveMatch): Promise<KnowledgeHint | undefined> {
    try {
      const shown = await this.shownIn(target.threadId);
      const match = precomputed ?? (await this.match(workspaceId, target.projectId, text, shown));
      if (match === undefined || match.entries.length === 0) {
        return undefined;
      }
      const mode = match.settings.proactivity;
      if (mode !== "hints" && mode !== "ask") {
        return undefined;
      }
      // Entries of other bases that an own entry already points to were applied here: their copies speak for them.
      const applied = await this.appliedHere(target.projectId, match.entries.map((entry) => entry.entryId));
      const fresh = match.entries.filter((entry) => !shown.has(entry.entryId) && !applied.has(entry.entryId));
      // `ask` asks about entries of other bases only; what is already this project's own needs no question.
      const entries = mode === "ask" ? fresh.filter((entry) => entry.projectId !== target.projectId) : fresh;
      if (entries.length === 0) {
        return undefined;
      }
      const card: KnowledgeHintMode = mode;
      const status = card === "ask" ? "pending" : "info";
      const body = hintBody(card, target.stage, entries);
      const message = await this.chat.insert(
        this.db,
        target.inChat === undefined
          ? { projectId: target.projectId, threadId: target.threadId, kind: "system", body }
          : { projectId: target.projectId, threadId: null, chatId: target.inChat.chatId, kind: "system", body },
      );
      const [row] = await this.db
        .insert(knowledgeHints)
        .values({ projectId: target.projectId, messageId: message.id, threadId: target.inChat === undefined ? message.threadId : target.threadId, mode: card, stage: target.stage, status, entries })
        .returning();
      if (row === undefined) {
        return undefined;
      }
      await this.chat.announce([message]);
      return toHint(row);
    } catch (error: unknown) {
      this.logger.warn(`Knowledge hint failed: ${error instanceof Error ? error.message : String(error)}`);
      return undefined;
    }
  }

  /** After the coordinator proposed a plan: the entries that fit the plan and were not shown yet. */
  async onPlan(workspaceId: string, job: { readonly projectId: string; readonly threadRootMessageId: string }, input: ProposePlanInput): Promise<void> {
    await this.post(workspaceId, { projectId: job.projectId, threadId: job.threadRootMessageId, stage: "plan" }, this.planText(input));
  }

  /** When a job of a person's or the coordinator's task starts running. */
  async onJobStart(workspaceId: string, job: HintJob): Promise<void> {
    await this.post(workspaceId, { projectId: job.projectId, threadId: job.threadRootMessageId, stage: "job" }, job.instruction);
  }

  /**
   * The answer to an `ask` card. "Yes": every named entry becomes a decision of this project ("Applies … from …", an
   * `similar_to` edge to the original, approved if the person may review, otherwise proposed). "Never": the entries are
   * not suggested in this project again. A card is answered once.
   */
  async answer(membership: WorkspaceMembership, projectId: string, hintId: string, request: AnswerKnowledgeHintRequest): Promise<KnowledgeHint> {
    const [row] = await this.db.select().from(knowledgeHints).where(and(eq(knowledgeHints.id, hintId), eq(knowledgeHints.projectId, projectId))).limit(1);
    if (row === undefined) {
      throw new NotFoundException("Knowledge question not found.");
    }
    if (row.status !== "pending") {
      throw new ConflictException(`${row.answeredByName ?? "Someone"} has already answered this question.`);
    }
    const actor = await this.knowledge.actingUser(membership.userId);
    const ctx = await this.knowledge.projectContext(membership.workspaceId, projectId, actor, membership.role);
    const viewer = this.knowledge.viewerOf(membership.workspaceId, projectId);
    const applied: string[] = [];
    if (request.choice === "yes") {
      for (const entry of row.entries) {
        const source = await this.knowledge.recordWhere(entry.entryId, this.knowledge.visibleCondition(viewer));
        if (source === undefined) {
          continue;
        }
        const created = await this.db.transaction((tx) =>
          this.knowledge.insertEntry(
            tx,
            ctx.baseId,
            actor,
            {
              kind: "decision",
              title: `Applies ${source.entry.kind} "${source.entry.title}" from ${entry.origin}`.slice(0, 200),
              body: `${source.entry.body}\n\nAdopted from ${entry.origin} for this project.`,
              tags: source.entry.tags,
              status: ctx.mayReview ? "approved" : "proposed",
              sources: [{ kind: "manual", ref: `entry:${source.entry.id}`, excerpt: `Adopted from ${entry.origin}: ${source.entry.title}`.slice(0, 500) }],
              relations: [{ toId: source.entry.id, kind: "similar_to" }],
            },
            "Applied from a knowledge question in the chat.",
          ),
        );
        applied.push(created.id);
      }
    } else if (request.choice === "never") {
      await this.knowledge.suppress(projectId, row.entries.map((entry) => entry.entryId));
    }
    const status = request.choice === "yes" ? "applied" : request.choice === "never" ? "never" : "declined";
    const [updated] = await this.db
      .update(knowledgeHints)
      .set({ status, appliedEntryIds: applied, answeredByName: actor.kind === "user" ? actor.name : null, answeredAt: new Date() })
      .where(and(eq(knowledgeHints.id, row.id), eq(knowledgeHints.status, "pending")))
      .returning();
    if (updated === undefined) {
      throw new ConflictException("This question has meanwhile been answered.");
    }
    await this.chat.announceUpdated([{ id: updated.messageId, projectId }]);
    await this.knowledge.changed(projectId);
    return toHint(updated);
  }

  /** The card of a chat message, if it is one. */
  async forMessage(messageId: string): Promise<KnowledgeHint | undefined> {
    const [row] = await this.db.select().from(knowledgeHints).where(eq(knowledgeHints.messageId, messageId)).limit(1);
    return row === undefined ? undefined : toHint(row);
  }
}

