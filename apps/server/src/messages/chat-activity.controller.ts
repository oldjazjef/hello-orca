import { Controller, Get, UseGuards } from "@nestjs/common";
import type { ChatActivityResponse } from "@orca/protocol";
import { Membership, WorkspaceAccessGuard, type WorkspaceMembership } from "../workspaces/workspace-access.guard.js";
import { ChatsService } from "./chats.service.js";

/** Status per project and chat for the sidebar (spinner or yellow dot); visible to all members. */
@Controller("workspaces/:workspaceId/chat-activity")
@UseGuards(WorkspaceAccessGuard)
export class ChatActivityController {
  constructor(private readonly chats: ChatsService) {}

  @Get()
  list(@Membership() membership: WorkspaceMembership): Promise<ChatActivityResponse> {
    return this.chats.activity(membership.workspaceId);
  }
}
