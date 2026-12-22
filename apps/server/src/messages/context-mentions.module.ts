import { Module } from "@nestjs/common";
import { BoardModule } from "../board/board.module.js";
import { FilesModule } from "../files/files.module.js";
import { ContextMentionsService } from "./context-mentions.service.js";

/** Context mentions (`@ref:`, `@board:`, `@file:`, `@job:`), used by chat messages and by the prompts of jobs. */
@Module({ imports: [FilesModule, BoardModule], providers: [ContextMentionsService], exports: [ContextMentionsService] })
export class ContextMentionsModule {}
