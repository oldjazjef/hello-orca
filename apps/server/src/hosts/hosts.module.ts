import { Module } from "@nestjs/common";
import { HostGateway } from "./host-gateway.js";
import { HostConnections } from "./host-connections.js";
import { HostEnrollmentController, HostsController } from "./hosts.controller.js";
import { HostsService } from "./hosts.service.js";
import { RunnersController } from "./runners.controller.js";
import { RunnersService } from "./runners.service.js";

@Module({
  controllers: [HostsController, HostEnrollmentController, RunnersController],
  providers: [HostsService, RunnersService, HostConnections, HostGateway],
})
export class HostsModule {}
