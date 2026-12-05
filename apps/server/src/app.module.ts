import { Module } from "@nestjs/common";
import { AuthModule } from "./auth/auth.module.js";
import { ConfigModule } from "./config/config.module.js";
import { DatabaseModule } from "./db/database.module.js";
import { HealthModule } from "./health/health.module.js";
import { SetupModule } from "./setup/setup.module.js";
import { WebModule } from "./web/web.module.js";
import { WorkspacesModule } from "./workspaces/workspaces.module.js";

@Module({
  imports: [ConfigModule, DatabaseModule, AuthModule, SetupModule, WorkspacesModule, HealthModule, WebModule],
})
export class AppModule {}
