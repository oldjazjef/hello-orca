import { Controller, Delete, Get, Param, Put, Query, Req, Res, UseGuards } from "@nestjs/common";
import { FileByPathQuery, ListFilesQuery, type ProjectFile, type ProjectFileListResponse, UploadFileQuery } from "@orca/protocol";
import type { Request, Response } from "express";
import { Public } from "../auth/public.decorator.js";
import { BinaryUpload } from "../common/json-only.guard.js";
import { UuidPipe } from "../common/uuid.pipe.js";
import { parseOrBadRequest } from "../common/zod-validation.pipe.js";
import { FilesService } from "./files.service.js";
import { AuthenticatedHost, HostAuthGuard } from "./host-auth.guard.js";
import { sendFile } from "./send-file.js";

/**
 * Files for a host's agents: the host executes a job's MCP tools `list_files`, `read_file`, `write_file` and `delete_file`
 * via these endpoints. Only for jobs that run on a runner of this host.
 */
@Controller("host/jobs/:jobId/files")
@Public()
@UseGuards(HostAuthGuard)
export class HostFilesController {
  constructor(private readonly files: FilesService) {}

  @Get()
  async list(@AuthenticatedHost() hostId: string, @Param("jobId", UuidPipe) jobId: string, @Query() query: unknown): Promise<ProjectFileListResponse> {
    const { prefix } = parseOrBadRequest(ListFilesQuery, query);
    return this.files.listForJob(await this.files.liveJobOfHost(hostId, jobId, "scratchpad"), prefix);
  }

  @Get("content")
  async download(@AuthenticatedHost() hostId: string, @Param("jobId", UuidPipe) jobId: string, @Query() query: unknown, @Res() response: Response): Promise<void> {
    const { path } = parseOrBadRequest(FileByPathQuery, query);
    const job = await this.files.liveJobOfHost(hostId, jobId, "scratchpad");
    sendFile(response, await this.files.downloadForJob(job, path), true);
  }

  @Put("content")
  @BinaryUpload()
  async upload(@AuthenticatedHost() hostId: string, @Param("jobId", UuidPipe) jobId: string, @Query() query: unknown, @Req() request: Request): Promise<ProjectFile> {
    const { path } = parseOrBadRequest(UploadFileQuery, query);
    return this.files.writeByJob(await this.files.liveJobOfHost(hostId, jobId, "scratchpad"), path, request);
  }

  @Delete("content")
  async remove(@AuthenticatedHost() hostId: string, @Param("jobId", UuidPipe) jobId: string, @Query() query: unknown): Promise<ProjectFile> {
    const { path } = parseOrBadRequest(FileByPathQuery, query);
    return this.files.removeByJob(await this.files.liveJobOfHost(hostId, jobId, "scratchpad"), path);
  }
}
