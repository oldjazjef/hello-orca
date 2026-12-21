import { Controller, Get, HttpCode, Param, Post, Put, Query, UseGuards } from "@nestjs/common";
import {
  CreateKnowledgeEntryRequest,
  type KnowledgeEntryDetail,
  KnowledgeGraphQuery,
  type KnowledgeGraphResponse,
  type KnowledgeListResponse,
  ListKnowledgeQuery,
  RejectKnowledgeRequest,
  UpdateKnowledgeEntryRequest,
} from "@orca/protocol";
import { CurrentUser } from "../auth/current-user.decorator.js";
import type { AuthenticatedUser } from "../auth/request-user.js";
import { UuidPipe } from "../common/uuid.pipe.js";
import { parseOrBadRequest, ZodBody } from "../common/zod-validation.pipe.js";
import { InstanceAdminGuard } from "../admin/admin.guard.js";
import { MANAGER_ROLES, Membership, RequireRole, WorkspaceAccessGuard, type WorkspaceMembership } from "../workspaces/workspace-access.guard.js";
import { instanceBaseContext, workspaceBaseContext } from "./knowledge-api.service.js";
import { KnowledgeInsightService } from "./knowledge-insight.service.js";
import { KnowledgeService } from "./knowledge.service.js";

/** The knowledge base of a workspace: all members read, owners and admins write and review. */
@Controller("workspaces/:workspaceId/knowledge")
@UseGuards(WorkspaceAccessGuard)
export class WorkspaceKnowledgeController {
  constructor(
    private readonly knowledge: KnowledgeService,
    private readonly insight: KnowledgeInsightService,
  ) {}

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
  async get(@Membership() membership: WorkspaceMembership, @Param("entryId", UuidPipe) entryId: string): Promise<KnowledgeEntryDetail> {
    const ctx = await workspaceBaseContext(this.knowledge, membership);
    return this.knowledge.detailInBase(ctx.baseId, entryId);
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
  ) {}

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
  async get(@CurrentUser() user: AuthenticatedUser, @Param("entryId", UuidPipe) entryId: string): Promise<KnowledgeEntryDetail> {
    const ctx = await instanceBaseContext(this.knowledge, user.id, user.isInstanceAdmin);
    return this.knowledge.detailInBase(ctx.baseId, entryId);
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
