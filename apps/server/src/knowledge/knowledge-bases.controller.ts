import { Controller, Get, HttpCode, Param, Post, Put, Query, type StreamableFile, UseGuards } from "@nestjs/common";
import {
  CreateKnowledgeEntryRequest,
  GetKnowledgeQuery,
  type KnowledgeEntryDetail,
  KnowledgeExportQuery,
  type KnowledgeHealth,
  KnowledgeGraphQuery,
  type KnowledgeGraphResponse,
  type KnowledgeListResponse,
  ListKnowledgeQuery,
  RejectKnowledgeRequest,
  UpdateKnowledgeEntryRequest,
} from "@orca/protocol";
import { eq } from "drizzle-orm";
import { knowledgeEntries } from "../db/schema.js";
import { CurrentUser } from "../auth/current-user.decorator.js";
import type { AuthenticatedUser } from "../auth/request-user.js";
import { UuidPipe } from "../common/uuid.pipe.js";
import { parseOrBadRequest, ZodBody } from "../common/zod-validation.pipe.js";
import { InstanceAdminGuard } from "../admin/admin.guard.js";
import { MANAGER_ROLES, Membership, RequireRole, WorkspaceAccessGuard, type WorkspaceMembership } from "../workspaces/workspace-access.guard.js";
import { instanceBaseContext, workspaceBaseContext } from "./knowledge-api.service.js";
import { KnowledgeExportService } from "./knowledge-export.service.js";
import { KnowledgeHealthService } from "./knowledge-health.service.js";
import { KnowledgeInsightService } from "./knowledge-insight.service.js";
import { KnowledgeService } from "./knowledge.service.js";

/** The knowledge base of a workspace: all members read, owners and admins write and review. */
@Controller("workspaces/:workspaceId/knowledge")
@UseGuards(WorkspaceAccessGuard)
export class WorkspaceKnowledgeController {
  constructor(
    private readonly knowledge: KnowledgeService,
    private readonly insight: KnowledgeInsightService,
    private readonly healthScores: KnowledgeHealthService,
    private readonly exporter: KnowledgeExportService,
  ) {}

  /** The health of the workspace's base together with all its projects. */
  @Get("health")
  health(@Membership() membership: WorkspaceMembership): Promise<KnowledgeHealth> {
    return this.healthScores.health({ workspaceId: membership.workspaceId, projectId: null });
  }

  @Get("export.zip")
  @RequireRole(...MANAGER_ROLES)
  async export(@Membership() membership: WorkspaceMembership, @Query() query: unknown): Promise<StreamableFile> {
    const ctx = await workspaceBaseContext(this.knowledge, membership);
    return this.exporter.export(eq(knowledgeEntries.baseId, ctx.baseId), "Workspace knowledge", parseOrBadRequest(KnowledgeExportQuery, query).includeProposed);
  }

  @Get("graph")
  async graph(@Membership() membership: WorkspaceMembership, @Query() query: unknown): Promise<KnowledgeGraphResponse> {
    const ctx = await workspaceBaseContext(this.knowledge, membership);
    return this.insight.graph({ baseId: ctx.baseId }, parseOrBadRequest(KnowledgeGraphQuery, query));
  }

  @Get()
  async list(@Membership() membership: WorkspaceMembership, @Query() query: unknown): Promise<KnowledgeListResponse> {
    const ctx = await workspaceBaseContext(this.knowledge, membership);
    return this.knowledge.listBase(ctx.baseId, parseOrBadRequest(ListKnowledgeQuery, query));
  }

  @Get(":entryId")
  async get(@Membership() membership: WorkspaceMembership, @Param("entryId", UuidPipe) entryId: string, @Query() query: unknown): Promise<KnowledgeEntryDetail> {
    const ctx = await workspaceBaseContext(this.knowledge, membership);
    return this.knowledge.detailInBase(ctx.baseId, entryId, parseOrBadRequest(GetKnowledgeQuery, query).asOf);
  }

  @Post()
  @RequireRole(...MANAGER_ROLES)
  async create(@Membership() membership: WorkspaceMembership, @ZodBody(CreateKnowledgeEntryRequest) body: CreateKnowledgeEntryRequest): Promise<KnowledgeEntryDetail> {
    return this.knowledge.create(await workspaceBaseContext(this.knowledge, membership), body);
  }

  @Put(":entryId")
  @RequireRole(...MANAGER_ROLES)
  async update(
    @Membership() membership: WorkspaceMembership,
    @Param("entryId", UuidPipe) entryId: string,
    @ZodBody(UpdateKnowledgeEntryRequest) body: UpdateKnowledgeEntryRequest,
  ): Promise<KnowledgeEntryDetail> {
    return this.knowledge.update(await workspaceBaseContext(this.knowledge, membership), entryId, body);
  }

