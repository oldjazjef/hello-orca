import { Module } from "@nestjs/common";
import { ChatModule } from "../chat/chat.module.js";
import { JobsModule } from "../jobs/jobs.module.js";
import { KnowledgeJobStarter } from "./knowledge-job-starter.service.js";

/** Starts jobs for knowledge tasks (scan, briefing, extraction of connector documents, maintenance). */
@Module({
  imports: [ChatModule, JobsModule],
  providers: [KnowledgeJobStarter],
  exports: [KnowledgeJobStarter],
})
export class KnowledgeJobsModule {}
