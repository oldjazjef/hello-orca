import { Inject, Injectable, NotFoundException } from "@nestjs/common";
import { CHAT_UPLOAD_PREFIX, type ChatAttachment, type ChatFile, type ChatMessage, type ChatMessageKind, type ChatMessageListResponse, type ChatQuestion, type ListMessagesQuery, type Mention, type ProjectFile, type QuestionStatus, THREAD_IMAGES_LIMIT, type ThreadImage, type ThreadImageListResponse } from "@orca/protocol";
import { and, desc, eq, inArray, isNotNull, isNull, lt, lte, or, type SQL, sql } from "drizzle-orm";
import { requireProject } from "../common/project-lookup.js";
import { toIso } from "../common/time.js";
import { DATABASE, type Database, type Transaction } from "../db/database.module.js";
import { type AgentQuestionRow, agentQuestions, type ChatMessageRow, chatMessages, jobs, type KnowledgeHintRow, knowledgeHints, type MessageAttachmentRow, messageAttachments, messageFiles, plans, projectAgents, type ProjectChatRow, projectChats, users } from "../db/schema.js";
import { toHint } from "../knowledge/knowledge-hint.js";
import { PUBSUB, type PubSub } from "../realtime/pubsub.js";

interface NewChatMessageBase {
  readonly projectId: string;
  readonly kind: ChatMessageKind;
  readonly authorUserId?: string | undefined;
  readonly authorAgentId?: string | undefined;
  readonly body: string;
  readonly mentions?: readonly Mention[] | undefined;
  readonly jobId?: string | undefined;
}

/**
 * A new message: in the thread (the chat follows from the root) or in a chat's main channel. In the main channel
 * the chat must be named (`null` = main chat) so that notices land where the task came from.
 */
export type NewChatMessage = NewChatMessageBase & ({ readonly threadId: string; readonly chatId?: undefined } | { readonly threadId: null; readonly chatId: string | null });

/** What a page of messages selects: main channel or thread, optionally only mentions of an agent (FR-MCP-05). */
export type MessageScope = {
  readonly projectId: string;
  readonly mentionsAgentId?: string | undefined;
} & (
  | { /** The thread root. */ readonly threadId: string }
  | { /** Main channel of a chat (`chatId` `null` = main chat); a fork includes the inherited history. */ readonly threadId: null; readonly chatId: string | null }
);

/** A section of a chat's history: messages of the chat `chatId` up to and including `maxSeq`. */
interface HistorySegment {
  readonly chatId: string | null;
  readonly maxSeq: number | null;
}

export interface MessagePageQuery {
  readonly before?: string | undefined;
  readonly limit: number;
}

