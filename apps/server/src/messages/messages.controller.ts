import { Controller, Get, Header, Param, Post, Query, StreamableFile, UseGuards } from "@nestjs/common";
import { AnswerQuestionRequest, type ChatMessage, type ChatMessageListResponse, ListMessagesQuery, type MentionCandidateListResponse, type ContextMentionCandidateListResponse, PostMessageRequest, ReviewAnswerRequest, type ThreadImageListResponse } from "@orca/protocol";
import { UuidPipe } from "../common/uuid.pipe.js";
import { ZodBody, ZodValidationPipe } from "../common/zod-validation.pipe.js";
import { Membership, WorkspaceAccessGuard, type WorkspaceMembership } from "../workspaces/workspace-access.guard.js";
import { MessagesService } from "./messages.service.js";

/** Project chat: read and write messages, suggestions for @mentions (FR-CHAT-01..03). */
@Controller("workspaces/:workspaceId/projects/:projectId")
@UseGuards(WorkspaceAccessGuard)
export class MessagesController {
  constructor(private readonly messages: MessagesService) {}

  @Get("messages")
  list(
    @Membership() membership: WorkspaceMembership,
    @Param("projectId", UuidPipe) projectId: string,
    @Query(new ZodValidationPipe(ListMessagesQuery)) query: ListMessagesQuery,
  ): Promise<ChatMessageListResponse> {
    return this.messages.list(membership, projectId, query);
  }

  @Post("messages")
  post(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string, @ZodBody(PostMessageRequest) body: PostMessageRequest): Promise<ChatMessage> {
    return this.messages.post(membership, projectId, body);
  }

  /** Answer an agent's question (option and/or text), in the main chat or in the thread; the answer applies in both places. */
  @Post("questions/:questionId/answer")
  answerQuestion(
    @Membership() membership: WorkspaceMembership,
    @Param("projectId", UuidPipe) projectId: string,
    @Param("questionId", UuidPipe) questionId: string,
    @ZodBody(AnswerQuestionRequest) body: AnswerQuestionRequest,
  ): Promise<ChatMessage> {
    return this.messages.answerQuestion(membership, projectId, questionId, body);
  }

  /** Answer an image review (verdict per image), in the main chat or in the thread. */
  @Post("questions/:questionId/review")
  answerReview(
    @Membership() membership: WorkspaceMembership,
    @Param("projectId", UuidPipe) projectId: string,
    @Param("questionId", UuidPipe) questionId: string,
    @ZodBody(ReviewAnswerRequest) body: ReviewAnswerRequest,
  ): Promise<ChatMessage> {
    return this.messages.answerReview(membership, projectId, questionId, body);
  }

  /** Bytes of a chat image; with `?width=` a smaller PNG preview (64–1600 px, never enlarged). Only the four raster types (no SVG), so that an image cannot become a script. */
  @Get("attachments/:attachmentId")
  @Header("X-Content-Type-Options", "nosniff")
  @Header("Cache-Control", "private, max-age=31536000, immutable")
  attachment(
    @Membership() membership: WorkspaceMembership,
    @Param("projectId", UuidPipe) projectId: string,
    @Param("attachmentId", UuidPipe) attachmentId: string,
    @Query("width") width?: string,
  ): Promise<StreamableFile> {
    return this.messages.attachment(membership, projectId, attachmentId, thumbnailWidth(width));
  }

  /** Images from job threads (metadata), for the preview on the job cards in the main channel. */
  @Get("thread-images")
  threadImages(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string): Promise<ThreadImageListResponse> {
    return this.messages.threadImages(membership, projectId);
  }

  @Get("mention-candidates")
  candidates(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string): Promise<MentionCandidateListResponse> {
    return this.messages.candidates(membership, projectId);
  }

  /** Suggestions for @ref:, @board: and @job: (references, boards, newest jobs), with `?files=true` also for @file:. */
  @Get("context-mention-candidates")
  contextCandidates(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string, @Query("files") files?: string): Promise<ContextMentionCandidateListResponse> {
    return this.messages.contextCandidates(membership, projectId, files === "true");
  }
}

/** Preview width from the query: whole pixels between 64 and 1600; anything else means the original. */
function thumbnailWidth(value: string | undefined): number | undefined {
  if (value === undefined || !/^\d{2,4}$/.test(value)) {
    return undefined;
  }
  const width = Number(value);
  return width >= 64 && width <= 1600 ? width : undefined;
}
