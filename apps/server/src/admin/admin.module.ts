import { Module } from "@nestjs/common";
import { AdminController } from "./admin.controller.js";
import { AdminService } from "./admin.service.js";
import { UPDATE_FETCH, UpdateCheckService, type UpdateFetch } from "./update-check.service.js";

const globalFetch: UpdateFetch = (url, init) => fetch(url, init);

@Module({
  controllers: [AdminController],
  providers: [AdminService, UpdateCheckService, { provide: UPDATE_FETCH, useValue: globalFetch }],
})
export class AdminModule {}