/** Messages of the project chat (FR-CHAT-01..04): store, load, paginate and send events. */
@Injectable()
export class ChatService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(PUBSUB) private readonly pubsub: PubSub,
  ) {}

  /** Stores a message; callable in a transaction. The event follows with `announce` after the commit. */
  async insert(executor: Database | Transaction, message: NewChatMessage): Promise<ChatMessageRow> {
    const place = message.threadId === null ? { threadId: null, chatId: message.chatId } : await threadPlaceOf(executor, message.threadId);
    const [row] = await executor
      .insert(chatMessages)
      .values({
        projectId: message.projectId,
        threadId: place.threadId,
        chatId: place.chatId,
        kind: message.kind,
        authorUserId: message.authorUserId ?? null,
        authorAgentId: message.authorAgentId ?? null,
        body: message.body,
        mentions: [...(message.mentions ?? [])],
        jobId: message.jobId ?? null,
      })
      .returning();
    if (row === undefined) {
      throw new Error("Message not stored.");
    }
    if (row.chatId !== null) {
      await executor.update(projectChats).set({ lastMessageAt: row.createdAt }).where(eq(projectChats.id, row.chatId));
    }
    return row;
  }

  /** Announces new messages to all replicas (and thus to the subscribed browsers). */
  async announce(rows: readonly Pick<ChatMessageRow, "id" | "projectId">[]): Promise<void> {
    for (const row of rows) {
      await this.pubsub.publish({ type: "messageCreated", projectId: row.projectId, messageId: row.id });
    }
  }

  /** Announces a changed message (e.g. an answered question) to all replicas. */
  async announceUpdated(rows: readonly Pick<ChatMessageRow, "id" | "projectId">[]): Promise<void> {
    for (const row of rows) {
      await this.pubsub.publish({ type: "messageUpdated", projectId: row.projectId, messageId: row.id });
    }
  }

  /** Stores and announces a single message (e.g. status and system messages). */
  async post(message: NewChatMessage): Promise<ChatMessageRow> {
    const row = await this.insert(this.db, message);
    await this.announce([row]);
    return row;
  }

  async get(messageId: string): Promise<ChatMessage | undefined> {
    const [row] = await this.select().where(eq(chatMessages.id, messageId)).limit(1);
    if (row === undefined) {
      return undefined;
    }
    const attachments = await this.attachmentsOf([row.message.id]);
    const files = await this.filesOf([row.message.id]);
    return toChatMessage(row, attachments.get(row.message.id) ?? [], files.get(row.message.id) ?? []);
  }

  /**
   * Main channel (without `threadId`) or a job's thread. Cursor pagination over the running `seq`:
   * the newest page first, `before` fetches older messages.
   */
  async list(workspaceId: string, projectId: string, query: ListMessagesQuery): Promise<ChatMessageListResponse> {
    await requireProject(this.db, workspaceId, projectId);
    if (query.threadId !== undefined) {
      const threadId = await this.requireThreadRoot(projectId, query.threadId);
      return this.page({ projectId, threadId }, { before: query.before, limit: query.limit });
    }
    if (query.chatId !== undefined) {
      await this.requireChat(projectId, query.chatId);
    }
    return this.page({ projectId, threadId: null, chatId: query.chatId ?? null }, { before: query.before, limit: query.limit });
  }

  /**
   * A page of messages of a project, without a permission check (the caller checks it). The newest page is
   * read first, delivered ascending; `nextCursor` fetches the messages before it.
   */
  async page(scope: MessageScope, query: MessagePageQuery): Promise<ChatMessageListResponse> {
    // In a thread the root message itself belongs to it (it is the job's triggering message).
    const threadScope =
      scope.threadId === null
        ? and(isNull(chatMessages.threadId), historyCondition(await this.historyOf(scope.projectId, scope.chatId)))
        : or(eq(chatMessages.threadId, scope.threadId), eq(chatMessages.id, scope.threadId));
    const mentionScope =
      scope.mentionsAgentId === undefined
        ? undefined
        : sql`${chatMessages.mentions} @> ${JSON.stringify([{ kind: "agent", id: scope.mentionsAgentId }])}::jsonb`;
    const rows = await this.select()
      .where(
        and(
          eq(chatMessages.projectId, scope.projectId),
          threadScope,
          mentionScope,
          query.before === undefined ? undefined : lt(chatMessages.seq, Number(query.before)),
        ),
      )
      .orderBy(desc(chatMessages.seq))
      .limit(query.limit + 1);
    const page = rows.slice(0, query.limit);
    const oldest = page.at(-1);
    const ids = page.map((row) => row.message.id);
    const attachments = await this.attachmentsOf(ids);
    const files = await this.filesOf(ids);
    return {
      messages: page.reverse().map((row) => toChatMessage(row, attachments.get(row.message.id) ?? [], files.get(row.message.id) ?? [])),
      nextCursor: rows.length > query.limit && oldest !== undefined ? String(oldest.message.seq) : null,
    };
  }

  /**
   * The newest images from the project's job threads (without bytes), ascending by time. The main channel shows them as a
   * preview on the job card so that results like generated images are not only found in the thread.
   */
  async threadImages(workspaceId: string, projectId: string): Promise<ThreadImageListResponse> {
    await requireProject(this.db, workspaceId, projectId);
    const rows = await this.db
      .select({
        threadId: chatMessages.threadId,
        messageId: messageAttachments.messageId,
        id: messageAttachments.id,
        mimeType: messageAttachments.mimeType,
        fileName: messageAttachments.fileName,
        sizeBytes: messageAttachments.sizeBytes,
      })
      .from(messageAttachments)
      .innerJoin(chatMessages, eq(chatMessages.id, messageAttachments.messageId))
      .where(and(eq(chatMessages.projectId, projectId), isNotNull(chatMessages.threadId)))
      .orderBy(desc(chatMessages.seq), desc(messageAttachments.createdAt), desc(messageAttachments.id))
      .limit(THREAD_IMAGES_LIMIT);
    const images: ThreadImage[] = [];
    for (const { threadId, messageId, ...attachment } of rows.reverse()) {
      if (threadId !== null) {
        images.push({ threadId, messageId, attachment });
      }
    }
    return { images };
  }

  /** An image with its bytes; 404 if it does not belong to a message of this project. */
  async attachment(workspaceId: string, projectId: string, attachmentId: string): Promise<MessageAttachmentRow> {
    await requireProject(this.db, workspaceId, projectId);
    const [row] = await this.db
      .select({ attachment: messageAttachments })
      .from(messageAttachments)
      .innerJoin(chatMessages, eq(chatMessages.id, messageAttachments.messageId))
      .where(and(eq(messageAttachments.id, attachmentId), eq(chatMessages.projectId, projectId)))
      .limit(1);
    if (row === undefined) {
      throw new NotFoundException("Image not found.");
    }
    return row.attachment;
  }

  /** Check a separate chat: it belongs to this project (archived is allowed, it stays readable). */
  async requireChat(projectId: string, chatId: string): Promise<ProjectChatRow> {
    const [chat] = await this.db
      .select()
      .from(projectChats)
      .where(and(eq(projectChats.id, chatId), eq(projectChats.projectId, projectId)))
      .limit(1);
    if (chat === undefined) {
      throw new NotFoundException("Chat not found.");
    }
    return chat;
  }

  /**
   * A chat's history as sections: the chat itself, for a fork also its origin up to the forked message, that
   * origin's origin up to its own, and so on. A cycle (must not occur) breaks the chain.
   */
  async historyOf(projectId: string, chatId: string | null): Promise<HistorySegment[]> {
    const segments: HistorySegment[] = [{ chatId, maxSeq: null }];
    const seen = new Set<string>();
    let current = chatId;
    let limit: number | null = null;
    while (current !== null && !seen.has(current)) {
      seen.add(current);
      const [chat] = await this.db
        .select({ forkedFromChatId: projectChats.forkedFromChatId, forkedFromSeq: projectChats.forkedFromSeq })
        .from(projectChats)
        .where(and(eq(projectChats.id, current), eq(projectChats.projectId, projectId)))
        .limit(1);
      if (chat?.forkedFromSeq == null) {
        break;
      }
      limit = limit === null ? chat.forkedFromSeq : Math.min(limit, chat.forkedFromSeq);
      segments.push({ chatId: chat.forkedFromChatId, maxSeq: limit });
      current = chat.forkedFromChatId;
    }
    return segments;
  }

  /**
   * Check the thread root: a main channel message of this project, or the root of a sub-task (a job whose root message
   * is in a thread). Returns the thread the messages live in: for a sub-task the thread of its work.
   */
  async requireThreadRoot(projectId: string, threadId: string): Promise<string> {
    const [root] = await this.db
      .select({ id: chatMessages.id, threadId: chatMessages.threadId, jobRoot: jobs.id })
      .from(chatMessages)
      .leftJoin(jobs, eq(jobs.threadRootMessageId, chatMessages.id))
      .where(and(eq(chatMessages.id, threadId), eq(chatMessages.projectId, projectId)))
      .limit(1);
    if (root === undefined || (root.threadId !== null && root.jobRoot === null)) {
      throw new NotFoundException("Thread not found.");
    }
    return root.threadId ?? root.id;
  }

  /** Attaches files from Files to a message (in the transaction that stores it); order as passed. */
  async insertFiles(executor: Database | Transaction, messageId: string, files: readonly ProjectFile[]): Promise<void> {
    if (files.length === 0) {
      return;
    }
    await executor.insert(messageFiles).values(
      files.map((file, position) => ({
        messageId,
        fileId: file.id,
        position,
        path: file.path,
        fileName: displayNameOf(file.path),
        mimeType: file.mimeType,
        sizeBytes: file.sizeBytes,
      })),
    );
  }

  /** Attached files per message, in the order they were sent. */
  async filesOf(messageIds: readonly string[]): Promise<Map<string, ChatFile[]>> {
    const byMessage = new Map<string, ChatFile[]>();
    if (messageIds.length === 0) {
      return byMessage;
    }
    const rows = await this.db
      .select({
        messageId: messageFiles.messageId,
        fileId: messageFiles.fileId,
        path: messageFiles.path,
        fileName: messageFiles.fileName,
        mimeType: messageFiles.mimeType,
        sizeBytes: messageFiles.sizeBytes,
      })
      .from(messageFiles)
      .where(inArray(messageFiles.messageId, [...messageIds]))
      .orderBy(messageFiles.messageId, messageFiles.position);
    for (const { messageId, ...file } of rows) {
      byMessage.set(messageId, [...(byMessage.get(messageId) ?? []), file]);
    }
    return byMessage;
  }

  /** Metadata of the images (without bytes) per message; a separate query so that no join multiplies the rows. */
  private async attachmentsOf(messageIds: readonly string[]): Promise<Map<string, ChatAttachment[]>> {
    const byMessage = new Map<string, ChatAttachment[]>();
    if (messageIds.length === 0) {
      return byMessage;
    }
    const rows = await this.db
      .select({
        id: messageAttachments.id,
        messageId: messageAttachments.messageId,
        mimeType: messageAttachments.mimeType,
        fileName: messageAttachments.fileName,
        sizeBytes: messageAttachments.sizeBytes,
      })
      .from(messageAttachments)
      .where(inArray(messageAttachments.messageId, [...messageIds]))
      .orderBy(messageAttachments.createdAt, messageAttachments.id);
    for (const { messageId, ...attachment } of rows) {
      byMessage.set(messageId, [...(byMessage.get(messageId) ?? []), attachment]);
    }
    return byMessage;
  }

  private select() {
    return this.db
      .select({ message: chatMessages, userName: users.displayName, agentName: projectAgents.name, question: agentQuestions, questionThreadId: jobs.threadRootMessageId, planId: plans.id, hint: knowledgeHints })
      .from(chatMessages)
      .leftJoin(users, eq(users.id, chatMessages.authorUserId))
      .leftJoin(projectAgents, eq(projectAgents.id, chatMessages.authorAgentId))
      // A question appears in the thread (`message_id`) and as a copy in the main chat (`main_message_id`); both show the same state.
      .leftJoin(agentQuestions, or(eq(agentQuestions.messageId, chatMessages.id), eq(agentQuestions.mainMessageId, chatMessages.id)))
      .leftJoin(jobs, eq(jobs.id, agentQuestions.jobId))
      .leftJoin(plans, or(eq(plans.messageId, chatMessages.id), eq(plans.pointerMessageId, chatMessages.id)))
      .leftJoin(knowledgeHints, eq(knowledgeHints.messageId, chatMessages.id));
  }
}

