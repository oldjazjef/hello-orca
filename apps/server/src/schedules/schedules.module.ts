import { Module } from "@nestjs/common";
import { ChatModule } from "../chat/chat.module.js";
import { JobsModule } from "../jobs/jobs.module.js";
import { ScheduleRunner } from "./schedule-runner.js";
import { SchedulesController, SidebarSchedulesController } from "./schedules.controller.js";
import { SchedulesService } from "./schedules.service.js";

/** Schedules (recurring jobs per project): API, scheduler and the coordinator's tools. */
@Module({
  imports: [ChatModule, JobsModule],
  controllers: [SchedulesController, SidebarSchedulesController],
  providers: [SchedulesService, ScheduleRunner],
  exports: [SchedulesService],
})
export class SchedulesModule {}
