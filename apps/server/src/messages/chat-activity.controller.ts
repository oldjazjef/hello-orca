import { Controller, Get, UseGuards } from "@nestjs/common";
import type { ChatActivityResponse } from "@orca/protocol";
import { Membership, WorkspaceAccessGuard, type WorkspaceMembership } from "../workspaces/workspace-access.guard.js";
import { ChatsService } from "./chats.service.js";

/** Status je Projekt und Chat für die Seitenleiste (Spinner bzw. gelber Punkt); sichtbar für alle Mitglieder. */
@Controller("workspaces/:workspaceId/chat-activity")
@UseGuards(WorkspaceAccessGuard)
export class ChatActivityController {
  constructor(private readonly chats: ChatsService) {}

  @Get()
  list(@Membership() membership: WorkspaceMembership): Promise<ChatActivityResponse> {
    return this.chats.activity(membership.workspaceId);
  }
}
