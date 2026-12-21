import { Controller, Delete, Get, HttpCode, Param, Post, Put, Query, type StreamableFile, UseGuards } from "@nestjs/common";
import {
  AddKnowledgeEdgeRequest,
  AnswerKnowledgeHintRequest,
  BulkApproveKnowledgeRequest,
  type BulkApproveKnowledgeResponse,
  CreateKnowledgeEntryRequest,
  GetKnowledgeQuery,
  type KnowledgeBriefingJobResponse,
  type KnowledgeCoverage,
  type KnowledgeEntryDetail,
  KnowledgeExportQuery,
  type KnowledgeHealth,
  KnowledgeFromBoardElementRequest,
  KnowledgeFromMessageRequest,
  KnowledgeGraphQuery,
  type KnowledgeGraphResponse,
  type KnowledgeHint,
  KnowledgeStarterRequest,
  type KnowledgeStarterResponse,
  type KnowledgeStarterSuggestionsResponse,
  type KnowledgeTrace,
  type KnowledgeListResponse,
  type KnowledgeReviewCountResponse,
  type KnowledgeScanResponse,
  type KnowledgeSettings,
  ListKnowledgeQuery,
  MergeKnowledgeRequest,
  PromoteKnowledgeRequest,
  RejectKnowledgeRequest,
  UpdateKnowledgeEntryRequest,
  UpdateKnowledgeSettingsRequest,
} from "@orca/protocol";
import { CurrentUser } from "../auth/current-user.decorator.js";
import type { AuthenticatedUser } from "../auth/request-user.js";
import { UuidPipe } from "../common/uuid.pipe.js";
import { parseOrBadRequest, ZodBody } from "../common/zod-validation.pipe.js";
import { MANAGER_ROLES, Membership, RequireRole, WorkspaceAccessGuard, type WorkspaceMembership } from "../workspaces/workspace-access.guard.js";
import { KnowledgeApiService } from "./knowledge-api.service.js";

/**
 * The knowledge of a project: search and list (what the project sees), read, create, edit and the review actions.
 * Members read and propose; who may approve depends on the project's setting (owners and admins by default).
 * Settings and the scan are for owners and admins.
 */
@Controller("workspaces/:workspaceId/projects/:projectId/knowledge")
@UseGuards(WorkspaceAccessGuard)
export class KnowledgeController {
  constructor(private readonly knowledge: KnowledgeApiService) {}

  @Get()
  list(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string, @Query() query: unknown): Promise<KnowledgeListResponse> {
    return this.knowledge.list(membership, projectId, parseOrBadRequest(ListKnowledgeQuery, query));
  }

  @Get("review-count")
  reviewCount(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string): Promise<KnowledgeReviewCountResponse> {
    return this.knowledge.reviewCount(membership, projectId);
  }

  @Get("settings")
  settings(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string): Promise<KnowledgeSettings> {
    return this.knowledge.settings(membership, projectId);
  }

  @Put("settings")
  @RequireRole(...MANAGER_ROLES)
  updateSettings(
    @Membership() membership: WorkspaceMembership,
    @Param("projectId", UuidPipe) projectId: string,
    @ZodBody(UpdateKnowledgeSettingsRequest) body: UpdateKnowledgeSettingsRequest,
  ): Promise<KnowledgeSettings> {
    return this.knowledge.updateSettings(membership, projectId, body);
  }

  /** Starts a job that reads the repositories and the chat and proposes entries. */
  @Post("scan")
  @HttpCode(200)
  @RequireRole(...MANAGER_ROLES)
  scan(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string): Promise<KnowledgeScanResponse> {
    return this.knowledge.scan(membership, projectId);
  }

  /** The health score of the project's knowledge, with its parts and the daily history. */
  @Get("health")
  health(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string): Promise<KnowledgeHealth> {
    return this.knowledge.healthOf(membership, projectId);
  }

  /** The knowledge the project sees as an Obsidian vault (ZIP). */
  @Get("export.zip")
  @RequireRole(...MANAGER_ROLES)
  export(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string, @Query() query: unknown): Promise<StreamableFile> {
    return this.knowledge.exportProject(membership, projectId, parseOrBadRequest(KnowledgeExportQuery, query).includeProposed);
  }

