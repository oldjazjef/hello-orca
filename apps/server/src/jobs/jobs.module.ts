import { Module } from "@nestjs/common";
import { ChatModule } from "../chat/chat.module.js";
import { JobsController } from "./jobs.controller.js";
import { JobsService } from "./jobs.service.js";
import { JobScheduler } from "./job-scheduler.js";
import { JobWatchdog } from "./job-watchdog.js";

/** Jobs und Scheduling (FR-JOB-01..04, 07, 08, 11). Keine Abhängigkeit zu Hosts: Der Host-Gateway hört auf Pub/Sub. */
@Module({
  imports: [ChatModule],
  controllers: [JobsController],
  providers: [JobsService, JobScheduler, JobWatchdog],
  exports: [JobsService, JobScheduler],
})
export class JobsModule {}
