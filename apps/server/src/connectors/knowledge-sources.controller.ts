import { Controller, Delete, Get, HttpCode, Inject, Param, Post, Put, Query, UseGuards } from "@nestjs/common";
import {
  type ConnectorSource,
  CreateKnowledgeSourceRequest,
  type KnowledgeDocumentDetail,
  type KnowledgeDocumentListResponse,
  type KnowledgeMaintenanceRunResponse,
  type KnowledgeMaintenanceSettings,
  type KnowledgeSourceListResponse,
  type KnowledgeSourceSaved,
  type KnowledgeSourceTestResponse,
  type KnowledgeSyncRun,
  type KnowledgeSyncRunListResponse,
  ListKnowledgeDocumentsQuery,
  UpdateKnowledgeMaintenanceRequest,
  UpdateKnowledgeSourceRequest,
} from "@orca/protocol";
import { CurrentUser } from "../auth/current-user.decorator.js";
import type { AuthenticatedUser } from "../auth/request-user.js";
import { UuidPipe } from "../common/uuid.pipe.js";
import { parseOrBadRequest, ZodBody } from "../common/zod-validation.pipe.js";
import { KnowledgeDocumentsService } from "../knowledge/knowledge-documents.service.js";
import { requireProject } from "../common/project-lookup.js";
import { DATABASE, type Database } from "../db/database.module.js";
import { MANAGER_ROLES, Membership, RequireRole, WorkspaceAccessGuard, type WorkspaceMembership } from "../workspaces/workspace-access.guard.js";
import { ConnectorSourcesService } from "./connector-sources.service.js";
import { ConnectorSyncService } from "./connector-sync.service.js";
import { KnowledgeMaintenanceService } from "./knowledge-maintenance.service.js";

/**
 * Sources of a project (connectors with settings), their runs, the stored documents and the knowledge maintenance. Members read;
 * owners and admins change sources, start syncs and switch the maintenance on.
 */
