import { ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import type { ChatActivity, ChatActivityResponse, CreateChatRequest, ListChatsQuery, ProjectChat, ProjectChatListResponse, UpdateChatRequest } from "@orca/protocol";
import { ACTIVE_JOB_STATUSES, AttentionReason, CHAT_TITLE_MAX_LENGTH } from "@orca/protocol";
import { and, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { pendingDecisionColumn, toPendingDecision } from "../change-sets/pending-decision.js";
import { ChatService } from "../chat/chat.service.js";
import { KnowledgeService } from "../knowledge/knowledge.service.js";
import { requireProject } from "../common/project-lookup.js";
import { toIso } from "../common/time.js";
import { DATABASE, type Database } from "../db/database.module.js";
import { changeSets, type ChatMessageRow, chatMessages, jobs, plans, type ProjectChatRow, projectChats, projects } from "../db/schema.js";
import { PUBSUB, type PubSub } from "../realtime/pubsub.js";
import type { WorkspaceMembership } from "../workspaces/workspace-access.guard.js";
import { waitsForSlot } from "../jobs/job-scheduler.js";

/** Title of a new chat until the first message gives it one. */
export const NEW_CHAT_TITLE = "New chat";

/**
 * A project's separate chats besides the main chat: create, fork, rename, archive. Every chat has its own
 * history; the coordinator reads only a chat's own history (for a fork including the inherited part).
 */
@Injectable()
export class ChatsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(PUBSUB) private readonly pubsub: PubSub,
    private readonly chat: ChatService,
    private readonly knowledge: KnowledgeService,
  ) {}

  async list(membership: WorkspaceMembership, projectId: string, query: ListChatsQuery): Promise<ProjectChatListResponse> {
    await requireProject(this.db, membership.workspaceId, projectId);
    const rows = await this.db
      .select()
      .from(projectChats)
      .where(and(eq(projectChats.projectId, projectId), query.archived ? isNotNull(projectChats.archivedAt) : isNull(projectChats.archivedAt)))
      .orderBy(desc(projectChats.lastMessageAt), desc(projectChats.createdAt));
    return { chats: rows.map(toProjectChat) };
  }

  /**
   * What is going on in the chats of all projects of the workspace. A chat waits for a human ("attention") if a job asks
   * a question or needs a sign-in, a plan waits for approval, or a finished change set waits for a decision
   * (`Job.pendingDecision`); otherwise it is "working" as long as a job is open. `reasons` lists why, so that clients
   * can let people choose what counts as "waiting on you". `knowledgeReview` adds, per project, how many proposed
   * knowledge entries wait for a review (only projects whose setting `reviewCountsAsWaiting` is on).
   */
  async activity(workspaceId: string): Promise<ChatActivityResponse> {
    const workspaceProjects = this.db.select({ id: projects.id }).from(projects).where(eq(projects.workspaceId, workspaceId));
    const openJobs = await this.db
      .select({ projectId: jobs.projectId, chatId: jobs.chatId, status: jobs.status, resumeRequestId: jobs.resumeRequestId, waitingForLogin: jobs.waitingForLogin })
      .from(jobs)
      .where(and(inArray(jobs.projectId, workspaceProjects), inArray(jobs.status, [...ACTIVE_JOB_STATUSES]), isNull(jobs.closedAt)));
    const proposed = await this.db
      .select({ projectId: plans.projectId, chatId: jobs.chatId })
      .from(plans)
      .innerJoin(jobs, eq(jobs.id, plans.coordinatorJobId))
      .where(and(inArray(plans.projectId, workspaceProjects), eq(plans.status, "proposed"), isNull(jobs.closedAt)));
    const pending = pendingDecisionColumn();
    const decisions = await this.db
      .select({ projectId: jobs.projectId, chatId: jobs.chatId, decision: pending })
      .from(jobs)
      .innerJoin(changeSets, eq(changeSets.jobId, jobs.id))
      .where(
        and(
          inArray(jobs.projectId, workspaceProjects),
          eq(jobs.status, "succeeded"),
          isNull(jobs.closedAt),
          inArray(changeSets.status, ["open", "conflict"]),
          sql`${pending} is not null`,
        ),
      );
    const byChat = new Map<string, { projectId: string; chatId: string | null; reasons: Set<AttentionReason>; working: boolean }>();
    const entry = (projectId: string, chatId: string | null) => {
      const key = `${projectId}/${chatId ?? ""}`;
      let found = byChat.get(key);
      if (found === undefined) {
        found = { projectId, chatId, reasons: new Set(), working: false };
        byChat.set(key, found);
      }
      return found;
    };
    for (const job of openJobs) {
      const chat = entry(job.projectId, job.chatId);
      chat.working = true;
      if (job.status === "waiting_for_input" && !waitsForSlot(job)) {
        chat.reasons.add("question");
      }
      if (job.waitingForLogin !== null) {
        chat.reasons.add("login");
      }
    }
    for (const plan of proposed) {
      entry(plan.projectId, plan.chatId).reasons.add("plan");
    }
    for (const row of decisions) {
      const decision = toPendingDecision(row.decision);
      if (decision !== null) {
        entry(row.projectId, row.chatId).reasons.add(decision);
      }
    }
    const activity: ChatActivity[] = [...byChat.values()].map((chat) => {
      const reasons = AttentionReason.options.filter((reason) => chat.reasons.has(reason));
      return { projectId: chat.projectId, chatId: chat.chatId, state: reasons.length > 0 ? "attention" : "working", reasons, working: chat.working };
    });
    return { activity, knowledgeReview: await this.knowledge.reviewActivity(workspaceId) };
  }

  /** New, empty chat or fork of a chat from a message of its main channel (including inherited ones). */
  async create(membership: WorkspaceMembership, projectId: string, request: CreateChatRequest): Promise<ProjectChat> {
    await requireProject(this.db, membership.workspaceId, projectId);
    const fork = request.forkFrom === undefined ? undefined : await this.forkPoint(projectId, request.forkFrom.chatId, request.forkFrom.messageId);
    const [row] = await this.db
      .insert(projectChats)
      .values({
        projectId,
        title: request.title ?? (fork === undefined ? NEW_CHAT_TITLE : forkTitle(fork.message.body)),
        autoTitle: request.title === undefined,
        createdByUserId: membership.userId,
        forkedFromChatId: fork?.chatId ?? null,
        forkedFromMessageId: fork?.message.id ?? null,
        forkedFromSeq: fork?.message.seq ?? null,
      })
      .returning();
    if (row === undefined) {
      throw new Error("Chat not created.");
    }
    await this.changed(projectId);
    return toProjectChat(row);
  }

  async update(membership: WorkspaceMembership, projectId: string, chatId: string, request: UpdateChatRequest): Promise<ProjectChat> {
    await requireProject(this.db, membership.workspaceId, projectId);
    await this.chat.requireChat(projectId, chatId);
    const [row] = await this.db
      .update(projectChats)
      .set({
        ...(request.title === undefined ? {} : { title: request.title, autoTitle: false }),
        ...(request.archived === undefined ? {} : { archivedAt: request.archived ? new Date() : null }),
      })
      .where(and(eq(projectChats.id, chatId), eq(projectChats.projectId, projectId)))
      .returning();
    if (row === undefined) {
      throw new NotFoundException("Chat not found.");
    }
    await this.changed(projectId);
    return toProjectChat(row);
  }

  /**
   * Deletes a chat including messages and the jobs that came from it. While jobs are running or waiting there, this
   * is not possible. Forks of the chat keep the history that remains: afterwards they point to its origin. Only the
   * person who created the chat and owners/admins of the workspace may delete it, because others' jobs and plans go with it.
   */
  async remove(membership: WorkspaceMembership, projectId: string, chatId: string): Promise<void> {
    await requireProject(this.db, membership.workspaceId, projectId);
    const chat = await this.chat.requireChat(projectId, chatId);
    if (!mayDeleteChat(membership, chat)) {
      throw new ForbiddenException("Only the person who created this chat, and owners or admins, may delete it.");
    }
    await this.db.transaction(async (tx) => {
      const [active] = await tx
        .select({ number: jobs.number })
        .from(jobs)
        .where(and(eq(jobs.chatId, chatId), inArray(jobs.status, [...ACTIVE_JOB_STATUSES])))
        .limit(1);
      if (active !== undefined) {
        throw new ConflictException(`Job #${String(active.number)} is still running in the chat. Cancel it or wait until it is done.`);
      }
      const forks = await tx.select().from(projectChats).where(eq(projectChats.forkedFromChatId, chatId));
      for (const fork of forks) {
        // Only the history that the deleted chat itself had inherited remains.
        const keeps = chat.forkedFromSeq !== null && fork.forkedFromSeq !== null;
        await tx
          .update(projectChats)
          .set({
            forkedFromChatId: keeps ? chat.forkedFromChatId : null,
            forkedFromMessageId: keeps ? chat.forkedFromMessageId : null,
            forkedFromSeq: keeps && fork.forkedFromSeq !== null && chat.forkedFromSeq !== null ? Math.min(fork.forkedFromSeq, chat.forkedFromSeq) : null,
          })
          .where(eq(projectChats.id, fork.id));
      }
      // Messages first: with them go the jobs (via the thread root), plans and questions.
      await tx.delete(chatMessages).where(eq(chatMessages.chatId, chatId));
      await tx.delete(projectChats).where(eq(projectChats.id, chatId));
    });
    await this.changed(projectId);
  }

  /**
   * After a message in a separate chat: a human's first message gives a chat with the default title
   * its title. The list of chats changes either way (ordered by last message).
   */
  async afterMessage(projectId: string, message: ChatMessageRow): Promise<void> {
    if (message.chatId === null) {
      return;
    }
    if (message.kind === "human" && message.threadId === null) {
      await this.db
        .update(projectChats)
        .set({ title: titleFrom(message.body), autoTitle: false })
        .where(and(eq(projectChats.id, message.chatId), eq(projectChats.autoTitle, true)));
    }
    await this.changed(projectId);
  }

  /** Checks the message to fork from: visible in the main channel and in the history of the origin. */
  private async forkPoint(projectId: string, chatId: string | null, messageId: string): Promise<{ readonly chatId: string | null; readonly message: ChatMessageRow }> {
    if (chatId !== null) {
      await this.chat.requireChat(projectId, chatId);
    }
    const [message] = await this.db
      .select()
      .from(chatMessages)
      .where(and(eq(chatMessages.id, messageId), eq(chatMessages.projectId, projectId)))
      .limit(1);
    if (message === undefined) {
      throw new NotFoundException("Message not found.");
    }
    if (message.threadId !== null) {
      throw new ConflictException("Forking is only possible from a message in the chat, not in a job's thread.");
    }
    const history = await this.chat.historyOf(projectId, chatId);
    const visible = history.some((segment) => segment.chatId === message.chatId && (segment.maxSeq === null || message.seq <= segment.maxSeq));
    if (!visible) {
      throw new ConflictException("The message does not belong to this chat.");
    }
    return { chatId, message };
  }

  private async changed(projectId: string): Promise<void> {
    await this.pubsub.publish({ type: "chatsChanged", projectId });
  }
}

