import { Module } from "@nestjs/common";
import { ChatModule } from "../chat/chat.module.js";
import { JobsModule } from "../jobs/jobs.module.js";
import { AutoMergeWatcher } from "./auto-merge-watcher.js";
import { ChangeSetsController } from "./change-sets.controller.js";
import { ChangeSetsService } from "./change-sets.service.js";

/** Change Sets und Merge (FR-MERGE-01..05): Freigabe, Merge-Reihenfolge, PR-Stand und Merge-Einstellungen. */
@Module({
  imports: [ChatModule, JobsModule],
  controllers: [ChangeSetsController],
  providers: [ChangeSetsService, AutoMergeWatcher],
  exports: [ChangeSetsService],
})
export class ChangeSetsModule {}
