import { Controller, Get, Param, Post, Query, UseGuards } from "@nestjs/common";
import { type ChatMessage, type ChatMessageListResponse, ListMessagesQuery, type MentionCandidateListResponse, PostMessageRequest } from "@orca/protocol";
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

  @Get("mention-candidates")
  candidates(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string): Promise<MentionCandidateListResponse> {
    return this.messages.candidates(membership, projectId);
  }
}
