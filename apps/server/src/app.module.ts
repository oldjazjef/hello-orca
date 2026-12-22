import { Module } from "@nestjs/common";
import { AdminModule } from "./admin/admin.module.js";
import { AuditModule } from "./audit/audit.module.js";
import { AuthModule } from "./auth/auth.module.js";
import { BoardModule } from "./board/board.module.js";
import { ConfigModule } from "./config/config.module.js";
import { DatabaseModule } from "./db/database.module.js";
import { ExternalAccessModule } from "./external/external-access.module.js";
import { FileMovesModule } from "./file-moves/file-moves.module.js";
import { FilesModule } from "./files/files.module.js";
import { HarnessModule } from "./harness/harness.module.js";
import { SchedulesModule } from "./schedules/schedules.module.js";
import { HealthModule } from "./health/health.module.js";
import { HostsModule } from "./hosts/hosts.module.js";
import { ConnectorsModule } from "./connectors/connectors.module.js";
import { KnowledgeApiModule } from "./knowledge/knowledge-api.module.js";
import { InvitationsModule } from "./invitations/invitations.module.js";
import { MessagesModule } from "./messages/messages.module.js";
import { ProjectsModule } from "./projects/projects.module.js";
import { ModelProvidersModule } from "./providers/model-providers.module.js";
import { RealtimeModule } from "./realtime/realtime.module.js";
import { ProjectStreamModule } from "./realtime/project-stream.module.js";
import { SetupModule } from "./setup/setup.module.js";
import { TeamsModule } from "./teams/teams.module.js";
import { WebModule } from "./web/web.module.js";
import { WorkspacesModule } from "./workspaces/workspaces.module.js";

@Module({
  imports: [
    ConfigModule,
    DatabaseModule,
    AuthModule,
    AuditModule,
    HarnessModule,
    ModelProvidersModule,
    SchedulesModule,
    SetupModule,
    WorkspacesModule,
    InvitationsModule,
    ProjectsModule,
    FilesModule,
    FileMovesModule,
    ConnectorsModule,
    KnowledgeApiModule,
    ExternalAccessModule,
    BoardModule,
    HostsModule,
    TeamsModule,
    MessagesModule,
    RealtimeModule,
    ProjectStreamModule,
    HealthModule,
    AdminModule,
    WebModule,
  ],
})
export class AppModule {}
