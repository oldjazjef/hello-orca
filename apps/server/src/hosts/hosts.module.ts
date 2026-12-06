import { Module } from "@nestjs/common";
import { AgentToolsModule } from "../agent-tools/agent-tools.module.js";
import { JobsModule } from "../jobs/jobs.module.js";
import { HostGateway } from "./host-gateway.js";
import { HostConnections } from "./host-connections.js";
import { HostEnrollmentController, HostsController } from "./hosts.controller.js";
import { HostsService } from "./hosts.service.js";
import { RunnersController } from "./runners.controller.js";
import { RunnersService } from "./runners.service.js";

@Module({
  imports: [JobsModule, AgentToolsModule],
  controllers: [HostsController, HostEnrollmentController, RunnersController],
  providers: [HostsService, RunnersService, HostConnections, HostGateway],
  exports: [RunnersService],
})
export class HostsModule {}
