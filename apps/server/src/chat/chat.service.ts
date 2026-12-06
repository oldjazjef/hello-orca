import { Inject, Injectable, NotFoundException } from "@nestjs/common";
import { type ChatMessage, type ChatMessageKind, type ChatMessageListResponse, type ListMessagesQuery, type Mention } from "@orca/protocol";
import { and, desc, eq, isNull, lt, or } from "drizzle-orm";
import { requireProject } from "../common/project-lookup.js";
import { toIso } from "../common/time.js";
import { DATABASE, type Database, type Transaction } from "../db/database.module.js";
import { type ChatMessageRow, chatMessages, projectAgents, users } from "../db/schema.js";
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
        threadId: message.threadId,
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

  /** Speichert und meldet eine einzelne Nachricht (z. B. Status- und Systemnachrichten). */
  async post(message: NewChatMessage): Promise<ChatMessageRow> {
    const row = await this.insert(this.db, message);
    await this.announce([row]);
    return row;
  }

  async get(messageId: string): Promise<ChatMessage | undefined> {
    const [row] = await this.select().where(eq(chatMessages.id, messageId)).limit(1);
    return row === undefined ? undefined : toChatMessage(row);
  }

  /**
   * Hauptkanal (ohne `threadId`) oder Thread eines Jobs. Cursor-Paginierung über die fortlaufende `seq`:
   * die neueste Seite zuerst, `before` holt ältere Nachrichten.
   */
  async list(workspaceId: string, projectId: string, query: ListMessagesQuery): Promise<ChatMessageListResponse> {
    await requireProject(this.db, workspaceId, projectId);
    if (query.threadId !== undefined) {
      const [root] = await this.db
        .select({ id: chatMessages.id })
        .from(chatMessages)
        .where(and(eq(chatMessages.id, query.threadId), eq(chatMessages.projectId, projectId), isNull(chatMessages.threadId)))
        .limit(1);
      if (root === undefined) {
        throw new NotFoundException("Thread nicht gefunden.");
      }
    }
    // Im Thread gehört die Wurzelnachricht selbst dazu (sie ist die auslösende Nachricht des Jobs).
    const scope = query.threadId === undefined ? isNull(chatMessages.threadId) : or(eq(chatMessages.threadId, query.threadId), eq(chatMessages.id, query.threadId));
    const rows = await this.select()
      .where(
        and(
          eq(chatMessages.projectId, projectId),
          scope,
          query.before === undefined ? undefined : lt(chatMessages.seq, Number(query.before)),
        ),
      )
      .orderBy(desc(chatMessages.seq))
      .limit(query.limit + 1);
    const page = rows.slice(0, query.limit);
    const oldest = page.at(-1);
    return {
      messages: page.reverse().map(toChatMessage),
      nextCursor: rows.length > query.limit && oldest !== undefined ? String(oldest.message.seq) : null,
    };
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

  private select() {
    return this.db
      .select({ message: chatMessages, userName: users.displayName, agentName: projectAgents.name })
      .from(chatMessages)
      .leftJoin(users, eq(users.id, chatMessages.authorUserId))
      .leftJoin(projectAgents, eq(projectAgents.id, chatMessages.authorAgentId));
  }
}

function toChatMessage(row: { message: ChatMessageRow; userName: string | null; agentName: string | null }): ChatMessage {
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
    createdAt: toIso(message.createdAt),
  };
}
