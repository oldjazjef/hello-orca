import { Controller, Delete, Get, Param, Post } from "@nestjs/common";
import { type AccessTokenListResponse, CreateAccessTokenRequest, type CreateAccessTokenResponse, type OkResponse } from "@orca/protocol";
import { CurrentUser } from "../auth/current-user.decorator.js";
import type { AuthenticatedUser } from "../auth/request-user.js";
import { UuidPipe } from "../common/uuid.pipe.js";
import { ZodBody } from "../common/zod-validation.pipe.js";
import { AccessTokensService } from "./access-tokens.service.js";

/** The signed-in user's personal access tokens. */
@Controller("access-tokens")
export class AccessTokensController {
  constructor(private readonly tokens: AccessTokensService) {}

  @Get()
  list(@CurrentUser() user: AuthenticatedUser): Promise<AccessTokenListResponse> {
    return this.tokens.list(user.id);
  }

  @Post()
  create(@CurrentUser() user: AuthenticatedUser, @ZodBody(CreateAccessTokenRequest) body: CreateAccessTokenRequest): Promise<CreateAccessTokenResponse> {
    return this.tokens.create(user.id, body);
  }

  @Delete(":tokenId")
  revoke(@CurrentUser() user: AuthenticatedUser, @Param("tokenId", UuidPipe) tokenId: string): Promise<OkResponse> {
    return this.tokens.revoke(user.id, tokenId);
  }
}
