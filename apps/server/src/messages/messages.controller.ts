import { Controller, Get, Header, Param, Post, Query, StreamableFile, UseGuards } from "@nestjs/common";
import { AnswerQuestionRequest, type ChatMessage, type ChatMessageListResponse, ListMessagesQuery, type MentionCandidateListResponse, PostMessageRequest, type ThreadImageListResponse } from "@orca/protocol";
import { UuidPipe } from "../common/uuid.pipe.js";
import { ZodBody, ZodValidationPipe } from "../common/zod-validation.pipe.js";
import { Membership, WorkspaceAccessGuard, type WorkspaceMembership } from "../workspaces/workspace-access.guard.js";
import { MessagesService } from "./messages.service.js";

/** Projekt-Chat: Nachrichten lesen und schreiben, Vorschläge für @mentions (FR-CHAT-01..03). */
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

  /** Frage eines Agents beantworten (Option und/oder Text), im Hauptchat oder im Thread; die Antwort gilt an beiden Stellen. */
  @Post("questions/:questionId/answer")
  answerQuestion(
    @Membership() membership: WorkspaceMembership,
    @Param("projectId", UuidPipe) projectId: string,
    @Param("questionId", UuidPipe) questionId: string,
    @ZodBody(AnswerQuestionRequest) body: AnswerQuestionRequest,
  ): Promise<ChatMessage> {
    return this.messages.answerQuestion(membership, projectId, questionId, body);
  }

  /** Bytes eines Chat-Bildes. Nur die vier Rastertypen (kein SVG), damit aus einem Bild kein Skript wird. */
  @Get("attachments/:attachmentId")
  @Header("X-Content-Type-Options", "nosniff")
  @Header("Cache-Control", "private, max-age=31536000, immutable")
  attachment(
    @Membership() membership: WorkspaceMembership,
    @Param("projectId", UuidPipe) projectId: string,
    @Param("attachmentId", UuidPipe) attachmentId: string,
  ): Promise<StreamableFile> {
    return this.messages.attachment(membership, projectId, attachmentId);
  }

  /** Bilder aus Job-Threads (Metadaten), für die Vorschau an den Job-Karten im Hauptkanal. */
  @Get("thread-images")
  threadImages(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string): Promise<ThreadImageListResponse> {
    return this.messages.threadImages(membership, projectId);
  }

  @Get("mention-candidates")
  candidates(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string): Promise<MentionCandidateListResponse> {
    return this.messages.candidates(membership, projectId);
  }
}
