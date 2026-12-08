import { Module } from "@nestjs/common";
import { BoardController } from "./board.controller.js";
import { BoardService } from "./board.service.js";

/** Board (Kreativboard) der Projekte. */
@Module({ controllers: [BoardController], providers: [BoardService], exports: [BoardService] })
export class BoardModule {}