  @Post(":entryId/approve")
  @HttpCode(200)
  @RequireRole(...MANAGER_ROLES)
  async approve(@Membership() membership: WorkspaceMembership, @Param("entryId", UuidPipe) entryId: string): Promise<KnowledgeEntryDetail> {
    return this.knowledge.approve(await workspaceBaseContext(this.knowledge, membership), entryId);
  }

  @Post(":entryId/reject")
  @HttpCode(200)
  @RequireRole(...MANAGER_ROLES)
  async reject(
    @Membership() membership: WorkspaceMembership,
    @Param("entryId", UuidPipe) entryId: string,
    @ZodBody(RejectKnowledgeRequest) body: RejectKnowledgeRequest,
  ): Promise<KnowledgeEntryDetail> {
    return this.knowledge.reject(await workspaceBaseContext(this.knowledge, membership), entryId, body.reason);
  }
}

/** The instance-wide knowledge base: every signed-in user reads, instance admins write and review. */
@Controller("knowledge")
export class InstanceKnowledgeController {
  constructor(
    private readonly knowledge: KnowledgeService,
    private readonly insight: KnowledgeInsightService,
    private readonly exporter: KnowledgeExportService,
  ) {}

  @Get("export.zip")
  @UseGuards(InstanceAdminGuard)
  async export(@CurrentUser() user: AuthenticatedUser, @Query() query: unknown): Promise<StreamableFile> {
    const ctx = await instanceBaseContext(this.knowledge, user.id, user.isInstanceAdmin);
    return this.exporter.export(eq(knowledgeEntries.baseId, ctx.baseId), "Instance knowledge", parseOrBadRequest(KnowledgeExportQuery, query).includeProposed);
  }

  @Get("graph")
  async graph(@CurrentUser() user: AuthenticatedUser, @Query() query: unknown): Promise<KnowledgeGraphResponse> {
    const ctx = await instanceBaseContext(this.knowledge, user.id, user.isInstanceAdmin);
    return this.insight.graph({ baseId: ctx.baseId }, parseOrBadRequest(KnowledgeGraphQuery, query));
  }

  @Get()
  async list(@CurrentUser() user: AuthenticatedUser, @Query() query: unknown): Promise<KnowledgeListResponse> {
    const ctx = await instanceBaseContext(this.knowledge, user.id, user.isInstanceAdmin);
    return this.knowledge.listBase(ctx.baseId, parseOrBadRequest(ListKnowledgeQuery, query));
  }

  @Get(":entryId")
  async get(@CurrentUser() user: AuthenticatedUser, @Param("entryId", UuidPipe) entryId: string, @Query() query: unknown): Promise<KnowledgeEntryDetail> {
    const ctx = await instanceBaseContext(this.knowledge, user.id, user.isInstanceAdmin);
    return this.knowledge.detailInBase(ctx.baseId, entryId, parseOrBadRequest(GetKnowledgeQuery, query).asOf);
  }

  @Post()
  @UseGuards(InstanceAdminGuard)
  async create(@CurrentUser() user: AuthenticatedUser, @ZodBody(CreateKnowledgeEntryRequest) body: CreateKnowledgeEntryRequest): Promise<KnowledgeEntryDetail> {
    return this.knowledge.create(await instanceBaseContext(this.knowledge, user.id, true), body);
  }

  @Put(":entryId")
  @UseGuards(InstanceAdminGuard)
  async update(
    @CurrentUser() user: AuthenticatedUser,
    @Param("entryId", UuidPipe) entryId: string,
    @ZodBody(UpdateKnowledgeEntryRequest) body: UpdateKnowledgeEntryRequest,
  ): Promise<KnowledgeEntryDetail> {
    return this.knowledge.update(await instanceBaseContext(this.knowledge, user.id, true), entryId, body);
  }

  @Post(":entryId/approve")
  @HttpCode(200)
  @UseGuards(InstanceAdminGuard)
  async approve(@CurrentUser() user: AuthenticatedUser, @Param("entryId", UuidPipe) entryId: string): Promise<KnowledgeEntryDetail> {
    return this.knowledge.approve(await instanceBaseContext(this.knowledge, user.id, true), entryId);
  }

  @Post(":entryId/reject")
  @HttpCode(200)
  @UseGuards(InstanceAdminGuard)
  async reject(
    @CurrentUser() user: AuthenticatedUser,
    @Param("entryId", UuidPipe) entryId: string,
    @ZodBody(RejectKnowledgeRequest) body: RejectKnowledgeRequest,
  ): Promise<KnowledgeEntryDetail> {
    return this.knowledge.reject(await instanceBaseContext(this.knowledge, user.id, true), entryId, body.reason);
  }
}