  /** The graph of what the project sees: nodes, edges and metrics (clusters, density, gaps, contradictions, staleness, bridges). */
  @Get("graph")
  graph(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string, @Query() query: unknown): Promise<KnowledgeGraphResponse> {
    return this.knowledge.graph(membership, projectId, parseOrBadRequest(KnowledgeGraphQuery, query));
  }

  /** The requirements the project sees, each open, implemented or tested. */
  @Get("coverage")
  coverage(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string): Promise<KnowledgeCoverage> {
    return this.knowledge.coverage(membership, projectId);
  }

  /** Rules and decisions of other bases that fit this project (for the project starter). */
  @Get("starter-suggestions")
  starterSuggestions(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string): Promise<KnowledgeStarterSuggestionsResponse> {
    return this.knowledge.starterSuggestions(membership, projectId);
  }

  /** Copies the chosen rules and decisions into the project. */
  @Post("starter")
  @HttpCode(200)
  @RequireRole(...MANAGER_ROLES)
  starter(
    @Membership() membership: WorkspaceMembership,
    @Param("projectId", UuidPipe) projectId: string,
    @ZodBody(KnowledgeStarterRequest) body: KnowledgeStarterRequest,
  ): Promise<KnowledgeStarterResponse> {
    return this.knowledge.starter(membership, projectId, body.entryIds);
  }

  /** Starts a job that explains the project from its knowledge; the result appears in the chat. */
  @Post("briefing")
  @HttpCode(200)
  briefing(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string): Promise<KnowledgeBriefingJobResponse> {
    return this.knowledge.briefing(membership, projectId);
  }

  /** Answers a knowledge question in the chat: apply, no, or never for this project. */
  @Post("hints/:hintId/answer")
  @HttpCode(200)
  answerHint(
    @Membership() membership: WorkspaceMembership,
    @Param("projectId", UuidPipe) projectId: string,
    @Param("hintId", UuidPipe) hintId: string,
    @ZodBody(AnswerKnowledgeHintRequest) body: AnswerKnowledgeHintRequest,
  ): Promise<KnowledgeHint> {
    return this.knowledge.answerHint(membership, projectId, hintId, body);
  }

  @Post("from-board-element")
  fromBoardElement(
    @Membership() membership: WorkspaceMembership,
    @Param("projectId", UuidPipe) projectId: string,
    @ZodBody(KnowledgeFromBoardElementRequest) body: KnowledgeFromBoardElementRequest,
  ): Promise<KnowledgeEntryDetail> {
    return this.knowledge.fromBoardElement(membership, projectId, body);
  }

  @Post("from-message")
  fromMessage(
    @Membership() membership: WorkspaceMembership,
    @Param("projectId", UuidPipe) projectId: string,
    @ZodBody(KnowledgeFromMessageRequest) body: KnowledgeFromMessageRequest,
  ): Promise<KnowledgeEntryDetail> {
    return this.knowledge.fromMessage(membership, projectId, body);
  }

  @Post("bulk-approve")
  @HttpCode(200)
  bulkApprove(
    @Membership() membership: WorkspaceMembership,
    @Param("projectId", UuidPipe) projectId: string,
    @ZodBody(BulkApproveKnowledgeRequest) body: BulkApproveKnowledgeRequest,
  ): Promise<BulkApproveKnowledgeResponse> {
    return this.knowledge.bulkApprove(membership, projectId, body.ids);
  }

  @Post()
  create(
    @Membership() membership: WorkspaceMembership,
    @Param("projectId", UuidPipe) projectId: string,
    @ZodBody(CreateKnowledgeEntryRequest) body: CreateKnowledgeEntryRequest,
  ): Promise<KnowledgeEntryDetail> {
    return this.knowledge.create(membership, projectId, body);
  }

  @Get(":entryId")
  get(
    @Membership() membership: WorkspaceMembership,
    @Param("projectId", UuidPipe) projectId: string,
    @Param("entryId", UuidPipe) entryId: string,
    @Query() query: unknown,
  ): Promise<KnowledgeEntryDetail> {
    return this.knowledge.get(membership, projectId, entryId, parseOrBadRequest(GetKnowledgeQuery, query).asOf);
  }

