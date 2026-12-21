import { Controller, HttpCode, Param, Post, Query, Headers } from "@nestjs/common";
import { type KnowledgeWebhookResponse, WEBHOOK_TOKEN_HEADER } from "@orca/protocol";
import { Public } from "../auth/public.decorator.js";
import { AnyContentType } from "../common/json-only.guard.js";
import { UuidPipe } from "../common/uuid.pipe.js";
import { ConnectorSyncService } from "./connector-sync.service.js";

/**
 * Webhook of a source: the source system calls it when something changed. Authenticated by the source's secret token
 * (header `x-orca-webhook-token` or query parameter `token`), compared in constant time; syncs started this way are debounced.
 * The request body is not used.
 */
@Controller("knowledge/sources/:sourceId/webhook")
@Public()
export class KnowledgeWebhookController {
  constructor(private readonly sync: ConnectorSyncService) {}

  @Post()
  @HttpCode(202)
  @AnyContentType()
  webhook(@Param("sourceId", UuidPipe) sourceId: string, @Headers(WEBHOOK_TOKEN_HEADER) header: string | undefined, @Query("token") query: unknown): Promise<KnowledgeWebhookResponse> {
    return this.sync.webhook(sourceId, header ?? (typeof query === "string" ? query : undefined));
  }
}
