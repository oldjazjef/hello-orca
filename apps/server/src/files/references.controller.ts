import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, UseGuards } from "@nestjs/common";
import { AddReferenceImageRequest, type OkResponse, type ProjectReference, type ProjectReferenceListResponse, ReferenceSheet, ReferenceSlug } from "@orca/protocol";
import { UuidPipe } from "../common/uuid.pipe.js";
import { parseOrBadRequest } from "../common/zod-validation.pipe.js";
import { Membership, WorkspaceAccessGuard, type WorkspaceMembership } from "../workspaces/workspace-access.guard.js";
import { ReferencesService } from "./references.service.js";

/**
 * References of a project for humans: list, save a sheet (`PUT …/references/:slug`, body = `ReferenceSheet`) and delete
 * a whole reference. Images go through Files (`PUT …/files/content?path=references/<slug>/<name>`). Any member.
 */
@Controller("workspaces/:workspaceId/projects/:projectId/references")
@UseGuards(WorkspaceAccessGuard)
export class ReferencesController {
  constructor(private readonly references: ReferencesService) {}

  @Get()
  list(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string): Promise<ProjectReferenceListResponse> {
    return this.references.listForMember(membership.workspaceId, projectId);
  }

  @Put(":slug")
  save(
    @Membership() membership: WorkspaceMembership,
    @Param("projectId", UuidPipe) projectId: string,
    @Param("slug") slug: string,
    @Body() body: unknown,
  ): Promise<ProjectReference> {
    return this.references.saveSheetByMember(membership.workspaceId, projectId, membership.userId, parseOrBadRequest(ReferenceSlug, slug), parseOrBadRequest(ReferenceSheet, body));
  }

  /** Copies an image from Files into the reference (e.g. an approved image from a review). */
  @Post(":slug/images")
  @HttpCode(200)
  addImage(
    @Membership() membership: WorkspaceMembership,
    @Param("projectId", UuidPipe) projectId: string,
    @Param("slug") slug: string,
    @Body() body: unknown,
  ): Promise<ProjectReference> {
    const { fileId } = parseOrBadRequest(AddReferenceImageRequest, body);
    return this.references.addImageByMember(membership.workspaceId, projectId, membership.userId, parseOrBadRequest(ReferenceSlug, slug), fileId);
  }

  @Delete(":slug")
  @HttpCode(200)
  async remove(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string, @Param("slug") slug: string): Promise<OkResponse> {
    await this.references.removeByMember(membership.workspaceId, projectId, parseOrBadRequest(ReferenceSlug, slug));
    return { ok: true };
  }
}
