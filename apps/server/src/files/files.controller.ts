import { Controller, Delete, Get, HttpCode, Param, Put, Query, Req, Res, UseGuards } from "@nestjs/common";
import { ChatUploadQuery, ListFilesQuery, type OkResponse, type ProjectFile, type ProjectFileListResponse, UploadFileQuery } from "@orca/protocol";
import type { Request, Response } from "express";
import { z } from "zod";
import { BinaryUpload } from "../common/json-only.guard.js";
import { UuidPipe } from "../common/uuid.pipe.js";
import { parseOrBadRequest } from "../common/zod-validation.pipe.js";
import { Membership, WorkspaceAccessGuard, type WorkspaceMembership } from "../workspaces/workspace-access.guard.js";
import { FilesService } from "./files.service.js";
import { sendFile } from "./send-file.js";

const DownloadQuery = z.object({ download: z.enum(["0", "1"]).optional() });

/**
 * Files of a project for humans: list, upload (`PUT …/files/content?path=…`, body = bytes,
 * `Content-Type: application/octet-stream` and header `x-orca-upload`), download and delete. Any member of the workspace.
 */
@Controller("workspaces/:workspaceId/projects/:projectId/files")
@UseGuards(WorkspaceAccessGuard)
export class FilesController {
  constructor(private readonly files: FilesService) {}

  @Get()
  list(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string, @Query() query: unknown): Promise<ProjectFileListResponse> {
    const { prefix } = parseOrBadRequest(ListFilesQuery, query);
    return this.files.listForMember(membership.workspaceId, projectId, prefix);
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
    const { download } = parseOrBadRequest(DownloadQuery, query);
    sendFile(response, await this.files.downloadForMember(membership.workspaceId, projectId, fileId), download === "1");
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
