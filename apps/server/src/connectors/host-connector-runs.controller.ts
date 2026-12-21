import { BadRequestException, Controller, HttpCode, PayloadTooLargeException, Param, Post, Req, UseGuards } from "@nestjs/common";
import { CONNECTOR_DOCUMENT_BATCH_BYTES_MAX, ConnectorDocumentBatch, type ConnectorDocumentBatchResponse, ConnectorRunFinish } from "@orca/protocol";
import type { Request } from "express";
import { Public } from "../auth/public.decorator.js";
import { BinaryUpload } from "../common/json-only.guard.js";
import { UuidPipe } from "../common/uuid.pipe.js";
import { parseOrBadRequest, ZodBody } from "../common/zod-validation.pipe.js";
import { AuthenticatedHost, HostAuthGuard } from "../files/host-auth.guard.js";
import { ConnectorSyncService } from "./connector-sync.service.js";
import { readBodyText } from "./connector-util.js";

/**
 * The host's way to hand in what a connector run found: documents (bytes over HTTP with the host token, never over the WebSocket)
 * and the end of the run. Only for runs that were sent to this host. The document batch is JSON sent as `application/octet-stream`
 * with the `x-orca-upload` header because it can be larger than the limit for ordinary JSON requests.
 */
@Controller("host/connector-runs/:runId")
@Public()
@UseGuards(HostAuthGuard)
export class HostConnectorRunsController {
  constructor(private readonly sync: ConnectorSyncService) {}

  @Post("documents")
  @HttpCode(200)
  @BinaryUpload()
  async documents(@AuthenticatedHost() hostId: string, @Param("runId", UuidPipe) runId: string, @Req() request: Request): Promise<ConnectorDocumentBatchResponse> {
    const text = await readBodyText(request, CONNECTOR_DOCUMENT_BATCH_BYTES_MAX);
    if (text === undefined) {
      throw new PayloadTooLargeException(`A batch of documents may be at most ${String(CONNECTOR_DOCUMENT_BATCH_BYTES_MAX)} bytes.`);
    }
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new BadRequestException("The body is not valid JSON.");
    }
    return this.sync.ingest(hostId, runId, parseOrBadRequest(ConnectorDocumentBatch, json).documents);
  }

  @Post("finish")
  @HttpCode(204)
  async finish(@AuthenticatedHost() hostId: string, @Param("runId", UuidPipe) runId: string, @ZodBody(ConnectorRunFinish) body: ConnectorRunFinish): Promise<void> {
    await this.sync.finish(hostId, runId, body);
  }
}
