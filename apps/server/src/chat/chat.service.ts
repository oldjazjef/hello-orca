import { Inject, Injectable, NotFoundException } from "@nestjs/common";
import { CHAT_UPLOAD_PREFIX, type ChatAttachment, type ChatFile, type ChatMessage, type ChatMessageKind, type ChatMessageListResponse, type ChatQuestion, type ListMessagesQuery, type Mention, type ProjectFile, type QuestionStatus, THREAD_IMAGES_LIMIT, type ThreadImage, type ThreadImageListResponse } from "@orca/protocol";
import { and, desc, eq, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { requireProject } from "../common/project-lookup.js";
import { toIso } from "../common/time.js";
import { DATABASE, type Database, type Transaction } from "../db/database.module.js";
import { type AgentQuestionRow, agentQuestions, type ChatMessageRow, chatMessages, type MessageAttachmentRow, messageAttachments, messageFiles, plans, projectAgents, users } from "../db/schema.js";
import { PUBSUB, type PubSub } from "../realtime/pubsub.js";

export interface NewChatMessage {
  readonly projectId: string;
  readonly threadId: string | null;
  readonly kind: ChatMessageKind;
  readonly authorUserId?: string | undefined;
  readonly authorAgentId?: string | undefined;
  readonly body: string;
  readonly mentions?: readonly Mention[] | undefined;
  readonly jobId?: string | undefined;
}

/** What a page of messages selects: main channel or thread, optionally only mentions of an agent (FR-MCP-05). */
export interface MessageScope {
  readonly projectId: string;
  /** `null` = main channel; otherwise the thread root. */
  readonly threadId: string | null;
  readonly mentionsAgentId?: string | undefined;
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
    const [row] = await executor
      .insert(chatMessages)
      .values({
        projectId: message.projectId,
        threadId: await threadRootOf(executor, message.threadId),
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
      await this.requireThreadRoot(projectId, query.threadId);
    }
    return this.page({ projectId, threadId: query.threadId ?? null }, { before: query.before, limit: query.limit });
  }

  /**
   * A page of messages of a project, without a permission check (the caller checks it). The newest page is
   * read first, delivered ascending; `nextCursor` fetches the messages before it.
   */
  async page(scope: MessageScope, query: MessagePageQuery): Promise<ChatMessageListResponse> {
    // In a thread the root message itself belongs to it (it is the job's triggering message).
    const threadScope = scope.threadId === null ? isNull(chatMessages.threadId) : or(eq(chatMessages.threadId, scope.threadId), eq(chatMessages.id, scope.threadId));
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

  /** Check the thread root: a main channel message of this project. */
  async requireThreadRoot(projectId: string, threadId: string): Promise<void> {
    const [root] = await this.db
      .select({ id: chatMessages.id })
      .from(chatMessages)
      .where(and(eq(chatMessages.id, threadId), eq(chatMessages.projectId, projectId), isNull(chatMessages.threadId)))
      .limit(1);
    if (root === undefined) {
      throw new NotFoundException("Thread not found.");
    }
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
      .select({ message: chatMessages, userName: users.displayName, agentName: projectAgents.name, question: agentQuestions, planId: plans.id })
      .from(chatMessages)
      .leftJoin(users, eq(users.id, chatMessages.authorUserId))
      .leftJoin(projectAgents, eq(projectAgents.id, chatMessages.authorAgentId))
      .leftJoin(agentQuestions, eq(agentQuestions.messageId, chatMessages.id))
      .leftJoin(plans, or(eq(plans.messageId, chatMessages.id), eq(plans.pointerMessageId, chatMessages.id)));
  }
}

/** Display name of an attached file: the last path part, for chat uploads without the leading short ID. */
export function displayNameOf(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return path.startsWith(`${CHAT_UPLOAD_PREFIX}/`) ? name.replace(/^[0-9a-f]{8}-/, "") : name;
}

/** The state of a question from its row: answered, closed or open. */
export function questionStateOf(row: Pick<AgentQuestionRow, "answeredAt" | "closedAt" | "answeredMessageId">): ChatQuestion {
  const status: QuestionStatus = row.answeredAt !== null ? "answered" : row.closedAt !== null ? "closed" : "pending";
  return { status, answerMessageId: row.answeredMessageId };
}

function toChatMessage(
  row: { message: ChatMessageRow; userName: string | null; agentName: string | null; question: AgentQuestionRow | null; planId: string | null },
  attachments: ChatAttachment[],
  files: ChatFile[],
): ChatMessage {
  const { message } = row;
  return {
    id: message.id,
    projectId: message.projectId,
    threadId: message.threadId,
    kind: message.kind,
    authorUserId: message.authorUserId,
    authorName: row.userName ?? row.agentName,
    authorAgentId: message.authorAgentId,
    body: message.body,
    mentions: message.mentions,
    jobId: message.jobId,
    question: row.question === null ? null : questionStateOf(row.question),
    planId: row.planId,
    attachments,
    files,
    createdAt: toIso(message.createdAt),
  };
}

/**
 * Threads have one level: if the target is itself a reply in a thread (e.g. the root of a coordinator run
 * that answers in a job's thread), the message lands in that reply's thread.
 */
async function threadRootOf(executor: Database | Transaction, threadId: string | null): Promise<string | null> {
  if (threadId === null) {
    return null;
  }
  const [parent] = await executor.select({ threadId: chatMessages.threadId }).from(chatMessages).where(eq(chatMessages.id, threadId)).limit(1);
  return parent?.threadId ?? threadId;
}
