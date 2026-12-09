import { Controller, Delete, Get, HttpCode, Param, Patch, Post, UseGuards } from "@nestjs/common";
import {
  type CreateRegistrationTokenResponse,
  EnrollHostRequest,
  type EnrollHostResponse,
  type Host,
  type HostListResponse,
  type LoginFlow,
  type OkResponse,
  StartLoginRequest,
  SubmitLoginCodeRequest,
  UpdateHostRequest,
} from "@orca/protocol";
import { Public } from "../auth/public.decorator.js";
import { UuidPipe } from "../common/uuid.pipe.js";
import { ZodBody } from "../common/zod-validation.pipe.js";
import { Membership, WorkspaceAccessGuard, type WorkspaceMembership } from "../workspaces/workspace-access.guard.js";
import { HostLoginsService } from "./host-logins.service.js";
import { HostsService } from "./hosts.service.js";

/** Hosts eines Workspaces; jedes Mitglied darf einen Token erzeugen und die Liste sehen, ändern nur der Besitzer; widerrufen dürfen ihn auch Owner und Admins. */
@Controller("workspaces/:workspaceId/hosts")
@UseGuards(WorkspaceAccessGuard)
export class HostsController {
  constructor(
    private readonly hosts: HostsService,
    private readonly logins: HostLoginsService,
  ) {}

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

  /** Anmeldung einer CLI auf dem Host starten (nur Besitzer). */
  @Post(":hostId/logins")
  startLogin(
    @Membership() membership: WorkspaceMembership,
    @Param("hostId", UuidPipe) hostId: string,
    @ZodBody(StartLoginRequest) body: StartLoginRequest,
  ): Promise<LoginFlow> {
    return this.logins.start(membership, hostId, body.provider);
  }

  /** Anmeldungen neu prüfen, z. B. nach einer Anmeldung im Terminal (nur Besitzer). */
  @Post(":hostId/logins/recheck")
  @HttpCode(200)
  recheckLogins(@Membership() membership: WorkspaceMembership, @Param("hostId", UuidPipe) hostId: string): Promise<OkResponse> {
    return this.logins.recheck(membership, hostId);
  }

  @Get(":hostId/logins/:flowId")
  loginFlow(@Membership() membership: WorkspaceMembership, @Param("hostId", UuidPipe) hostId: string, @Param("flowId", UuidPipe) flowId: string): Promise<LoginFlow> {
    return this.logins.get(membership, hostId, flowId);
  }

  @Post(":hostId/logins/:flowId/code")
  @HttpCode(200)
  submitLoginCode(
    @Membership() membership: WorkspaceMembership,
    @Param("hostId", UuidPipe) hostId: string,
    @Param("flowId", UuidPipe) flowId: string,
    @ZodBody(SubmitLoginCodeRequest) body: SubmitLoginCodeRequest,
  ): Promise<LoginFlow> {
    return this.logins.submitCode(membership, hostId, flowId, body.code);
  }

  @Delete(":hostId/logins/:flowId")
  @HttpCode(200)
  cancelLogin(@Membership() membership: WorkspaceMembership, @Param("hostId", UuidPipe) hostId: string, @Param("flowId", UuidPipe) flowId: string): Promise<LoginFlow> {
    return this.logins.cancel(membership, hostId, flowId);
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
