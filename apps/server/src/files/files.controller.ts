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
 * Ablage eines Projekts für Menschen: Liste, Upload (`PUT …/files/content?path=…`, Body = Bytes,
 * `Content-Type: application/octet-stream` und Header `x-orca-upload`), Download und Löschen. Jedes Mitglied des Workspaces.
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
 * Upload aus dem Chat: `PUT …/chat-uploads?name=<Dateiname>`, Body = Bytes wie bei der Ablage. Der Server legt die Datei
 * unter `chat/…` in der Ablage ab; die Antwort-ID geht als `fileIds` mit der Nachricht mit. Jedes Mitglied des Workspaces.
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
