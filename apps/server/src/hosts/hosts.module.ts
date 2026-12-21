import { Module } from "@nestjs/common";
import { AgentToolsModule } from "../agent-tools/agent-tools.module.js";
import { ChangeSetsModule } from "../change-sets/change-sets.module.js";
import { ConnectorsModule } from "../connectors/connectors.module.js";
import { JobsModule } from "../jobs/jobs.module.js";
import { PlansModule } from "../plans/plans.module.js";
import { HostGateway } from "./host-gateway.js";
import { HostConnections } from "./host-connections.js";
import { HostLoginsService } from "./host-logins.service.js";
import { HostEnrollmentController, HostsController } from "./hosts.controller.js";
import { HostsService } from "./hosts.service.js";
import { RunnersController } from "./runners.controller.js";
import { RunnersService } from "./runners.service.js";

@Module({
  imports: [ConnectorsModule, JobsModule, AgentToolsModule, ChangeSetsModule, PlansModule],
  controllers: [HostsController, HostEnrollmentController, RunnersController],
  providers: [HostsService, HostLoginsService, RunnersService, HostConnections, HostGateway],
  exports: [RunnersService, HostsService],
})
export class HostsModule {}
