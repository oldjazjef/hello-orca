import { Module } from "@nestjs/common";
import { KnowledgeJobsModule } from "./knowledge-jobs.module.js";
import { InstanceKnowledgeController, WorkspaceKnowledgeController } from "./knowledge-bases.controller.js";
import { KnowledgeExportService } from "./knowledge-export.service.js";
import { KnowledgeHealthService } from "./knowledge-health.service.js";
import { KnowledgeEmbeddingsController } from "./knowledge-embeddings.controller.js";
import { KnowledgeApiService } from "./knowledge-api.service.js";
import { KnowledgeController } from "./knowledge.controller.js";
import { KnowledgeModule } from "./knowledge.module.js";

/** HTTP API of the knowledge bases (project, workspace and instance). */
@Module({
  imports: [KnowledgeModule, KnowledgeJobsModule],
  controllers: [KnowledgeEmbeddingsController, KnowledgeController, WorkspaceKnowledgeController, InstanceKnowledgeController],
  providers: [KnowledgeApiService, KnowledgeExportService, KnowledgeHealthService],
})
export class KnowledgeApiModule {}
