import { Module } from "@nestjs/common";
import { ChatModule } from "../chat/chat.module.js";
import { JobsModule } from "../jobs/jobs.module.js";
import { InstanceKnowledgeController, WorkspaceKnowledgeController } from "./knowledge-bases.controller.js";
import { KnowledgeApiService } from "./knowledge-api.service.js";
import { KnowledgeController } from "./knowledge.controller.js";
import { KnowledgeModule } from "./knowledge.module.js";

/** HTTP API of the knowledge bases (project, workspace and instance). */
@Module({
  imports: [KnowledgeModule, ChatModule, JobsModule],
  controllers: [KnowledgeController, WorkspaceKnowledgeController, InstanceKnowledgeController],
  providers: [KnowledgeApiService],
})
export class KnowledgeApiModule {}
