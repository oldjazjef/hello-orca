import { Inject, Injectable, NotFoundException } from "@nestjs/common";
import { CHAT_UPLOAD_PREFIX, type ChatAttachment, type ChatFile, type ChatMessage, type ChatMessageKind, type ChatMessageListResponse, type ChatQuestion, type ListMessagesQuery, type Mention, type ProjectFile, type QuestionStatus, THREAD_IMAGES_LIMIT, type ThreadImage, type ThreadImageListResponse } from "@orca/protocol";
import { and, desc, eq, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { requireProject } from "../common/project-lookup.js";
import { toIso } from "../common/time.js";
import { DATABASE, type Database, type Transaction } from "../db/database.module.js";
import { type AgentQuestionRow, agentQuestions, type ChatMessageRow, chatMessages, jobs, type MessageAttachmentRow, messageAttachments, messageFiles, plans, projectAgents, users } from "../db/schema.js";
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

/** Was eine Seite Nachrichten auswählt: Hauptkanal oder Thread, optional nur Erwähnungen eines Agents (FR-MCP-05). */
export interface MessageScope {
  readonly projectId: string;
  /** `null` = Hauptkanal; sonst die Thread-Wurzel. */
  readonly threadId: string | null;
  readonly mentionsAgentId?: string | undefined;
}

export interface MessagePageQuery {
  readonly before?: string | undefined;
  readonly limit: number;
}

/** Nachrichten des Projekt-Chats (FR-CHAT-01..04): speichern, laden, paginieren und Ereignisse senden. */
@Injectable()
export class ChatService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(PUBSUB) private readonly pubsub: PubSub,
  ) {}

  /** Speichert eine Nachricht; in einer Transaktion aufrufbar. Das Ereignis folgt mit `announce` nach dem Commit. */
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
      throw new Error("Nachricht nicht gespeichert.");
    }
    return row;
  }

  /** Meldet neue Nachrichten allen Replikas (und damit den abonnierten Browsern). */
  async announce(rows: readonly Pick<ChatMessageRow, "id" | "projectId">[]): Promise<void> {
    for (const row of rows) {
      await this.pubsub.publish({ type: "messageCreated", projectId: row.projectId, messageId: row.id });
    }
  }

  /** Meldet eine geänderte Nachricht (z. B. eine beantwortete Frage) allen Replikas. */
  async announceUpdated(rows: readonly Pick<ChatMessageRow, "id" | "projectId">[]): Promise<void> {
    for (const row of rows) {
      await this.pubsub.publish({ type: "messageUpdated", projectId: row.projectId, messageId: row.id });
    }
  }

  /** Speichert und meldet eine einzelne Nachricht (z. B. Status- und Systemnachrichten). */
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
   * Hauptkanal (ohne `threadId`) oder Thread eines Jobs. Cursor-Paginierung über die fortlaufende `seq`:
   * die neueste Seite zuerst, `before` holt ältere Nachrichten.
   */
  async list(workspaceId: string, projectId: string, query: ListMessagesQuery): Promise<ChatMessageListResponse> {
    await requireProject(this.db, workspaceId, projectId);
    if (query.threadId !== undefined) {
      await this.requireThreadRoot(projectId, query.threadId);
    }
    return this.page({ projectId, threadId: query.threadId ?? null }, { before: query.before, limit: query.limit });
  }

  /**
   * Eine Seite Nachrichten eines Projekts, ohne Prüfung der Berechtigung (der Aufrufer prüft sie). Die neueste Seite
   * zuerst gelesen, aufsteigend geliefert; `nextCursor` holt die davor liegenden Nachrichten.
   */
  async page(scope: MessageScope, query: MessagePageQuery): Promise<ChatMessageListResponse> {
    // Im Thread gehört die Wurzelnachricht selbst dazu (sie ist die auslösende Nachricht des Jobs).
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
   * Die neuesten Bilder aus Job-Threads des Projekts (ohne Bytes), aufsteigend nach Zeit. Der Hauptkanal zeigt sie als
   * Vorschau an der Job-Karte, damit Ergebnisse wie generierte Bilder nicht nur im Thread zu finden sind.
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

  /** Ein Bild samt Bytes; 404, wenn es nicht zu einer Nachricht dieses Projekts gehört. */
  async attachment(workspaceId: string, projectId: string, attachmentId: string): Promise<MessageAttachmentRow> {
    await requireProject(this.db, workspaceId, projectId);
    const [row] = await this.db
      .select({ attachment: messageAttachments })
      .from(messageAttachments)
      .innerJoin(chatMessages, eq(chatMessages.id, messageAttachments.messageId))
      .where(and(eq(messageAttachments.id, attachmentId), eq(chatMessages.projectId, projectId)))
      .limit(1);
    if (row === undefined) {
      throw new NotFoundException("Bild nicht gefunden.");
    }
    return row.attachment;
  }

  /** Thread-Wurzel prüfen: eine Hauptkanal-Nachricht dieses Projekts. */
  async requireThreadRoot(projectId: string, threadId: string): Promise<void> {
    const [root] = await this.db
      .select({ id: chatMessages.id })
      .from(chatMessages)
      .where(and(eq(chatMessages.id, threadId), eq(chatMessages.projectId, projectId), isNull(chatMessages.threadId)))
      .limit(1);
    if (root === undefined) {
      throw new NotFoundException("Thread nicht gefunden.");
    }
  }

  /** Hängt Dateien der Ablage an eine Nachricht (in der Transaktion, die sie speichert); Reihenfolge wie übergeben. */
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

  /** Angehängte Dateien je Nachricht, in der Reihenfolge beim Senden. */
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

  /** Metadaten der Bilder (ohne Bytes) je Nachricht; eine eigene Abfrage, damit kein Join die Zeilen vervielfacht. */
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
      .select({ message: chatMessages, userName: users.displayName, agentName: projectAgents.name, question: agentQuestions, questionThreadId: jobs.threadRootMessageId, planId: plans.id })
      .from(chatMessages)
      .leftJoin(users, eq(users.id, chatMessages.authorUserId))
      .leftJoin(projectAgents, eq(projectAgents.id, chatMessages.authorAgentId))
      // Eine Frage steht im Thread (`message_id`) und als Kopie im Hauptchat (`main_message_id`); beide zeigen denselben Stand.
      .leftJoin(agentQuestions, or(eq(agentQuestions.messageId, chatMessages.id), eq(agentQuestions.mainMessageId, chatMessages.id)))
      .leftJoin(jobs, eq(jobs.id, agentQuestions.jobId))
      .leftJoin(plans, or(eq(plans.messageId, chatMessages.id), eq(plans.pointerMessageId, chatMessages.id)));
  }
}

