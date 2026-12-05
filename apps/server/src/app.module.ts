import { Module } from "@nestjs/common";
import { ConfigModule } from "./config/config.module.js";
import { DatabaseModule } from "./db/database.module.js";
import { HealthModule } from "./health/health.module.js";
import { WebModule } from "./web/web.module.js";

@Module({
  imports: [ConfigModule, DatabaseModule, HealthModule, WebModule],
})
export class AppModule {}
