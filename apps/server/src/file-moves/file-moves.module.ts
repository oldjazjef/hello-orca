import { Module } from "@nestjs/common";
import { BoardModule } from "../board/board.module.js";
import { FilesModule } from "../files/files.module.js";
import { KnowledgeModule } from "../knowledge/knowledge.module.js";
import { FileMovesController } from "./file-moves.controller.js";
import { FileMovesService } from "./file-moves.service.js";

/** Renaming and moving in Files. A module of its own, because boards and knowledge follow the paths and depend on Files. */
@Module({ imports: [FilesModule, BoardModule, KnowledgeModule], controllers: [FileMovesController], providers: [FileMovesService] })
export class FileMovesModule {}