/** Display name of an attached file: the last path part, for chat uploads without the leading short ID. */
export function displayNameOf(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return path.startsWith(`${CHAT_UPLOAD_PREFIX}/`) ? name.replace(/^[0-9a-f]{8}-/, "") : name;
}

/**
 * The state of a question from its row: answered, closed or open, with options and answer. `messageId` is
 * the message the question is shown on: the copy in the main chat carries `mirror`.
 */
export function questionStateOf(
  row: Pick<AgentQuestionRow, "id" | "messageId" | "answeredAt" | "closedAt" | "answeredMessageId" | "options" | "recommended" | "answerChoice" | "answerText" | "answeredByName" | "review" | "reviewVerdicts">,
  messageId: string,
  threadId: string | null,
): ChatQuestion {
  const status: QuestionStatus = row.answeredAt !== null ? "answered" : row.closedAt !== null ? "closed" : "pending";
  return {
    id: row.id,
    status,
    answerMessageId: row.answeredMessageId,
    options: row.options,
    recommended: row.recommended,
    choice: row.answerChoice,
    answerText: row.answerText,
    answeredBy: row.answeredByName,
    threadId,
    mirror: row.messageId !== messageId,
    review: row.review === null ? null : { ...row.review, verdicts: row.reviewVerdicts },
  };
}

