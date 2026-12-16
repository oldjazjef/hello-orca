import { Module } from "@nestjs/common";
import { BoardController } from "./board.controller.js";
import { BoardService } from "./board.service.js";
import { FilesModule } from "../files/files.module.js";
import { HostBoardController } from "./host-board.controller.js";

/** Board of the projects. */
@Module({ imports: [FilesModule], controllers: [BoardController, HostBoardController], providers: [BoardService], exports: [BoardService] })
export class BoardModule {}
