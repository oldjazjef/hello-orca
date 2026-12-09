import { Module } from "@nestjs/common";
import { ChatModule } from "../chat/chat.module.js";
import { JobsModule } from "../jobs/jobs.module.js";
import { HarnessScheduleService } from "./harness-schedule.service.js";

/** Geplante Jobs des Harness; eigenes Modul, weil es Jobs und Chat braucht (das Plugin-System selbst nicht). */
@Module({ imports: [ChatModule, JobsModule], providers: [HarnessScheduleService] })
export class HarnessScheduleModule {}
