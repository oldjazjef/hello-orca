import { Module } from "@nestjs/common";
import { BoardModule } from "../board/board.module.js";
import { ChatModule } from "../chat/chat.module.js";
import { KnowledgeModule } from "../knowledge/knowledge.module.js";
import { FilesModule } from "../files/files.module.js";
import { AgentToolsService } from "./agent-tools.service.js";

/** Tools of the runner MCP (FR-MCP-02/03/05): messages, questions to humans and chat history per job. */
@Module({ imports: [ChatModule, BoardModule, FilesModule, KnowledgeModule], providers: [AgentToolsService], exports: [AgentToolsService] })
export class AgentToolsModule {}
