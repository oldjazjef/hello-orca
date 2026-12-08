import { Body, Controller, Get, HttpCode, Param, Post, Query, UseGuards } from "@nestjs/common";
import { BoardChangesQuery, type BoardChangesResponse, BoardOpsInput, type BoardOpsResponse, type BoardResponse } from "@orca/protocol";
import { UuidPipe } from "../common/uuid.pipe.js";
import { parseOrBadRequest } from "../common/zod-validation.pipe.js";
import { Membership, WorkspaceAccessGuard, type WorkspaceMembership } from "../workspaces/workspace-access.guard.js";
import { BoardService } from "./board.service.js";

/** Board (Kreativboard) eines Projekts für Menschen: lesen, Änderungen seit einer Version, Operationen. Jedes Mitglied. */
@Controller("workspaces/:workspaceId/projects/:projectId/board")
@UseGuards(WorkspaceAccessGuard)
export class BoardController {
  constructor(private readonly board: BoardService) {}

  @Get()
  get(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string): Promise<BoardResponse> {
    return this.board.getForMember(membership.workspaceId, projectId);
  }

  @Get("changes")
  changes(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string, @Query() query: unknown): Promise<BoardChangesResponse> {
    const { since } = parseOrBadRequest(BoardChangesQuery, query);
    return this.board.changesForMember(membership.workspaceId, projectId, since);
  }

  @Post("ops")
  @HttpCode(200)
  apply(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string, @Body() body: unknown): Promise<BoardOpsResponse> {
    const { ops } = parseOrBadRequest(BoardOpsInput, body);
    return this.board.applyByMember(membership.workspaceId, projectId, membership.userId, ops);
  }
}
