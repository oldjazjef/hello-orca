import { ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import type { ChatActivity, ChatActivityResponse, ChatActivityState, CreateChatRequest, ListChatsQuery, ProjectChat, ProjectChatListResponse, UpdateChatRequest } from "@orca/protocol";
import { ACTIVE_JOB_STATUSES, CHAT_TITLE_MAX_LENGTH } from "@orca/protocol";
import { and, desc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { ChatService } from "../chat/chat.service.js";
import { requireProject } from "../common/project-lookup.js";
import { toIso } from "../common/time.js";
import { DATABASE, type Database } from "../db/database.module.js";
import { type ChatMessageRow, chatMessages, jobs, plans, type ProjectChatRow, projectChats, projects } from "../db/schema.js";
import { PUBSUB, type PubSub } from "../realtime/pubsub.js";
import type { WorkspaceMembership } from "../workspaces/workspace-access.guard.js";

/** Titel eines neuen Chats, bis die erste Nachricht ihm einen gibt. */
export const NEW_CHAT_TITLE = "Neuer Chat";

/**
 * Eigene Chats eines Projekts neben dem Hauptchat: anlegen, forken, umbenennen, archivieren. Jeder Chat hat seinen
 * eigenen Verlauf; der Koordinator liest in einem Chat nur dessen Verlauf (bei einem Fork samt übernommenem Teil).
 */
@Injectable()
export class ChatsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(PUBSUB) private readonly pubsub: PubSub,
    private readonly chat: ChatService,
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
   * Was in den Chats aller Projekte des Workspaces los ist: «attention», wenn ein Job auf eine Antwort oder eine
   * Anmeldung wartet oder ein Plan auf Freigabe; sonst «working», solange ein Job offen ist.
   */
  async activity(workspaceId: string): Promise<ChatActivityResponse> {
    const workspaceProjects = this.db.select({ id: projects.id }).from(projects).where(eq(projects.workspaceId, workspaceId));
    const openJobs = await this.db
      .select({ projectId: jobs.projectId, chatId: jobs.chatId, status: jobs.status, waitingForLogin: jobs.waitingForLogin })
      .from(jobs)
      .where(and(inArray(jobs.projectId, workspaceProjects), inArray(jobs.status, [...ACTIVE_JOB_STATUSES]), isNull(jobs.closedAt)));
    const proposed = await this.db
      .select({ projectId: plans.projectId, chatId: jobs.chatId })
      .from(plans)
      .innerJoin(jobs, eq(jobs.id, plans.coordinatorJobId))
      .where(and(inArray(plans.projectId, workspaceProjects), eq(plans.status, "proposed"), isNull(jobs.closedAt)));
    const byChat = new Map<string, ChatActivity>();
    const note = (projectId: string, chatId: string | null, state: ChatActivityState): void => {
      const key = `${projectId}/${chatId ?? ""}`;
      if (byChat.get(key)?.state !== "attention") {
        byChat.set(key, { projectId, chatId, state });
      }
    };
    for (const job of openJobs) {
      note(job.projectId, job.chatId, job.status === "waiting_for_input" || job.waitingForLogin !== null ? "attention" : "working");
    }
    for (const plan of proposed) {
      note(plan.projectId, plan.chatId, "attention");
    }
    return { activity: [...byChat.values()] };
  }

  /** Neuer, leerer Chat oder Fork eines Chats ab einer Nachricht seines Hauptkanals (einschliesslich übernommener). */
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
      throw new Error("Chat nicht angelegt.");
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
      throw new NotFoundException("Chat nicht gefunden.");
    }
    await this.changed(projectId);
    return toProjectChat(row);
  }

  /**
   * Löscht einen Chat samt Nachrichten und den Jobs, die aus ihm kamen. Solange dort Jobs laufen oder warten, geht das
   * nicht. Forks des Chats behalten den Verlauf, der übrig bleibt: Sie zeigen danach auf seinen Ursprung. Löschen
   * dürfen nur, wer den Chat angelegt hat, und Owner/Admins des Workspaces, weil Jobs und Pläne anderer mitgehen.
   */
  async remove(membership: WorkspaceMembership, projectId: string, chatId: string): Promise<void> {
    await requireProject(this.db, membership.workspaceId, projectId);
    const chat = await this.chat.requireChat(projectId, chatId);
    if (!mayDeleteChat(membership, chat)) {
      throw new ForbiddenException("Diesen Chat dürfen nur die Person, die ihn angelegt hat, und Owner oder Admins löschen.");
    }
    await this.db.transaction(async (tx) => {
      const [active] = await tx
        .select({ number: jobs.number })
        .from(jobs)
        .where(and(eq(jobs.chatId, chatId), inArray(jobs.status, [...ACTIVE_JOB_STATUSES])))
        .limit(1);
      if (active !== undefined) {
        throw new ConflictException(`Im Chat läuft noch Job #${String(active.number)}. Brich ihn ab oder warte, bis er fertig ist.`);
      }
      const forks = await tx.select().from(projectChats).where(eq(projectChats.forkedFromChatId, chatId));
      for (const fork of forks) {
        // Übrig bleibt nur der Verlauf, den der gelöschte Chat selbst übernommen hatte.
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
      // Nachrichten zuerst: mit ihnen gehen die Jobs (über die Thread-Wurzel), Pläne und Fragen.
      await tx.delete(chatMessages).where(eq(chatMessages.chatId, chatId));
      await tx.delete(projectChats).where(eq(projectChats.id, chatId));
    });
    await this.changed(projectId);
  }

  /**
   * Nach einer Nachricht in einem eigenen Chat: Die erste Nachricht eines Menschen gibt einem Chat mit vorgegebenem
   * Titel seinen Titel. Die Liste der Chats ändert sich so oder so (Reihenfolge nach letzter Nachricht).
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

  /** Prüft die Nachricht, ab der geforkt wird: im Hauptkanal und im Verlauf des Ursprungs sichtbar. */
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
      throw new NotFoundException("Nachricht nicht gefunden.");
    }
    if (message.threadId !== null) {
      throw new ConflictException("Forken geht nur ab einer Nachricht im Chat, nicht im Thread eines Jobs.");
    }
    const history = await this.chat.historyOf(projectId, chatId);
    const visible = history.some((segment) => segment.chatId === message.chatId && (segment.maxSeq === null || message.seq <= segment.maxSeq));
    if (!visible) {
      throw new ConflictException("Die Nachricht gehört nicht zu diesem Chat.");
    }
    return { chatId, message };
  }

  private async changed(projectId: string): Promise<void> {
    await this.pubsub.publish({ type: "chatsChanged", projectId });
  }
}

/** Chat löschen: wer ihn angelegt hat, sowie Owner und Admins des Workspaces. */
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

/** Titel aus dem Text einer Nachricht: erste Zeile ohne Erwähnungen am Anfang, gekürzt. */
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
