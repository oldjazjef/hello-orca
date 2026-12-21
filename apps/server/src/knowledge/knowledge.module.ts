import { Module } from "@nestjs/common";
import { FilesModule } from "../files/files.module.js";
import { KnowledgeAgentService } from "./knowledge-agent.service.js";
import { KnowledgeFeedbackService } from "./knowledge-feedback.service.js";
import { KnowledgeReferencesService } from "./knowledge-references.service.js";
import { KnowledgeService } from "./knowledge.service.js";

/**
 * The knowledge base: bases, entries, review workflow, search, reference sync, feedback and the agents' tools. No
 * dependency on jobs or chat, so that jobs, agent tools and chat activity can use it; the HTTP API (which starts the
 * scan job) lives in `KnowledgeApiModule`.
 */
@Module({
  imports: [FilesModule],
  providers: [KnowledgeService, KnowledgeAgentService, KnowledgeReferencesService, KnowledgeFeedbackService],
  exports: [KnowledgeService, KnowledgeAgentService, KnowledgeReferencesService, KnowledgeFeedbackService],
})
export class KnowledgeModule {}
