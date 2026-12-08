import { Module } from "@nestjs/common";
import { BoardModule } from "../board/board.module.js";
import { ChatModule } from "../chat/chat.module.js";
import { AgentToolsService } from "./agent-tools.service.js";

/** Werkzeuge des Runner-MCP (FR-MCP-02/03/05): Nachrichten, Fragen an Menschen und Chat-Verlauf je Job. */
@Module({ imports: [ChatModule, BoardModule], providers: [AgentToolsService], exports: [AgentToolsService] })
export class AgentToolsModule {}
