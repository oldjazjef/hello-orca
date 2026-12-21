import { Module } from "@nestjs/common";
import { BoardModule } from "../board/board.module.js";
import { AgentToolsModule } from "../agent-tools/agent-tools.module.js";
import { ChatModule } from "../chat/chat.module.js";
import { FilesModule } from "../files/files.module.js";
import { KnowledgeModule } from "../knowledge/knowledge.module.js";
import { JobsModule } from "../jobs/jobs.module.js";
import { PlansModule } from "../plans/plans.module.js";
import { ChatActivityController } from "./chat-activity.controller.js";
import { ChatsController } from "./chats.controller.js";
import { ChatsService } from "./chats.service.js";
import { ContextMentionsService } from "./context-mentions.service.js";
import { MessagesController } from "./messages.controller.js";
import { MessagesService } from "./messages.service.js";

@Module({ imports: [ChatModule, FilesModule, KnowledgeModule, BoardModule, JobsModule, AgentToolsModule, PlansModule], controllers: [MessagesController, ChatsController, ChatActivityController], providers: [MessagesService, ChatsService, ContextMentionsService] })
export class MessagesModule {}
