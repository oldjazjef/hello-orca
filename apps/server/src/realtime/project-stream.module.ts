import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { ChatModule } from "../chat/chat.module.js";
import { HostsModule } from "../hosts/hosts.module.js";
import { JobsModule } from "../jobs/jobs.module.js";
import { ProjectStreamGateway } from "./project-stream.gateway.js";

@Module({ imports: [AuthModule, ChatModule, JobsModule, HostsModule], providers: [ProjectStreamGateway] })
export class ProjectStreamModule {}
