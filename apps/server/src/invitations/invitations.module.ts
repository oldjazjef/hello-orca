import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { InvitationLinksController, WorkspaceInvitationsController } from "./invitations.controller.js";
import { InvitationsService } from "./invitations.service.js";

@Module({ imports: [AuthModule], controllers: [WorkspaceInvitationsController, InvitationLinksController], providers: [InvitationsService] })
export class InvitationsModule {}
