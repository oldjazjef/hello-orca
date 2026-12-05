import { Body, Controller, Delete, Get, HttpCode, Param, Post, Req, Res, UseGuards } from "@nestjs/common";
import {
  AcceptInvitationJoinRequest,
  type AcceptInvitationResponse,
  CreateInvitationRequest,
  type CreateInvitationResponse,
  type Invitation,
  InvitationRegistration,
  type InvitationListResponse,
  type InvitationPreview,
} from "@orca/protocol";
import type { Request, Response } from "express";
import type { AuthenticatedUser } from "../auth/request-user.js";
import { Public } from "../auth/public.decorator.js";
import { SessionCookieService } from "../auth/session-cookie.service.js";
import { SessionService } from "../auth/session.service.js";
import { UuidPipe } from "../common/uuid.pipe.js";
import { parseOrBadRequest, ZodBody } from "../common/zod-validation.pipe.js";
import { MANAGER_ROLES, Membership, RequireRole, WorkspaceAccessGuard, type WorkspaceMembership } from "../workspaces/workspace-access.guard.js";
import { InvitationsService } from "./invitations.service.js";

/** Einladungen verwalten (Owner/Admin). */
@Controller("workspaces/:workspaceId/invitations")
@UseGuards(WorkspaceAccessGuard)
@RequireRole(...MANAGER_ROLES)
export class WorkspaceInvitationsController {
  constructor(private readonly invitations: InvitationsService) {}

  /** Gibt den vollständigen Link einmalig zurück; der Token ist danach nirgends mehr lesbar. */
  @Post()
  create(@Membership() membership: WorkspaceMembership, @ZodBody(CreateInvitationRequest) body: CreateInvitationRequest): Promise<CreateInvitationResponse> {
    return this.invitations.create(membership, body);
  }

  @Get()
  list(@Membership() membership: WorkspaceMembership): Promise<InvitationListResponse> {
    return this.invitations.list(membership.workspaceId);
  }

  @Delete(":invitationId")
  @HttpCode(200)
  revoke(@Membership() membership: WorkspaceMembership, @Param("invitationId", UuidPipe) invitationId: string): Promise<Invitation> {
    return this.invitations.revoke(membership, invitationId);
  }
}

/** Öffentliche Endpunkte rund um den Einladungslink; ob jemand angemeldet ist, wird optional aus dem Cookie gelesen. */
@Public()
@Controller("invitations")
export class InvitationLinksController {
  constructor(
    private readonly invitations: InvitationsService,
    private readonly sessions: SessionService,
    private readonly cookies: SessionCookieService,
  ) {}

  @Get(":token")
  async preview(@Param("token") token: string, @Req() request: Request): Promise<InvitationPreview> {
    return this.invitations.preview(token, await this.currentUser(request));
  }

  /** Angemeldet: tritt bei (Body `{}`). Nicht angemeldet: Body mit E-Mail, Name und Passwort legt das Konto an. */
  @Post(":token/accept")
  @HttpCode(200)
  async accept(
    @Param("token") token: string,
    @Body() body: unknown,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<AcceptInvitationResponse> {
    const user = await this.currentUser(request);
    if (user !== undefined) {
      parseOrBadRequest(AcceptInvitationJoinRequest, body);
      return (await this.invitations.acceptAsUser(token, user)).response;
    }
    const result = await this.invitations.acceptWithRegistration(token, parseOrBadRequest(InvitationRegistration, body));
    if (result.session !== undefined) {
      this.cookies.set(response, result.session.token, result.session.expiresAt);
    }
    return result.response;
  }

  private async currentUser(request: Request): Promise<AuthenticatedUser | undefined> {
    const sessionToken = this.cookies.read(request);
    return sessionToken === undefined ? undefined : (await this.sessions.authenticate(sessionToken))?.user;
  }
}
