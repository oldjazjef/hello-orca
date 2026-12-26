import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException, StreamableFile } from "@nestjs/common";
import { type AnswerQuestionRequest, type ChatMessage, type ContextMentionCandidateListResponse, type ChatMessageListResponse, type ListMessagesQuery, type MentionCandidateListResponse, type PostMessageRequest, type ProjectFile, type QuestionOption, type ReviewAnswerRequest, type ReviewVerdict, reviewSummary, type ThreadImageListResponse } from "@orca/protocol";
import { and, eq } from "drizzle-orm";
import { AgentToolsService, type AnswerEffects, ambiguousAnswerText } from "../agent-tools/agent-tools.service.js";
import { BoardService } from "../board/board.service.js";
import { textWithFiles } from "../chat/attached-files.js";
import { markedImagePath, renderMarkedImage } from "../agent-tools/review-marks.js";
import { ChatService } from "../chat/chat.service.js";
import { MentionsService } from "../chat/mentions.service.js";
import { ChatsService } from "./chats.service.js";
import { ContextMentionsService } from "./context-mentions.service.js";
import { requireProject } from "../common/project-lookup.js";
import { DATABASE, type Database } from "../db/database.module.js";
import { FilesService } from "../files/files.service.js";
import { thumbnail } from "../files/thumbnail.js";
import { agentQuestions, type ChatMessageRow, jobs, users } from "../db/schema.js";
import { JobsService } from "../jobs/jobs.service.js";
import { JobScheduler } from "../jobs/job-scheduler.js";
import { KnowledgeProactivityService, type ProactiveMatch } from "../knowledge/knowledge-proactivity.service.js";
import { coordinatorAgentOf } from "../plans/coordinator.js";
import { PlansService } from "../plans/plans.service.js";
import type { WorkspaceMembership } from "../workspaces/workspace-access.guard.js";