function toChatMessage(
  row: { message: ChatMessageRow; userName: string | null; agentName: string | null; question: AgentQuestionRow | null; questionThreadId: string | null; planId: string | null; hint: KnowledgeHintRow | null },
  attachments: ChatAttachment[],
  files: ChatFile[],
): ChatMessage {
  const { message } = row;
  return {
    id: message.id,
    projectId: message.projectId,
    threadId: message.threadId,
    chatId: message.chatId,
    kind: message.kind,
    authorUserId: message.authorUserId,
    authorName: row.userName ?? row.agentName,
    authorAgentId: message.authorAgentId,
    body: message.body,
    mentions: message.mentions,
    jobId: message.jobId,
    question: row.question === null ? null : questionStateOf(row.question, message.id, row.questionThreadId),
    planId: row.planId,
    knowledgeHint: row.hint === null ? null : toHint(row.hint),
    attachments,
    files,
    createdAt: toIso(message.createdAt),
  };
}

/**
 * Threads have one level: if the target is itself a reply in a thread (e.g. the root of a coordinator run
 * that answers in a job's thread), the message lands in that reply's thread.
 */
async function threadPlaceOf(executor: Database | Transaction, threadId: string): Promise<{ readonly threadId: string; readonly chatId: string | null }> {
  const [parent] = await executor.select({ threadId: chatMessages.threadId, chatId: chatMessages.chatId }).from(chatMessages).where(eq(chatMessages.id, threadId)).limit(1);
  return { threadId: parent?.threadId ?? threadId, chatId: parent?.chatId ?? null };
}

/** Condition for the messages of a history: per section the chat (or main chat) and at most `maxSeq`. */
function historyCondition(segments: readonly HistorySegment[]): SQL {
  const parts = segments.map((segment) =>
    and(segment.chatId === null ? isNull(chatMessages.chatId) : eq(chatMessages.chatId, segment.chatId), segment.maxSeq === null ? undefined : lte(chatMessages.seq, segment.maxSeq)),
  );
  return or(...parts) ?? sql`false`;
}
