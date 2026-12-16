import { Module } from "@nestjs/common";
import { ChatModule } from "../chat/chat.module.js";
import { JobsModule } from "../jobs/jobs.module.js";
import { AutoMergeWatcher } from "./auto-merge-watcher.js";
import { ChangeSetsController } from "./change-sets.controller.js";
import { ChangeSetsService } from "./change-sets.service.js";

/** Change sets and merge (FR-MERGE-01..05): approval, merge order, PR state and merge settings. */
@Module({
  imports: [ChatModule, JobsModule],
  controllers: [ChangeSetsController],
  providers: [ChangeSetsService, AutoMergeWatcher],
  exports: [ChangeSetsService],
})
export class ChangeSetsModule {}
