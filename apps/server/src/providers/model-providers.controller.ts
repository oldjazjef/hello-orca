import { Controller, Delete, Get, HttpCode, Param, Post, Put, UseGuards } from "@nestjs/common";
import { type ModelProvider, ModelProviderInput, type ModelProviderListResponse, type OkResponse } from "@orca/protocol";
import { UuidPipe } from "../common/uuid.pipe.js";
import { ZodBody } from "../common/zod-validation.pipe.js";
import { MANAGER_ROLES, Membership, RequireRole, WorkspaceAccessGuard, type WorkspaceMembership } from "../workspaces/workspace-access.guard.js";
import { ModelProvidersService } from "./model-providers.service.js";

/** Model providers of a workspace (FR-PROV-01): all members see them (without keys) to choose them, owners and admins manage them. */
@Controller("workspaces/:workspaceId/model-providers")
@UseGuards(WorkspaceAccessGuard)
export class ModelProvidersController {
  constructor(private readonly providers: ModelProvidersService) {}

  @Get()
  async list(@Membership() membership: WorkspaceMembership): Promise<ModelProviderListResponse> {
    return { providers: await this.providers.list(membership.workspaceId) };
  }

  @Post()
  @RequireRole(...MANAGER_ROLES)
  create(@Membership() membership: WorkspaceMembership, @ZodBody(ModelProviderInput) body: ModelProviderInput): Promise<ModelProvider> {
    return this.providers.create(membership, body);
  }

  @Put(":providerId")
  @RequireRole(...MANAGER_ROLES)
  update(
    @Membership() membership: WorkspaceMembership,
    @Param("providerId", UuidPipe) providerId: string,
    @ZodBody(ModelProviderInput) body: ModelProviderInput,
  ): Promise<ModelProvider> {
    return this.providers.update(membership, providerId, body);
  }

  @Delete(":providerId")
  @HttpCode(200)
  @RequireRole(...MANAGER_ROLES)
  remove(@Membership() membership: WorkspaceMembership, @Param("providerId", UuidPipe) providerId: string): Promise<OkResponse> {
    return this.providers.remove(membership, providerId);
  }
}
