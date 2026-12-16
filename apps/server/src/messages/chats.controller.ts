import { Controller, Delete, Get, HttpCode, Param, Patch, Post, Query, UseGuards } from "@nestjs/common";
import { CreateChatRequest, ListChatsQuery, type ProjectChat, type ProjectChatListResponse, UpdateChatRequest } from "@orca/protocol";
import { UuidPipe } from "../common/uuid.pipe.js";
import { ZodBody, ZodValidationPipe } from "../common/zod-validation.pipe.js";
import { Membership, WorkspaceAccessGuard, type WorkspaceMembership } from "../workspaces/workspace-access.guard.js";
import { ChatsService } from "./chats.service.js";

/** Eigene Chats eines Projekts neben dem Hauptchat: auflisten, anlegen oder forken, umbenennen, archivieren. */
@Controller("workspaces/:workspaceId/projects/:projectId/chats")
@UseGuards(WorkspaceAccessGuard)
export class ChatsController {
  constructor(private readonly chats: ChatsService) {}

  @Get()
  list(
    @Membership() membership: WorkspaceMembership,
    @Param("projectId", UuidPipe) projectId: string,
    @Query(new ZodValidationPipe(ListChatsQuery)) query: ListChatsQuery,
  ): Promise<ProjectChatListResponse> {
    return this.chats.list(membership, projectId, query);
  }

  @Post()
  create(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string, @ZodBody(CreateChatRequest) body: CreateChatRequest): Promise<ProjectChat> {
    return this.chats.create(membership, projectId, body);
  }

  @Patch(":chatId")
  update(
    @Membership() membership: WorkspaceMembership,
    @Param("projectId", UuidPipe) projectId: string,
    @Param("chatId", UuidPipe) chatId: string,
    @ZodBody(UpdateChatRequest) body: UpdateChatRequest,
  ): Promise<ProjectChat> {
    return this.chats.update(membership, projectId, chatId, body);
  }

  /** Löscht den Chat samt Nachrichten und Jobs (nicht, solange dort Jobs laufen). */
  @Delete(":chatId")
  @HttpCode(204)
  remove(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string, @Param("chatId", UuidPipe) chatId: string): Promise<void> {
    return this.chats.remove(membership, projectId, chatId);
  }
}
