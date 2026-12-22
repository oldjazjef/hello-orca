import { Body, Controller, HttpCode, Param, Post, UseGuards } from "@nestjs/common";
import { MoveFilesRequest, type MoveFilesResponse } from "@orca/protocol";
import { UuidPipe } from "../common/uuid.pipe.js";
import { parseOrBadRequest } from "../common/zod-validation.pipe.js";
import { Membership, WorkspaceAccessGuard, type WorkspaceMembership } from "../workspaces/workspace-access.guard.js";
import { FileMovesService } from "./file-moves.service.js";

/** Renames and moves files and folders: `POST …/files/move` with `{ items }`; all or none. Any member of the workspace. */
@Controller("workspaces/:workspaceId/projects/:projectId/files/move")
@UseGuards(WorkspaceAccessGuard)
export class FileMovesController {
  constructor(private readonly moves: FileMovesService) {}

  @Post()
  @HttpCode(200)
  move(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string, @Body() body: unknown): Promise<MoveFilesResponse> {
    return this.moves.moveByMember(membership.workspaceId, projectId, membership.userId, parseOrBadRequest(MoveFilesRequest, body).items);
  }
}