/** Delete a chat: whoever created it, as well as owners and admins of the workspace. */
export function mayDeleteChat(membership: Pick<WorkspaceMembership, "userId" | "role">, chat: Pick<ProjectChatRow, "createdByUserId">): boolean {
  return membership.role === "owner" || membership.role === "admin" || chat.createdByUserId === membership.userId;
}

function toProjectChat(row: ProjectChatRow): ProjectChat {
  return {
    id: row.id,
    projectId: row.projectId,
    title: row.title,
    createdByUserId: row.createdByUserId,
    forkedFrom: row.forkedFromSeq === null ? null : { chatId: row.forkedFromChatId, messageId: row.forkedFromMessageId },
    archived: row.archivedAt !== null,
    createdAt: toIso(row.createdAt),
    lastMessageAt: toIso(row.lastMessageAt),
  };
}

/** Title from a message's text: first line without leading mentions, shortened. */
export function titleFrom(body: string, maxLength = 48): string {
  const line = (body.split("\n").find((candidate) => candidate.trim() !== "") ?? "").replace(/^(\s*@[\w-]+[,:]?\s*)+/, "").trim();
  if (line === "") {
    return NEW_CHAT_TITLE;
  }
  const limit = Math.min(maxLength, CHAT_TITLE_MAX_LENGTH);
  return line.length <= limit ? line : `${line.slice(0, limit - 1).trimEnd()}…`;
}

function forkTitle(body: string): string {
  return titleFrom(`Fork: ${titleFrom(body, 40)}`, CHAT_TITLE_MAX_LENGTH);
}
