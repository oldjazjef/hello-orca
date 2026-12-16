import { Module } from "@nestjs/common";
import { ChatModule } from "../chat/chat.module.js";
import { JobsModule } from "../jobs/jobs.module.js";
import { HarnessScheduleService } from "./harness-schedule.service.js";

/** Scheduled jobs of the harness; its own module because it needs jobs and chat (the plugin system itself does not). */
@Module({ imports: [ChatModule, JobsModule], providers: [HarnessScheduleService] })
export class HarnessScheduleModule {}
