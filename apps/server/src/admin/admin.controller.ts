import { Controller, Get, HttpCode, Post, UseGuards } from "@nestjs/common";
import type { ServerStatus, ServerUpdateStatus } from "@orca/protocol";
import { InstanceAdminGuard } from "./admin.guard.js";
import { AdminService } from "./admin.service.js";
import { UpdateCheckService } from "./update-check.service.js";

/** Administration endpoints of the instance; for instance admins only. */
@Controller("admin")
@UseGuards(InstanceAdminGuard)
export class AdminController {
  constructor(
    private readonly admin: AdminService,
    private readonly updates: UpdateCheckService,
  ) {}

  @Get("status")
  status(): Promise<ServerStatus> {
    return this.admin.status();
  }

  /** Update notice: version of this server and the latest release (from the last check). */
  @Get("update")
  update(): ServerUpdateStatus {
    return this.updates.status();
  }

  /** Checks for a new release right away. */
  @Post("update/check")
  @HttpCode(200)
  async checkUpdate(): Promise<ServerUpdateStatus> {
    await this.updates.check();
    return this.updates.status();
  }
}
