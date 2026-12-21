import { Module } from "@nestjs/common";
import { KnowledgeJobsModule } from "./knowledge-jobs.module.js";
import { InstanceKnowledgeController, WorkspaceKnowledgeController } from "./knowledge-bases.controller.js";
import { KnowledgeApiService } from "./knowledge-api.service.js";
import { KnowledgeController } from "./knowledge.controller.js";
import { KnowledgeModule } from "./knowledge.module.js";

/** HTTP API of the knowledge bases (project, workspace and instance). */
@Module({
  imports: [KnowledgeModule, KnowledgeJobsModule],
  controllers: [KnowledgeController, WorkspaceKnowledgeController, InstanceKnowledgeController],
  providers: [KnowledgeApiService],
})
export class KnowledgeApiModule {}
