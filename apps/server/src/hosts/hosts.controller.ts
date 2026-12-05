import { Controller, Delete, Get, HttpCode, Param, Patch, Post, UseGuards } from "@nestjs/common";
import {
  type CreateRegistrationTokenResponse,
  EnrollHostRequest,
  type EnrollHostResponse,
  type Host,
  type HostListResponse,
  type OkResponse,
  UpdateHostRequest,
} from "@orca/protocol";
import { Public } from "../auth/public.decorator.js";
import { UuidPipe } from "../common/uuid.pipe.js";
import { ZodBody } from "../common/zod-validation.pipe.js";
import { Membership, WorkspaceAccessGuard, type WorkspaceMembership } from "../workspaces/workspace-access.guard.js";
import { HostsService } from "./hosts.service.js";

/** Hosts eines Workspaces; jedes Mitglied darf einen Token erzeugen und die Liste sehen, ändern nur der Besitzer. */
@Controller("workspaces/:workspaceId/hosts")
@UseGuards(WorkspaceAccessGuard)
export class HostsController {
  constructor(private readonly hosts: HostsService) {}

  @Post("registration-tokens")
  createRegistrationToken(@Membership() membership: WorkspaceMembership): Promise<CreateRegistrationTokenResponse> {
    return this.hosts.createRegistrationToken(membership);
  }

  @Get()
  async list(@Membership() membership: WorkspaceMembership): Promise<HostListResponse> {
    return { hosts: await this.hosts.list(membership.workspaceId) };
  }

  @Patch(":hostId")
  update(
    @Membership() membership: WorkspaceMembership,
    @Param("hostId", UuidPipe) hostId: string,
    @ZodBody(UpdateHostRequest) body: UpdateHostRequest,
  ): Promise<Host> {
    return this.hosts.update(membership, hostId, body);
  }

  @Delete(":hostId")
  @HttpCode(200)
  revoke(@Membership() membership: WorkspaceMembership, @Param("hostId", UuidPipe) hostId: string): Promise<OkResponse> {
    return this.hosts.revoke(membership, hostId);
  }
}

/** Öffentlicher Beitritt: `orca-host join` hat keine Session, der einmalige Registrierungs-Token ist die Berechtigung. */
@Controller("hosts")
export class HostEnrollmentController {
  constructor(private readonly hosts: HostsService) {}

  @Public()
  @Post("enroll")
  enroll(@ZodBody(EnrollHostRequest) body: EnrollHostRequest): Promise<EnrollHostResponse> {
    return this.hosts.enroll(body);
  }
}
