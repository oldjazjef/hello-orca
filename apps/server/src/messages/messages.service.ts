import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException, StreamableFile } from "@nestjs/common";
import type { AnswerQuestionRequest, ChatMessage, ChatMessageListResponse, ListMessagesQuery, MentionCandidateListResponse, PostMessageRequest, QuestionOption, ThreadImageListResponse } from "@orca/protocol";
import { and, eq } from "drizzle-orm";
import { AgentToolsService, type AnswerEffects } from "../agent-tools/agent-tools.service.js";
import { BoardService } from "../board/board.service.js";
import { textWithFiles } from "../chat/attached-files.js";
import { ChatService } from "../chat/chat.service.js";
import { MentionsService } from "../chat/mentions.service.js";
import { ChatsService } from "./chats.service.js";
import { requireProject } from "../common/project-lookup.js";
import { DATABASE, type Database } from "../db/database.module.js";
import { FilesService } from "../files/files.service.js";
import { agentQuestions, type ChatMessageRow, jobs, users } from "../db/schema.js";
import { JobsService } from "../jobs/jobs.service.js";
import { JobScheduler } from "../jobs/job-scheduler.js";
import { coordinatorAgentOf } from "../plans/coordinator.js";
import { PlansService } from "../plans/plans.service.js";
import type { WorkspaceMembership } from "../workspaces/workspace-access.guard.js";

/**
 * Chat-Nachrichten von Menschen (FR-CHAT-01..03). Eine Nachricht im Hauptkanal, die einen Agent oder ein Team
 * erwähnt, legt einen Job an (FR-CHAT-03); ohne jede Erwähnung beantwortet sie der Koordinator. Die Nachricht wird
 * Wurzel des Job-Threads (FR-CHAT-04).
 */
