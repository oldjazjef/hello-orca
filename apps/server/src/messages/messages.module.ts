import { Module } from "@nestjs/common";
import { AgentToolsModule } from "../agent-tools/agent-tools.module.js";
import { ChatModule } from "../chat/chat.module.js";
import { JobsModule } from "../jobs/jobs.module.js";
import { MessagesController } from "./messages.controller.js";
import { MessagesService } from "./messages.service.js";

@Module({ imports: [ChatModule, JobsModule, AgentToolsModule], controllers: [MessagesController], providers: [MessagesService] })
export class MessagesModule {}
