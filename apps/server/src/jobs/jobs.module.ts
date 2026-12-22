import { Module } from "@nestjs/common";
import { AgentToolsModule } from "../agent-tools/agent-tools.module.js";
import { ChatModule } from "../chat/chat.module.js";
import { KnowledgeModule } from "../knowledge/knowledge.module.js";
import { ContextMentionsModule } from "../messages/context-mentions.module.js";
import { FilesModule } from "../files/files.module.js";
import { SidebarJobsController } from "./sidebar-jobs.controller.js";
import { JobsController } from "./jobs.controller.js";
import { JobsService } from "./jobs.service.js";
import { JobScheduler } from "./job-scheduler.js";
import { JobWatchdog } from "./job-watchdog.js";
import { PlanProgressService } from "../plans/plan-progress.service.js";

/** Jobs and scheduling (FR-JOB-01..04, 07, 08, 11). No dependency on hosts: the host gateway listens to pub/sub. */
@Module({
  imports: [ChatModule, AgentToolsModule, FilesModule, KnowledgeModule, ContextMentionsModule],
  controllers: [JobsController, SidebarJobsController],
  providers: [JobsService, JobScheduler, JobWatchdog, PlanProgressService],
  exports: [JobsService, JobScheduler, PlanProgressService],
})
export class JobsModule {}
