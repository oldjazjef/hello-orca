import { Module } from "@nestjs/common";
import { AuditModule } from "./audit/audit.module.js";
import { AuthModule } from "./auth/auth.module.js";
import { ConfigModule } from "./config/config.module.js";
import { DatabaseModule } from "./db/database.module.js";
import { HealthModule } from "./health/health.module.js";
import { HostsModule } from "./hosts/hosts.module.js";
import { InvitationsModule } from "./invitations/invitations.module.js";
import { ProjectsModule } from "./projects/projects.module.js";
import { SetupModule } from "./setup/setup.module.js";
import { WebModule } from "./web/web.module.js";
import { WorkspacesModule } from "./workspaces/workspaces.module.js";

@Module({
  imports: [
    ConfigModule,
    DatabaseModule,
    AuthModule,
    AuditModule,
    SetupModule,
    WorkspacesModule,
    InvitationsModule,
    ProjectsModule,
    HostsModule,
    HealthModule,
    WebModule,
  ],
})
export class AppModule {}
