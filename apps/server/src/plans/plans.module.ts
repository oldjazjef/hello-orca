import { Module } from "@nestjs/common";
import { ChangeSetsModule } from "../change-sets/change-sets.module.js";
import { KnowledgeModule } from "../knowledge/knowledge.module.js";
import { SchedulesModule } from "../schedules/schedules.module.js";
import { ChatModule } from "../chat/chat.module.js";
import { JobsModule } from "../jobs/jobs.module.js";
import { CoordinatorToolsService } from "./coordinator-tools.service.js";
import { PlansController } from "./plans.controller.js";
import { PlansService } from "./plans.service.js";

/** Coordinator plans and tools `propose_plan`/`request_job` (FR-KOOR-01..05, FR-MCP-04). */
@Module({
  imports: [ChatModule, JobsModule, ChangeSetsModule, SchedulesModule, KnowledgeModule],
  controllers: [PlansController],
  providers: [PlansService, CoordinatorToolsService],
  exports: [PlansService, CoordinatorToolsService],
})
export class PlansModule {}
