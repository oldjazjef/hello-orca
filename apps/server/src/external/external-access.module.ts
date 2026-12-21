import { Module } from "@nestjs/common";
import { KnowledgeModule } from "../knowledge/knowledge.module.js";
import { AccessTokensController } from "./access-tokens.controller.js";
import { AccessTokensService } from "./access-tokens.service.js";
import { ExternalKnowledgeService } from "./external-knowledge.service.js";
import { ExternalMcpController } from "./external-mcp.controller.js";

/** Access from outside hello-orca: personal access tokens and the external MCP endpoint over the knowledge base. */
@Module({
  imports: [KnowledgeModule],
  controllers: [AccessTokensController, ExternalMcpController],
  providers: [AccessTokensService, ExternalKnowledgeService],
})
export class ExternalAccessModule {}