@Injectable()
export class MessagesService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly chat: ChatService,
    private readonly mentions: MentionsService,
    private readonly jobs: JobsService,
    private readonly scheduler: JobScheduler,
    private readonly agentTools: AgentToolsService,
    private readonly plans: PlansService,
    private readonly files: FilesService,
    private readonly board: BoardService,
    private readonly chats: ChatsService,
  ) {}

  async list(membership: WorkspaceMembership, projectId: string, query: ListMessagesQuery): Promise<ChatMessageListResponse> {
    return this.chat.list(membership.workspaceId, projectId, query);
  }

  async attachment(membership: WorkspaceMembership, projectId: string, attachmentId: string): Promise<StreamableFile> {
    const row = await this.chat.attachment(membership.workspaceId, projectId, attachmentId);
    // encodeURIComponent lässt ' ( ) * stehen; im Header-Parameter müssen sie kodiert sein.
    const encoded = encodeURIComponent(row.fileName).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
    return new StreamableFile(row.data, { type: row.mimeType, disposition: `inline; filename*=UTF-8''${encoded}`, length: row.sizeBytes });
  }

  async threadImages(membership: WorkspaceMembership, projectId: string): Promise<ThreadImageListResponse> {
    return this.chat.threadImages(membership.workspaceId, projectId);
  }

  async candidates(membership: WorkspaceMembership, projectId: string): Promise<MentionCandidateListResponse> {
    await requireProject(this.db, membership.workspaceId, projectId);
    return { candidates: await this.mentions.candidates(membership.workspaceId, projectId) };
  }

  /**
   * Speichert die Nachricht. Erwähnt sie im Hauptkanal einen Agent oder ein Team, entsteht im selben Commit ein Job
   * (erster erwähnter Agent bzw. erster Agent des erwähnten Teams). Mehr als ein Auftrag pro Nachricht ist nicht
   * vorgesehen: der Unique-Index auf der Thread-Wurzel erlaubt nur einen Job; weitere Erwähnungen bekommen einen Hinweis.
   */
  async post(membership: WorkspaceMembership, projectId: string, request: PostMessageRequest): Promise<ChatMessage> {
    await requireProject(this.db, membership.workspaceId, projectId);
    if (request.threadId !== null) {
      await this.chat.requireThreadRoot(projectId, request.threadId);
    } else if (request.chatId !== null) {
      const chat = await this.chat.requireChat(projectId, request.chatId);
      if (chat.archivedAt !== null) {
        throw new ConflictException("Der Chat ist archiviert. Hol ihn zuerst zurück.");
      }
    }
    // Im Thread gilt der Chat der Wurzel; im Hauptkanal der gewählte Chat.
    const place = request.threadId === null ? { threadId: null, chatId: request.chatId } : { threadId: request.threadId };
    // Angehängte Dateien liegen schon in der Ablage (Upload vorher); Agents bekommen ihre Pfade im Auftrag bzw. in der Antwort.
    const files = await this.files.requireFiles(projectId, request.fileIds);
    const board = await this.board.selectionContext(projectId, request.boardElementIds);
    const withBoard = request.boardElementIds.length === 0 ? request.body : `${request.body}\n\n${board.agentNote}`;
    const agentText = textWithFiles(withBoard, files);
    // Menschen sehen im Chat, dass der Auftrag vom Board kommt; die Liste für den Agent stünde dort nur im Weg.
    const body = request.boardElementIds.length === 0 ? request.body : `${request.body}\n\nKontext vom Board: ${board.summary}`;
    const resolved = await this.mentions.resolve(membership.workspaceId, projectId, request.body);
    const primary = request.threadId === null ? resolved.targets[0] : undefined;
    const extraTargets = request.threadId === null ? resolved.targets.slice(1) : [];

    // Eine Antwort im Thread beantwortet eine offene Frage des Agents (FR-MCP-03); dazu wird der Anzeigename gebraucht.
    const author = request.threadId === null ? undefined : await this.displayNameOf(membership.userId);
    const result = await this.db.transaction(async (tx) => {
      const message = await this.chat.insert(tx, {
        projectId,
        ...place,
        kind: "human",
        authorUserId: membership.userId,
        body,
        mentions: resolved.mentions,
      });
      await this.chat.insertFiles(tx, message.id, files);
      const answer: AnswerEffects | undefined =
        request.threadId === null ? undefined : await this.agentTools.answerOpenQuestion(tx, { projectId, threadId: request.threadId, answer: message, authorName: author ?? null, answerText: agentText });
      const notes: ChatMessageRow[] = [];
      // Erwähnt eine Antwort im Thread eines Jobs ein Team oder einen Agent (und beantwortet keine offene Frage), ist sie
      // ein Folgeauftrag: Er setzt den Branch des Jobs fort und landet im selben Pull Request.
      const threadTarget = request.threadId !== null && answer === undefined ? resolved.targets[0] : undefined;
      const followUp =
        threadTarget === undefined || request.threadId === null
          ? undefined
          : await this.jobs.createFollowUp(tx, { projectId, threadRootId: request.threadId, message, target: threadTarget, createdByUserId: membership.userId, instruction: agentText });
      if (followUp !== undefined) {
        notes.push(...followUp.notes);
      }
      // Eine Antwort ohne Erwähnung im Thread eines Jobs, der nicht läuft, ginge ins Leere: Der Koordinator antwortet dort.
      const threadReply =
        request.threadId !== null && answer === undefined && followUp === undefined && resolved.mentions.length === 0
          ? await this.jobs.createThreadReply(tx, { projectId, threadRootId: request.threadId, message, createdByUserId: membership.userId })
          : undefined;
      if (threadReply !== undefined) {
        notes.push(...threadReply.notes);
      }
      // Eine Erwähnung des Koordinators legt einen Koordinator-Job an (FR-KOOR-02); sonst ein gewöhnlicher Auftrag.
      // Eine Nachricht im Hauptkanal ganz ohne Erwähnung geht ebenfalls an den Koordinator: sonst bliebe sie ohne jede
      // Antwort. Wer nur Menschen erwähnt, spricht mit ihnen; dann entsteht kein Job.
      const coordinatorTarget = primary?.kind === "agent" && primary.agent.coordinator ? primary : undefined;
      const toCoordinatorByDefault = request.threadId === null && resolved.mentions.length === 0 && (await coordinatorAgentOf(tx, projectId)) !== undefined;
      const job =
        coordinatorTarget !== undefined || toCoordinatorByDefault
          ? await this.plans.createCoordinatorJob(tx, { projectId, message, createdByUserId: membership.userId, instruction: agentText })
          : primary === undefined
            ? undefined
            : await this.jobs.createFromMention(tx, { projectId, message, target: primary, createdByUserId: membership.userId, instruction: agentText });
      if (primary !== undefined && job === undefined) {
        notes.push(await this.chat.insert(tx, { projectId, threadId: null, chatId: request.chatId, kind: "system", body: `Team ohne Agents: kein Auftrag für die Erwähnung ${primary.team.handle} angelegt.` }));
      }
      for (const extra of extraTargets) {
        const handle = extra.kind === "agent" ? extra.agent.handle : extra.team.handle;
        notes.push(await this.chat.insert(tx, { projectId, threadId: message.id, kind: "system", body: `Pro Nachricht wird nur ein Auftrag erstellt; @${handle} wurde nicht beauftragt.` }));
      }
      return { message, job: job ?? followUp?.job ?? threadReply?.job, notes, answer };
    });

    await this.chat.announce([result.message, ...result.notes]);
    if (result.message.chatId !== null) {
      await this.chats.afterMessage(projectId, result.message);
    }
    if (result.answer !== undefined) {
      await this.agentTools.announceAnswer(result.answer);
    }
    if (result.job !== undefined) {
      await this.jobs.announce(projectId, result.job.id);
      await this.scheduler.schedule(projectId);
    }
    const stored = await this.chat.get(result.message.id);
    if (stored === undefined) {
      throw new NotFoundException("Nachricht nicht gefunden.");
    }
    return stored;
  }

  /**
   * Beantwortet eine Frage über ihre Karte, im Hauptchat oder im Thread: eine Option, freier Text oder beides. Die Antwort
   * steht danach als Nachricht im Thread des Jobs; beide Karten zeigen sie. Ist die Frage schon beantwortet oder
   * geschlossen (z. B. gleichzeitig an der anderen Stelle), gibt es 409 und nichts wird gespeichert.
   */
  async answerQuestion(membership: WorkspaceMembership, projectId: string, questionId: string, request: AnswerQuestionRequest): Promise<ChatMessage> {
    await requireProject(this.db, membership.workspaceId, projectId);
    const [row] = await this.db
      .select({ question: agentQuestions, threadId: jobs.threadRootMessageId })
      .from(agentQuestions)
      .innerJoin(jobs, eq(jobs.id, agentQuestions.jobId))
      .where(and(eq(agentQuestions.id, questionId), eq(jobs.projectId, projectId)))
      .limit(1);
    if (row === undefined) {
      throw new NotFoundException("Frage nicht gefunden.");
    }
    if (row.question.answeredAt !== null) {
      throw new ConflictException(`Diese Frage hat ${row.question.answeredByName ?? "jemand"} schon beantwortet.`);
    }
    if (row.question.closedAt !== null) {
      throw new ConflictException("Diese Frage ist geschlossen: Der Job wartet nicht mehr auf eine Antwort.");
    }
    const option = request.choice === null ? undefined : row.question.options[request.choice];
    if (request.choice !== null && option === undefined) {
      throw new BadRequestException("Diese Option gibt es nicht.");
    }
    const author = (await this.displayNameOf(membership.userId)) ?? null;
    const text = request.text === "" ? null : request.text;
    const result = await this.db.transaction(async (tx) => {
      const message = await this.chat.insert(tx, {
        projectId,
        threadId: row.threadId,
        kind: "human",
        authorUserId: membership.userId,
        body: answerBody(option, text),
      });
      const answer = await this.agentTools.answerQuestion(tx, questionId, {
        answer: message,
        authorName: author,
        agentText: answerForAgent(option, request.choice, text),
        choice: request.choice,
        text,
      });
      if (answer === undefined) {
        // Gleichzeitig an der anderen Stelle beantwortet oder der Job endete: nichts speichern.
        throw new ConflictException("Diese Frage wurde inzwischen beantwortet oder geschlossen.");
      }
      return { message, answer };
    });
    await this.chat.announce([result.message]);
    await this.agentTools.announceAnswer(result.answer);
    const stored = await this.chat.get(result.message.id);
    if (stored === undefined) {
      throw new NotFoundException("Nachricht nicht gefunden.");
    }
    return stored;
  }

  private async displayNameOf(userId: string): Promise<string | undefined> {
    const [row] = await this.db.select({ name: users.displayName }).from(users).where(eq(users.id, userId)).limit(1);
    return row?.name;
  }
}

/** Text der Antwort-Nachricht im Thread, wie Menschen sie lesen. */
export function answerBody(option: QuestionOption | undefined, text: string | null): string {
  if (option === undefined) {
    return text ?? "";
  }
  return text === null ? `Gewählt: **${option.label}**` : `Gewählt: **${option.label}**\n\n${text}`;
}

/** Text der Antwort für den Agent: die gewählte Option mit Nummer und Beschreibung, dazu der freie Text. */
export function answerForAgent(option: QuestionOption | undefined, choice: number | null, text: string | null): string {
  if (option === undefined || choice === null) {
    return text ?? "";
  }
  const chosen = `Gewählt: Option ${String(choice + 1)} «${option.label}»${option.description === "" ? "" : ` (${option.description})`}`;
  return text === null ? chosen : `${chosen}\nDazu geschrieben: ${text}`;
}
