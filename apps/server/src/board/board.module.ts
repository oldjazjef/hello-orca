import { Module } from "@nestjs/common";
import { BoardController, BoardsController } from "./board.controller.js";
import { BoardService } from "./board.service.js";
import { FilesModule } from "../files/files.module.js";
import { HostBoardController } from "./host-board.controller.js";
import { KnowledgeModule } from "../knowledge/knowledge.module.js";

/** Boards of the projects. */
@Module({ imports: [FilesModule, KnowledgeModule], controllers: [BoardsController, BoardController, HostBoardController], providers: [BoardService], exports: [BoardService] })
export class BoardModule {}