@Controller("workspaces/:workspaceId/projects/:projectId/knowledge")
@UseGuards(WorkspaceAccessGuard)
export class KnowledgeSourcesController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly sources: ConnectorSourcesService,
    private readonly sync: ConnectorSyncService,
    private readonly documents: KnowledgeDocumentsService,
    private readonly maintenance: KnowledgeMaintenanceService,
  ) {}

  // ---- Sources

  @Get("sources")
  list(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string): Promise<KnowledgeSourceListResponse> {
    return this.sources.list(membership, projectId);
  }

  @Post("sources")
  @RequireRole(...MANAGER_ROLES)
  create(
    @Membership() membership: WorkspaceMembership,
    @Param("projectId", UuidPipe) projectId: string,
    @ZodBody(CreateKnowledgeSourceRequest) body: CreateKnowledgeSourceRequest,
  ): Promise<KnowledgeSourceSaved> {
    return this.sources.create(membership, projectId, body);
  }

  @Get("sources/:sourceId")
  get(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string, @Param("sourceId", UuidPipe) sourceId: string): Promise<ConnectorSource> {
    return this.sources.get(membership, projectId, sourceId);
  }

  @Put("sources/:sourceId")
  @RequireRole(...MANAGER_ROLES)
  update(
    @Membership() membership: WorkspaceMembership,
    @Param("projectId", UuidPipe) projectId: string,
    @Param("sourceId", UuidPipe) sourceId: string,
    @ZodBody(UpdateKnowledgeSourceRequest) body: UpdateKnowledgeSourceRequest,
  ): Promise<KnowledgeSourceSaved> {
    return this.sources.update(membership, projectId, sourceId, body);
  }

  @Delete("sources/:sourceId")
  @HttpCode(204)
  @RequireRole(...MANAGER_ROLES)
  async remove(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string, @Param("sourceId", UuidPipe) sourceId: string): Promise<void> {
    await this.sources.remove(membership, projectId, sourceId);
  }

  /** Creates a new webhook token (the old one stops working); the token appears only in this response. */
  @Post("sources/:sourceId/webhook-token")
  @HttpCode(200)
  @RequireRole(...MANAGER_ROLES)
  webhookToken(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string, @Param("sourceId", UuidPipe) sourceId: string): Promise<KnowledgeSourceSaved> {
    return this.sources.regenerateWebhookToken(membership, projectId, sourceId);
  }

  /** Quick connection test on the host: one `list` run with one document. */
  @Post("sources/:sourceId/test")
  @HttpCode(200)
  @RequireRole(...MANAGER_ROLES)
  async test(
    @Membership() membership: WorkspaceMembership,
    @CurrentUser() user: AuthenticatedUser,
    @Param("projectId", UuidPipe) projectId: string,
    @Param("sourceId", UuidPipe) sourceId: string,
  ): Promise<KnowledgeSourceTestResponse> {
    return this.sync.test(await this.sources.row(membership.workspaceId, projectId, sourceId), user.id);
  }

  /** Starts a sync now. */
  @Post("sources/:sourceId/sync")
  @HttpCode(202)
  @RequireRole(...MANAGER_ROLES)
  async syncNow(
    @Membership() membership: WorkspaceMembership,
    @CurrentUser() user: AuthenticatedUser,
    @Param("projectId", UuidPipe) projectId: string,
    @Param("sourceId", UuidPipe) sourceId: string,
  ): Promise<KnowledgeSyncRun> {
    const source = await this.sources.row(membership.workspaceId, projectId, sourceId);
    return this.sources.runDto(await this.sync.start(source, { trigger: "manual", mode: "sync", userId: user.id }));
  }

  @Get("sources/:sourceId/runs")
  async runs(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string, @Param("sourceId", UuidPipe) sourceId: string): Promise<KnowledgeSyncRunListResponse> {
    return { runs: await this.sources.runs(membership, projectId, sourceId) };
  }

  @Post("sources/:sourceId/runs/:runId/cancel")
  @HttpCode(204)
  @RequireRole(...MANAGER_ROLES)
  async cancelRun(
    @Membership() membership: WorkspaceMembership,
    @Param("projectId", UuidPipe) projectId: string,
    @Param("sourceId", UuidPipe) sourceId: string,
    @Param("runId", UuidPipe) runId: string,
  ): Promise<void> {
    await this.sources.row(membership.workspaceId, projectId, sourceId);
    await this.sync.cancel(sourceId, runId);
  }

  // ---- Documents

  @Get("documents")
  async listDocuments(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string, @Query() query: unknown): Promise<KnowledgeDocumentListResponse> {
    await requireProject(this.db, membership.workspaceId, projectId);
    return this.documents.list(projectId, parseOrBadRequest(ListKnowledgeDocumentsQuery, query));
  }

  @Get("documents/:documentId")
  async document(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string, @Param("documentId", UuidPipe) documentId: string): Promise<KnowledgeDocumentDetail> {
    await requireProject(this.db, membership.workspaceId, projectId);
    return this.documents.get(projectId, documentId);
  }

  // ---- Maintenance

  @Get("maintenance")
  getMaintenance(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string): Promise<KnowledgeMaintenanceSettings> {
    return this.maintenance.get(membership.workspaceId, projectId);
  }

  @Put("maintenance")
  @RequireRole(...MANAGER_ROLES)
  updateMaintenance(
    @Membership() membership: WorkspaceMembership,
    @CurrentUser() user: AuthenticatedUser,
    @Param("projectId", UuidPipe) projectId: string,
    @ZodBody(UpdateKnowledgeMaintenanceRequest) body: UpdateKnowledgeMaintenanceRequest,
  ): Promise<KnowledgeMaintenanceSettings> {
    return this.maintenance.update(membership.workspaceId, projectId, user.id, body);
  }

  @Post("maintenance/run")
  @HttpCode(200)
  @RequireRole(...MANAGER_ROLES)
  async runMaintenance(
    @Membership() membership: WorkspaceMembership,
    @CurrentUser() user: AuthenticatedUser,
    @Param("projectId", UuidPipe) projectId: string,
  ): Promise<KnowledgeMaintenanceRunResponse> {
    await requireProject(this.db, membership.workspaceId, projectId);
    return this.maintenance.run(projectId, user.id, user.displayName);
  }
}