/**
 * Chat messages from humans (FR-CHAT-01..03). A message in the main channel that mentions an agent or a team
 * creates a job (FR-CHAT-03); without any mention the coordinator answers it. The message becomes
 * the root of the job thread (FR-CHAT-04).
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
    private readonly contextMentions: ContextMentionsService,
    private readonly proactivity: KnowledgeProactivityService,
  ) {}

  async list(membership: WorkspaceMembership, projectId: string, query: ListMessagesQuery): Promise<ChatMessageListResponse> {
    return this.chat.list(membership.workspaceId, projectId, query);
  }

  async attachment(membership: WorkspaceMembership, projectId: string, attachmentId: string, width?: number): Promise<StreamableFile> {
    const row = await this.chat.attachment(membership.workspaceId, projectId, attachmentId);
    const preview = width === undefined ? undefined : thumbnail(row.data, row.mimeType, `attachment:${row.id}`, width);
    // encodeURIComponent leaves ' ( ) * alone; in the header parameter they must be encoded.
    const encoded = encodeURIComponent(row.fileName).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
    const body = preview ?? row.data;
    return new StreamableFile(body, { type: preview === undefined ? row.mimeType : "image/png", disposition: `inline; filename*=UTF-8''${encoded}`, length: body.length });
  }

  async threadImages(membership: WorkspaceMembership, projectId: string): Promise<ThreadImageListResponse> {
    return this.chat.threadImages(membership.workspaceId, projectId);
  }

  async candidates(membership: WorkspaceMembership, projectId: string): Promise<MentionCandidateListResponse> {
    await requireProject(this.db, membership.workspaceId, projectId);
    return { candidates: await this.mentions.candidates(membership.workspaceId, projectId) };
  }

  async contextCandidates(membership: WorkspaceMembership, projectId: string, withFiles: boolean): Promise<ContextMentionCandidateListResponse> {
    await requireProject(this.db, membership.workspaceId, projectId);
    return { candidates: await this.contextMentions.candidates(projectId, withFiles) };
  }

  /**
   * Stores the message. If it mentions an agent or a team in the main channel, a job is created in the same commit
   * (first mentioned agent or first agent of the mentioned team). More than one task per message is not
   * intended: the unique index on the thread root allows only one job; further mentions get a note.
   */
  async post(membership: WorkspaceMembership, projectId: string, request: PostMessageRequest): Promise<ChatMessage> {
    await requireProject(this.db, membership.workspaceId, projectId);
    // In a thread: `threadId` is the work's thread; `focusRootId` the root the human replied to (the thread itself, or a
    // sub-task in it, whose job the reply then addresses).
    const threadId = request.threadId === null ? null : await this.chat.requireThreadRoot(projectId, request.threadId);
    const focusRootId = request.threadId;
    if (threadId === null && request.chatId !== null) {
      const chat = await this.chat.requireChat(projectId, request.chatId);
      if (chat.archivedAt !== null) {
        throw new ConflictException("The chat is archived. Restore it first.");
      }
    }
    // In a thread the root's chat applies; in the main channel the chosen chat.
    const place = threadId === null ? { threadId: null, chatId: request.chatId } : { threadId };
    // Attached files are already in Files (uploaded beforehand); agents get their paths in the task or in the answer.
    const files = await this.files.requireFiles(projectId, request.fileIds);
    const board = await this.board.selectionContext(projectId, request.boardElementIds);
    const withBoard = request.boardElementIds.length === 0 ? request.body : `${request.body}\n\n${board.agentNote}`;
    // @ref:, @board:, @file: and @job: point to items of the project; the agent gets what they are and how to read them.
    const mentioned = await this.contextMentions.agentNote(projectId, request.body, (jobId) => this.jobs.view(jobId));
    const agentText = textWithFiles(mentioned === "" ? withBoard : `${withBoard}\n\n${mentioned}`, files);
    // Humans see in the chat that the task comes from the board; the list for the agent would only be in the way there.
    const body = request.boardElementIds.length === 0 ? request.body : `${request.body}\n\nContext from the board: ${board.summary}`;
    const resolved = await this.mentions.resolve(membership.workspaceId, projectId, request.body);
    // Knowledge that fits the request: goes to the coordinator (all levels but `off`) and, as a card, into the chat under the request.
    const proactive = request.threadId === null ? await this.matchKnowledge(membership.workspaceId, projectId, request.body) : undefined;
    const primary = request.threadId === null ? resolved.targets[0] : undefined;
    const extraTargets = request.threadId === null ? resolved.targets.slice(1) : [];

    // A reply in the thread answers an open question of the agent (FR-MCP-03); the display name is needed for that.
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
      const routed =
        threadId === null || focusRootId === null ? undefined : await this.agentTools.answerOpenQuestion(tx, { projectId, threadId, focusRootId, answer: message, authorName: author ?? null, answerText: agentText });
      const notes: ChatMessageRow[] = [];
      if (routed !== undefined && "ambiguous" in routed && threadId !== null) {
        // Several jobs wait here and the reply names none of them: ask instead of guessing (and start nothing else).
        notes.push(await this.chat.insert(tx, { projectId, threadId, kind: "system", body: ambiguousAnswerText(routed.ambiguous) }));
        return { message, job: undefined, notes, answer: undefined };
      }
      const answer: AnswerEffects | undefined = routed === undefined || "ambiguous" in routed ? undefined : routed;
      // If a reply in a job's thread mentions a team or an agent (and does not answer an open question), it is
      // a follow-up task: it continues the job's branch and ends up in the same pull request.
      const threadTarget = request.threadId !== null && answer === undefined ? resolved.targets[0] : undefined;
      const followUp =
        threadTarget === undefined || focusRootId === null
          ? undefined
          : await this.jobs.createFollowUp(tx, { projectId, threadRootId: focusRootId, message, target: threadTarget, createdByUserId: membership.userId, instruction: agentText });
      if (followUp !== undefined) {
        notes.push(...followUp.notes);
      }
      // A reply without a mention (or only to the coordinator) in the thread of a job that is not running would go nowhere:
      // a finished job continues, otherwise the coordinator answers there.
      const toCoordinatorOnly = threadTarget?.kind === "agent" && threadTarget.agent.coordinator && resolved.targets.length === 1;
      const threadReply =
        threadId !== null && focusRootId !== null && answer === undefined && followUp === undefined && (resolved.mentions.length === 0 || toCoordinatorOnly)
          ? await this.jobs.createThreadReply(tx, { projectId, threadRootId: threadId, focusRootId, message, createdByUserId: membership.userId })
          : undefined;
      if (threadReply !== undefined) {
        notes.push(...threadReply.notes);
      }
      // A mention of the coordinator creates a coordinator job (FR-KOOR-02); otherwise an ordinary task.
      // A message in the main channel without any mention also goes to the coordinator: otherwise it would stay without any
      // answer. Whoever mentions only humans is talking to them; then no job is created.
      const coordinatorTarget = primary?.kind === "agent" && primary.agent.coordinator ? primary : undefined;
      const toCoordinatorByDefault = request.threadId === null && resolved.mentions.length === 0 && (await coordinatorAgentOf(tx, projectId)) !== undefined;
      const job =
        coordinatorTarget !== undefined || toCoordinatorByDefault
          ? await this.plans.createCoordinatorJob(tx, { projectId, message, createdByUserId: membership.userId, instruction: `${agentText}${this.proactivity.coordinatorNote(proactive, projectId)}` })
          : primary === undefined
            ? undefined
            : await this.jobs.createFromMention(tx, { projectId, message, target: primary, createdByUserId: membership.userId, instruction: agentText });
      if (primary !== undefined && job === undefined) {
        notes.push(await this.chat.insert(tx, { projectId, threadId: null, chatId: request.chatId, kind: "system", body: `Team without agents: no task created for the mention ${primary.team.handle}.` }));
      }
      for (const extra of extraTargets) {
        const handle = extra.kind === "agent" ? extra.agent.handle : extra.team.handle;
        notes.push(await this.chat.insert(tx, { projectId, threadId: message.id, kind: "system", body: `Only one task is created per message; @${handle} was not assigned.` }));
      }
      return { message, job: job ?? followUp?.job ?? threadReply?.job, notes, answer };
    });

    await this.chat.announce([result.message, ...result.notes]);
    if (result.message.chatId !== null) {
      await this.chats.afterMessage(projectId, result.message);
    }
    if (result.answer !== undefined) {
      await this.agentTools.announceAnswer(result.answer);
      await this.scheduler.schedule(projectId);
    }
    if (result.job?.coordinator === true && proactive !== undefined) {
      // The card goes in before the coordinator starts, so that it stands under the request.
      await this.proactivity.post(membership.workspaceId, { projectId, threadId: result.message.id, stage: "request", inChat: { chatId: result.message.chatId } }, request.body, proactive);
    }
    if (result.job !== undefined) {
      await this.jobs.announce(projectId, result.job.id);
      await this.scheduler.schedule(projectId);
    }
    const stored = await this.chat.get(result.message.id);
    if (stored === undefined) {
      throw new NotFoundException("Message not found.");
    }
    return stored;
  }

  /** The knowledge that fits a request; a failure never keeps the message from being posted. */
  private async matchKnowledge(workspaceId: string, projectId: string, text: string): Promise<ProactiveMatch | undefined> {
    try {
      return await this.proactivity.match(workspaceId, projectId, text);
    } catch {
      return undefined;
    }
  }

  /**
   * Answers a question via its card, in the main chat or in the thread: an option, free text, or both. The answer
   * then appears as a message in the job's thread; both cards show it. If the question has already been answered or
   * closed (e.g. simultaneously in the other place), the result is 409 and nothing is stored.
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
      throw new NotFoundException("Question not found.");
    }
    if (row.question.answeredAt !== null) {
      throw new ConflictException(`${row.question.answeredByName ?? "Someone"} has already answered this question.`);
    }
    if (row.question.closedAt !== null) {
      throw new ConflictException("This question is closed: the job is no longer waiting for an answer.");
    }
    const option = request.choice === null ? undefined : row.question.options[request.choice];
    if (request.choice !== null && option === undefined) {
      throw new BadRequestException("This option does not exist.");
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
        verdicts: null,
      });
      if (answer === undefined) {
        // Answered in the other place at the same time, or the job ended: store nothing.
        throw new ConflictException("This question has meanwhile been answered or closed.");
      }
      return { message, answer };
    });
    await this.chat.announce([result.message]);
    await this.agentTools.announceAnswer(result.answer);
    await this.scheduler.schedule(projectId);
    const stored = await this.chat.get(result.message.id);
    if (stored === undefined) {
      throw new NotFoundException("Message not found.");
    }
    return stored;
  }

  /**
   * Answers an image review via its card: one verdict (approved/rejected, comment, marks) per image and an optional
   * overall comment. Like `answerQuestion`: the summary appears in the job's thread, 409 if already answered or closed.
   */
  async answerReview(membership: WorkspaceMembership, projectId: string, questionId: string, request: ReviewAnswerRequest): Promise<ChatMessage> {
    await requireProject(this.db, membership.workspaceId, projectId);
    const [row] = await this.db
      .select({ question: agentQuestions, threadId: jobs.threadRootMessageId, jobNumber: jobs.number })
      .from(agentQuestions)
      .innerJoin(jobs, eq(jobs.id, agentQuestions.jobId))
      .where(and(eq(agentQuestions.id, questionId), eq(jobs.projectId, projectId)))
      .limit(1);
    if (row === undefined) {
      throw new NotFoundException("Review not found.");
    }
    if (row.question.review === null) {
      throw new BadRequestException("This question is not an image review.");
    }
    if (row.question.answeredAt !== null) {
      throw new ConflictException(`${row.question.answeredByName ?? "Someone"} has already reviewed these images.`);
    }
    if (row.question.closedAt !== null) {
      throw new ConflictException("This review is closed: the job is no longer waiting for it.");
    }
    if (request.verdicts.length !== row.question.review.images.length) {
      throw new BadRequestException(`Please give one verdict for each of the ${String(row.question.review.images.length)} images.`);
    }
    const author = (await this.displayNameOf(membership.userId)) ?? null;
    const comment = request.comment === "" ? null : request.comment;
    const images = row.question.review.images;
    const marked = await this.markedCopies(projectId, membership.userId, row.jobNumber, images, request.verdicts);
    const result = await this.db.transaction(async (tx) => {
      const message = await this.chat.insert(tx, {
        projectId,
        threadId: row.threadId,
        kind: "human",
        authorUserId: membership.userId,
        body: reviewSummary(request.verdicts, request.comment, { jobNumber: row.jobNumber, paths: images.map((image) => image.path) }),
      });
      const answer = await this.agentTools.answerQuestion(tx, questionId, {
        answer: message,
        authorName: author,
        agentText: "",
        choice: null,
        text: comment,
        verdicts: request.verdicts,
        marked,
      });
      if (answer === undefined) {
        throw new ConflictException("This review has meanwhile been answered or closed.");
      }
      return { message, answer };
    });
    await this.chat.announce([result.message]);
    await this.agentTools.announceAnswer(result.answer);
    await this.scheduler.schedule(projectId);
    const stored = await this.chat.get(result.message.id);
    if (stored === undefined) {
      throw new NotFoundException("Message not found.");
    }
    return stored;
  }

  /**
   * For each reviewed image with marks: a copy with the marks drawn in, stored in Files, so that the agent sees exactly
   * what is meant. A copy that cannot be made is left out (the agent still gets the positions in words).
   */
  private async markedCopies(projectId: string, userId: string, jobNumber: number, images: readonly ProjectFile[], verdicts: readonly ReviewVerdict[]): Promise<(string | undefined)[]> {
    const paths: (string | undefined)[] = [];
    for (const [index, image] of images.entries()) {
      const marks = verdicts[index]?.marks ?? [];
      if (marks.length === 0) {
        paths.push(undefined);
        continue;
      }
      try {
        const bytes = await this.files.readBytes(projectId, image.id);
        const png = bytes === undefined ? undefined : renderMarkedImage(bytes, image.mimeType, marks);
        paths.push(png === undefined ? undefined : (await this.files.writeBytes(projectId, markedImagePath(jobNumber, image.path, index), png, { kind: "user", userId })).path);
      } catch {
        paths.push(undefined);
      }
    }
    return paths;
  }

  private async displayNameOf(userId: string): Promise<string | undefined> {
    const [row] = await this.db.select({ name: users.displayName }).from(users).where(eq(users.id, userId)).limit(1);
    return row?.name;
  }
}

/** Text of the answer message in the thread, as humans read it. */
export function answerBody(option: QuestionOption | undefined, text: string | null): string {
  if (option === undefined) {
    return text ?? "";
  }
  return text === null ? `Chosen: **${option.label}**` : `Chosen: **${option.label}**\n\n${text}`;
}

/** Text of the answer for the agent: the chosen option with number and description, plus the free text. */
export function answerForAgent(option: QuestionOption | undefined, choice: number | null, text: string | null): string {
  if (option === undefined || choice === null) {
    return text ?? "";
  }
  const chosen = `Chosen: option ${String(choice + 1)} "${option.label}"${option.description === "" ? "" : ` (${option.description})`}`;
  return text === null ? chosen : `${chosen}\nAdded in writing: ${text}`;
}
