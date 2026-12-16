import { Controller, Get, UseGuards } from "@nestjs/common";
import type { ServerStatus } from "@orca/protocol";
import { InstanceAdminGuard } from "./admin.guard.js";
import { AdminService } from "./admin.service.js";

/** Administration endpoints of the instance; for instance admins only. */
@Controller("admin")
@UseGuards(InstanceAdminGuard)
export class AdminController {
  constructor(private readonly admin: AdminService) {}

  @Get("status")
  status(): Promise<ServerStatus> {
    return this.admin.status();
  }
}
