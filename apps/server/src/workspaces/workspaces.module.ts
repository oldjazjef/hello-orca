import { Module } from "@nestjs/common";
import { HostsModule } from "../hosts/hosts.module.js";
import { WorkspacesController } from "./workspaces.controller.js";
import { WorkspacesService } from "./workspaces.service.js";

@Module({ imports: [HostsModule], controllers: [WorkspacesController], providers: [WorkspacesService] })
export class WorkspacesModule {}
