import { Module } from "@nestjs/common";
import { ChatModule } from "../chat/chat.module.js";
import { FilesModule } from "../files/files.module.js";
import { KnowledgeAgentService } from "./knowledge-agent.service.js";
import { KnowledgeEmbeddingsService } from "./knowledge-embeddings.service.js";
import { KnowledgeDocumentsService } from "./knowledge-documents.service.js";
import { KnowledgeInsightService } from "./knowledge-insight.service.js";
import { KnowledgeProactivityService } from "./knowledge-proactivity.service.js";
import { KnowledgeFeedbackService } from "./knowledge-feedback.service.js";
import { KnowledgeReferencesService } from "./knowledge-references.service.js";
import { KnowledgeService } from "./knowledge.service.js";

/**
 * The knowledge base: bases, entries, review workflow, search, reference sync, feedback, the agents' tools, the graph and
 * the proactive hints (which post chat cards). No dependency on jobs, so that jobs and agent tools can use it; the HTTP API (which starts the
 * scan job) lives in `KnowledgeApiModule`.
 */
@Module({
  imports: [FilesModule, ChatModule],
  providers: [KnowledgeEmbeddingsService, KnowledgeService, KnowledgeDocumentsService, KnowledgeAgentService, KnowledgeReferencesService, KnowledgeFeedbackService, KnowledgeInsightService, KnowledgeProactivityService],
  exports: [KnowledgeEmbeddingsService, KnowledgeService, KnowledgeDocumentsService, KnowledgeAgentService, KnowledgeReferencesService, KnowledgeFeedbackService, KnowledgeInsightService, KnowledgeProactivityService],
})
export class KnowledgeModule {}
