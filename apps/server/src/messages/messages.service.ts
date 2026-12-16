import { Inject, Injectable, NotFoundException, StreamableFile } from "@nestjs/common";
import type { ChatMessage, ChatMessageListResponse, ListMessagesQuery, MentionCandidateListResponse, PostMessageRequest, ThreadImageListResponse } from "@orca/protocol";
import { eq } from "drizzle-orm";
import { AgentToolsService, type AnswerEffects } from "../agent-tools/agent-tools.service.js";
import { BoardService } from "../board/board.service.js";
import { textWithFiles } from "../chat/attached-files.js";
import { ChatService } from "../chat/chat.service.js";
import { MentionsService } from "../chat/mentions.service.js";
import { requireProject } from "../common/project-lookup.js";
import { DATABASE, type Database } from "../db/database.module.js";
import { FilesService } from "../files/files.service.js";
import { type ChatMessageRow, users } from "../db/schema.js";
import { JobsService } from "../jobs/jobs.service.js";
import { JobScheduler } from "../jobs/job-scheduler.js";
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
  ) {}

  async list(membership: WorkspaceMembership, projectId: string, query: ListMessagesQuery): Promise<ChatMessageListResponse> {
    return this.chat.list(membership.workspaceId, projectId, query);
  }

  async attachment(membership: WorkspaceMembership, projectId: string, attachmentId: string): Promise<StreamableFile> {
    const row = await this.chat.attachment(membership.workspaceId, projectId, attachmentId);
    // encodeURIComponent leaves ' ( ) * alone; in the header parameter they must be encoded.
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
   * Stores the message. If it mentions an agent or a team in the main channel, a job is created in the same commit
   * (first mentioned agent or first agent of the mentioned team). More than one task per message is not
   * intended: the unique index on the thread root allows only one job; further mentions get a note.
   */
  async post(membership: WorkspaceMembership, projectId: string, request: PostMessageRequest): Promise<ChatMessage> {
    await requireProject(this.db, membership.workspaceId, projectId);
    if (request.threadId !== null) {
      await this.chat.requireThreadRoot(projectId, request.threadId);
    }
    // Attached files are already in Files (uploaded beforehand); agents get their paths in the task or in the answer.
    const files = await this.files.requireFiles(projectId, request.fileIds);
    const board = await this.board.selectionContext(projectId, request.boardElementIds);
    const withBoard = request.boardElementIds.length === 0 ? request.body : `${request.body}\n\n${board.agentNote}`;
    const agentText = textWithFiles(withBoard, files);
    // Humans see in the chat that the task comes from the board; the list for the agent would only be in the way there.
    const body = request.boardElementIds.length === 0 ? request.body : `${request.body}\n\nContext from the board: ${board.summary}`;
    const resolved = await this.mentions.resolve(membership.workspaceId, projectId, request.body);
    const primary = request.threadId === null ? resolved.targets[0] : undefined;
    const extraTargets = request.threadId === null ? resolved.targets.slice(1) : [];

    // A reply in the thread answers an open question of the agent (FR-MCP-03); the display name is needed for that.
    const author = request.threadId === null ? undefined : await this.displayNameOf(membership.userId);
    const result = await this.db.transaction(async (tx) => {
      const message = await this.chat.insert(tx, {
        projectId,
        threadId: request.threadId,
        kind: "human",
        authorUserId: membership.userId,
        body,
        mentions: resolved.mentions,
      });
      await this.chat.insertFiles(tx, message.id, files);
      const answer: AnswerEffects | undefined =
        request.threadId === null ? undefined : await this.agentTools.answerOpenQuestion(tx, { projectId, threadId: request.threadId, answer: message, authorName: author ?? null, answerText: agentText });
      const notes: ChatMessageRow[] = [];
      // If a reply in a job's thread mentions a team or an agent (and does not answer an open question), it is
      // a follow-up task: it continues the job's branch and ends up in the same pull request.
      const threadTarget = request.threadId !== null && answer === undefined ? resolved.targets[0] : undefined;
      const followUp =
        threadTarget === undefined || request.threadId === null
          ? undefined
          : await this.jobs.createFollowUp(tx, { projectId, threadRootId: request.threadId, message, target: threadTarget, createdByUserId: membership.userId, instruction: agentText });
      if (followUp !== undefined) {
        notes.push(...followUp.notes);
      }
      // A reply without a mention in the thread of a job that is not running would go nowhere: the coordinator answers there.
      const threadReply =
        request.threadId !== null && answer === undefined && followUp === undefined && resolved.mentions.length === 0
          ? await this.jobs.createThreadReply(tx, { projectId, threadRootId: request.threadId, message, createdByUserId: membership.userId })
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
          ? await this.plans.createCoordinatorJob(tx, { projectId, message, createdByUserId: membership.userId, instruction: agentText })
          : primary === undefined
            ? undefined
            : await this.jobs.createFromMention(tx, { projectId, message, target: primary, createdByUserId: membership.userId, instruction: agentText });
      if (primary !== undefined && job === undefined) {
        notes.push(await this.chat.insert(tx, { projectId, threadId: null, kind: "system", body: `Team without agents: no task created for the mention ${primary.team.handle}.` }));
      }
      for (const extra of extraTargets) {
        const handle = extra.kind === "agent" ? extra.agent.handle : extra.team.handle;
        notes.push(await this.chat.insert(tx, { projectId, threadId: message.id, kind: "system", body: `Only one task is created per message; @${handle} was not assigned.` }));
      }
      return { message, job: job ?? followUp?.job ?? threadReply?.job, notes, answer };
    });

    await this.chat.announce([result.message, ...result.notes]);
    if (result.answer !== undefined) {
      await this.agentTools.announceAnswer(result.answer);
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

  private async displayNameOf(userId: string): Promise<string | undefined> {
    const [row] = await this.db.select({ name: users.displayName }).from(users).where(eq(users.id, userId)).limit(1);
    return row?.name;
  }
}