  @Get(":entryId/trace")
  trace(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string, @Param("entryId", UuidPipe) entryId: string): Promise<KnowledgeTrace> {
    return this.knowledge.trace(membership, projectId, entryId);
  }

  @Put(":entryId")
  update(
    @Membership() membership: WorkspaceMembership,
    @Param("projectId", UuidPipe) projectId: string,
    @Param("entryId", UuidPipe) entryId: string,
    @ZodBody(UpdateKnowledgeEntryRequest) body: UpdateKnowledgeEntryRequest,
  ): Promise<KnowledgeEntryDetail> {
    return this.knowledge.update(membership, projectId, entryId, body);
  }

  @Post(":entryId/approve")
  @HttpCode(200)
  approve(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string, @Param("entryId", UuidPipe) entryId: string): Promise<KnowledgeEntryDetail> {
    return this.knowledge.approve(membership, projectId, entryId);
  }

  @Post(":entryId/approve-with-edit")
  @HttpCode(200)
  approveWithEdit(
    @Membership() membership: WorkspaceMembership,
    @Param("projectId", UuidPipe) projectId: string,
    @Param("entryId", UuidPipe) entryId: string,
    @ZodBody(UpdateKnowledgeEntryRequest) body: UpdateKnowledgeEntryRequest,
  ): Promise<KnowledgeEntryDetail> {
    return this.knowledge.approve(membership, projectId, entryId, body);
  }

  @Post(":entryId/reject")
  @HttpCode(200)
  reject(
    @Membership() membership: WorkspaceMembership,
    @Param("projectId", UuidPipe) projectId: string,
    @Param("entryId", UuidPipe) entryId: string,
    @ZodBody(RejectKnowledgeRequest) body: RejectKnowledgeRequest,
  ): Promise<KnowledgeEntryDetail> {
    return this.knowledge.reject(membership, projectId, entryId, body.reason);
  }

  @Post(":entryId/merge")
  @HttpCode(200)
  merge(
    @Membership() membership: WorkspaceMembership,
    @Param("projectId", UuidPipe) projectId: string,
    @Param("entryId", UuidPipe) entryId: string,
    @ZodBody(MergeKnowledgeRequest) body: MergeKnowledgeRequest,
  ): Promise<KnowledgeEntryDetail> {
    return this.knowledge.merge(membership, projectId, entryId, body.intoEntryId);
  }

  /** Moves an approved entry into the workspace's base (owners and admins) or the instance base (instance admins). */
  @Post(":entryId/promote")
  @HttpCode(200)
  @RequireRole(...MANAGER_ROLES)
  promote(
    @Membership() membership: WorkspaceMembership,
    @CurrentUser() user: AuthenticatedUser,
    @Param("projectId", UuidPipe) projectId: string,
    @Param("entryId", UuidPipe) entryId: string,
    @ZodBody(PromoteKnowledgeRequest) body: PromoteKnowledgeRequest,
  ): Promise<KnowledgeEntryDetail> {
    return this.knowledge.promote(membership, projectId, entryId, body.to, user.isInstanceAdmin);
  }

  @Post(":entryId/edges")
  addEdge(
    @Membership() membership: WorkspaceMembership,
    @Param("projectId", UuidPipe) projectId: string,
    @Param("entryId", UuidPipe) entryId: string,
    @ZodBody(AddKnowledgeEdgeRequest) body: AddKnowledgeEdgeRequest,
  ): Promise<KnowledgeEntryDetail> {
    return this.knowledge.addEdge(membership, projectId, entryId, body);
  }

  @Delete(":entryId/edges/:edgeId")
  removeEdge(
    @Membership() membership: WorkspaceMembership,
    @Param("projectId", UuidPipe) projectId: string,
    @Param("entryId", UuidPipe) entryId: string,
    @Param("edgeId", UuidPipe) edgeId: string,
  ): Promise<KnowledgeEntryDetail> {
    return this.knowledge.removeEdge(membership, projectId, entryId, edgeId);
  }
}
