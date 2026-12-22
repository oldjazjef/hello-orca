import { Body, Controller, Delete, Get, HttpCode, Post, Param, Put, Query, Req, Res, UseGuards } from "@nestjs/common";
import { ChatUploadQuery, type FilesQuota, UpdateFilesQuotaRequest, FilesArchiveRequest, ListFilesQuery, type OkResponse, type ProjectFile, type ProjectFileListResponse, UploadFileQuery } from "@orca/protocol";
import type { Request, Response } from "express";
import { z } from "zod";
import { BinaryUpload } from "../common/json-only.guard.js";
import { UuidPipe } from "../common/uuid.pipe.js";
import { parseOrBadRequest } from "../common/zod-validation.pipe.js";
import { MANAGER_ROLES, Membership, RequireRole, WorkspaceAccessGuard, type WorkspaceMembership } from "../workspaces/workspace-access.guard.js";
import { FilesService } from "./files.service.js";
import { ReferencesService } from "./references.service.js";
import { sendFile, sendThumbnail } from "./send-file.js";
import { canThumbnail } from "./thumbnail.js";
import { zipStream } from "./zip-stream.js";

/** `w`: deliver a PNG preview of an image at most this many pixels wide (board, lists). */
const DownloadQuery = z.object({ download: z.enum(["0", "1"]).optional(), w: z.coerce.number().int().min(16).max(1600).optional() });

/**
 * Files of a project for humans: list, upload (`PUT …/files/content?path=…`, body = bytes,
 * `Content-Type: application/octet-stream` and header `x-orca-upload`), download and delete. Any member of the workspace.
 */
@Controller("workspaces/:workspaceId/projects/:projectId/files")
@UseGuards(WorkspaceAccessGuard)
export class FilesController {
  constructor(
    private readonly files: FilesService,
    private readonly references: ReferencesService,
  ) {}

  @Get()
  async list(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string, @Query() query: unknown): Promise<ProjectFileListResponse> {
    const { prefix } = parseOrBadRequest(ListFilesQuery, query);
    const list = await this.files.listForMember(membership.workspaceId, projectId, prefix);
    return { ...list, references: await this.references.usesOf(projectId, list.files) };
  }

  /** Space limit of the project's Files and its use. Any member of the workspace. */
  @Get("quota")
  quota(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string): Promise<FilesQuota> {
    return this.files.quotaForMember(membership.workspaceId, projectId);
  }

  /** Sets the space limit (`{ quotaBytes }`, `null` = instance default). Owners and admins only. */
  @Put("quota")
  @RequireRole(...MANAGER_ROLES)
  setQuota(
    @Membership() membership: WorkspaceMembership,
    @Param("projectId", UuidPipe) projectId: string,
    @Body() body: unknown,
  ): Promise<FilesQuota> {
    const { quotaBytes } = parseOrBadRequest(UpdateFilesQuotaRequest, body);
    return this.files.setQuota(membership.workspaceId, projectId, quotaBytes);
  }

  @Put("content")
  @BinaryUpload()
  upload(
    @Membership() membership: WorkspaceMembership,
    @Param("projectId", UuidPipe) projectId: string,
    @Query() query: unknown,
    @Req() request: Request,
  ): Promise<ProjectFile> {
    const { path } = parseOrBadRequest(UploadFileQuery, query);
    return this.files.uploadByMember(membership.workspaceId, projectId, membership.userId, path, request);
  }

  @Get(":fileId/content")
  async download(
    @Membership() membership: WorkspaceMembership,
    @Param("projectId", UuidPipe) projectId: string,
    @Param("fileId", UuidPipe) fileId: string,
    @Query() query: unknown,
    @Res() response: Response,
  ): Promise<void> {
    const { download, w } = parseOrBadRequest(DownloadQuery, query);
    const file = await this.files.downloadForMember(membership.workspaceId, projectId, fileId);
    if (w !== undefined && download !== "1" && canThumbnail(file.file.mimeType)) {
      await sendThumbnail(response, file, w);
      return;
    }
    sendFile(response, file, download === "1");
  }

  /** ZIP download of a selection: `POST …/files/archive` with `{ fileIds, folders }`; the archive is streamed. */
  @Post("archive")
  @HttpCode(200)
  async archive(
    @Membership() membership: WorkspaceMembership,
    @Param("projectId", UuidPipe) projectId: string,
    @Body() body: unknown,
    @Res() response: Response,
  ): Promise<void> {
    const selection = parseOrBadRequest(FilesArchiveRequest, body);
    const sources = await this.files.archiveForMember(membership.workspaceId, projectId, selection);
    response.setHeader("Content-Type", "application/zip");
    response.setHeader("Content-Disposition", 'attachment; filename="hello-orca-files.zip"');
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Cache-Control", "private, no-store");
    try {
      for await (const chunk of zipStream(sources)) {
        if (response.destroyed) {
          return;
        }
        if (!response.write(chunk)) {
          await new Promise<void>((resolve) => {
            response.once("drain", resolve);
            response.once("close", resolve);
          });
        }
      }
      response.end();
    } catch {
      response.destroy();
    }
  }

  @Delete(":fileId")
  @HttpCode(200)
  async remove(
    @Membership() membership: WorkspaceMembership,
    @Param("projectId", UuidPipe) projectId: string,
    @Param("fileId", UuidPipe) fileId: string,
  ): Promise<OkResponse> {
    await this.files.removeByMember(membership.workspaceId, projectId, fileId);
    return { ok: true };
  }
}

/**
 * Upload from the chat: `PUT …/chat-uploads?name=<file name>`, body = bytes as with Files. The server stores the file
 * under `chat/…` in Files; the answer's ID goes along with the message as `fileIds`. Any member of the workspace.
 */
@Controller("workspaces/:workspaceId/projects/:projectId/chat-uploads")
@UseGuards(WorkspaceAccessGuard)
export class ChatUploadsController {
  constructor(private readonly files: FilesService) {}

  @Put()
  @BinaryUpload()
  upload(
    @Membership() membership: WorkspaceMembership,
    @Param("projectId", UuidPipe) projectId: string,
    @Query() query: unknown,
    @Req() request: Request,
  ): Promise<ProjectFile> {
    const { name } = parseOrBadRequest(ChatUploadQuery, query);
    return this.files.uploadChatFile(membership.workspaceId, projectId, membership.userId, name, request);
  }
}
