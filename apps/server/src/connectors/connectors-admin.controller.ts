import { Controller, Delete, Get, HttpCode, Param, Post, UseGuards } from "@nestjs/common";
import { ApproveConnectorRequest, type ConnectorInfo, type ConnectorListResponse, ConnectorId } from "@orca/protocol";
import { InstanceAdminGuard } from "../admin/admin.guard.js";
import { CurrentUser } from "../auth/current-user.decorator.js";
import type { AuthenticatedUser } from "../auth/request-user.js";
import { parseOrBadRequest, ZodBody } from "../common/zod-validation.pipe.js";
import { ConnectorRegistryService } from "./connector-registry.service.js";

/**
 * The connectors of the instance (instance admins only): the ones that ship with hello-orca and the external ones that an admin
 * approved with the exact package spec, version and integrity hash. Nothing external runs before it is approved here.
 */
@Controller("knowledge/connectors")
@UseGuards(InstanceAdminGuard)
export class ConnectorsAdminController {
  constructor(private readonly registry: ConnectorRegistryService) {}

  @Get()
  async list(): Promise<ConnectorListResponse> {
    return { connectors: await this.registry.list() };
  }

  @Post("approve")
  @HttpCode(200)
  approve(@CurrentUser() user: AuthenticatedUser, @ZodBody(ApproveConnectorRequest) body: ApproveConnectorRequest): Promise<ConnectorInfo> {
    return this.registry.approve({ id: user.id, name: user.displayName }, body);
  }

  @Delete(":connectorId")
  @HttpCode(204)
  async revoke(@Param("connectorId") connectorId: string): Promise<void> {
    await this.registry.revoke(parseOrBadRequest(ConnectorId, connectorId));
  }
}
