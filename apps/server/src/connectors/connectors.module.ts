import { Module } from "@nestjs/common";
import { KnowledgeJobsModule } from "../knowledge/knowledge-jobs.module.js";
import { KnowledgeModule } from "../knowledge/knowledge.module.js";
import { ConnectorRegistryService } from "./connector-registry.service.js";
import { ConnectorSourcesService } from "./connector-sources.service.js";
import { ConnectorSyncService } from "./connector-sync.service.js";
import { ConnectorTicker } from "./connector-ticker.service.js";
import { ConnectorsAdminController } from "./connectors-admin.controller.js";
import { HostConnectorRunsController } from "./host-connector-runs.controller.js";
import { KnowledgeMaintenanceService } from "./knowledge-maintenance.service.js";
import { KnowledgeSourcesController } from "./knowledge-sources.controller.js";
import { KnowledgeWebhookController } from "./knowledge-webhook.controller.js";

/**
 * Knowledge connectors (stage 3): sources, runs on hosts, stored documents, extraction under a cost brake, webhooks and knowledge
 * maintenance. It does not depend on the hosts module (it talks to hosts through the database and the pub/sub); the host gateway
 * uses `ConnectorSyncService`. Must be imported before `KnowledgeApiModule`: its routes (`…/knowledge/sources`, `…/knowledge/documents`)
 * would otherwise be taken by the `:entryId` routes there.
 */
@Module({
  imports: [KnowledgeModule, KnowledgeJobsModule],
  controllers: [KnowledgeSourcesController, ConnectorsAdminController, HostConnectorRunsController, KnowledgeWebhookController],
  providers: [ConnectorRegistryService, ConnectorSourcesService, ConnectorSyncService, KnowledgeMaintenanceService, ConnectorTicker],
  exports: [ConnectorSyncService, ConnectorRegistryService, KnowledgeMaintenanceService, ConnectorTicker],
})
export class ConnectorsModule {}
