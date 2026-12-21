import { Controller, Get, Put, UseGuards } from "@nestjs/common";
import { type EmbeddingSettings, UpdateEmbeddingSettingsRequest } from "@orca/protocol";
import { InstanceAdminGuard } from "../admin/admin.guard.js";
import { ZodBody } from "../common/zod-validation.pipe.js";
import { KnowledgeEmbeddingsService } from "./knowledge-embeddings.service.js";

/** Semantic search of the instance: whether the database supports it and which model provider embeds (instance admins). */
@Controller("admin/knowledge/embeddings")
@UseGuards(InstanceAdminGuard)
export class KnowledgeEmbeddingsController {
  constructor(private readonly embeddings: KnowledgeEmbeddingsService) {}

  @Get()
  settings(): Promise<EmbeddingSettings> {
    return this.embeddings.settings();
  }

  @Put()
  update(@ZodBody(UpdateEmbeddingSettingsRequest) body: UpdateEmbeddingSettingsRequest): Promise<EmbeddingSettings> {
    return this.embeddings.update(body);
  }
}
