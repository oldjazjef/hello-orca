import { Module } from "@nestjs/common";
import { AgentToolsModule } from "../agent-tools/agent-tools.module.js";
import { ChatModule } from "../chat/chat.module.js";
import { SidebarJobsController } from "./sidebar-jobs.controller.js";
import { JobsController } from "./jobs.controller.js";
import { JobsService } from "./jobs.service.js";
import { JobScheduler } from "./job-scheduler.js";
import { JobWatchdog } from "./job-watchdog.js";
import { PlanProgressService } from "../plans/plan-progress.service.js";

/** Jobs und Scheduling (FR-JOB-01..04, 07, 08, 11). Keine Abhängigkeit zu Hosts: Der Host-Gateway hört auf Pub/Sub. */
@Module({
  imports: [ChatModule, AgentToolsModule],
  controllers: [JobsController, SidebarJobsController],
  providers: [JobsService, JobScheduler, JobWatchdog, PlanProgressService],
  exports: [JobsService, JobScheduler, PlanProgressService],
})
export class JobsModule {}