/** Anzeigename einer angehängten Datei: der letzte Pfadteil, bei Chat-Uploads ohne die vorangestellte Kurz-ID. */
export function displayNameOf(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return path.startsWith(`${CHAT_UPLOAD_PREFIX}/`) ? name.replace(/^[0-9a-f]{8}-/, "") : name;
}

/**
 * Der Zustand einer Frage aus ihrer Zeile: beantwortet, geschlossen oder offen, mit Optionen und Antwort. `messageId` ist
 * die Nachricht, an der die Frage gezeigt wird: die Kopie im Hauptchat trägt `mirror`.
 */
export function questionStateOf(
  row: Pick<AgentQuestionRow, "id" | "messageId" | "answeredAt" | "closedAt" | "answeredMessageId" | "options" | "recommended" | "answerChoice" | "answerText" | "answeredByName">,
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
  };
}

function toChatMessage(
  row: { message: ChatMessageRow; userName: string | null; agentName: string | null; question: AgentQuestionRow | null; questionThreadId: string | null; planId: string | null },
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
    question: row.question === null ? null : questionStateOf(row.question, message.id, row.questionThreadId),
    planId: row.planId,
    attachments,
    files,
    createdAt: toIso(message.createdAt),
  };
}

/**
 * Threads haben eine Ebene: Ist das Ziel selbst eine Antwort in einem Thread (z. B. die Wurzel eines Koordinator-Laufs,
 * der im Thread eines Jobs antwortet), landet die Nachricht im Thread dieser Antwort.
 */
async function threadRootOf(executor: Database | Transaction, threadId: string | null): Promise<string | null> {
  if (threadId === null) {
    return null;
  }
  const [parent] = await executor.select({ threadId: chatMessages.threadId }).from(chatMessages).where(eq(chatMessages.id, threadId)).limit(1);
  return parent?.threadId ?? threadId;
}
