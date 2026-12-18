import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query, UseGuards } from "@nestjs/common";
import {
  BoardChangesQuery,
  type BoardChangesResponse,
  type BoardListResponse,
  BoardOpsInput,
  type BoardOpsResponse,
  type BoardResponse,
  type BoardSummary,
  CreateBoardRequest,
  RenameBoardRequest,
} from "@orca/protocol";
import { UuidPipe } from "../common/uuid.pipe.js";
import { parseOrBadRequest } from "../common/zod-validation.pipe.js";
import { Membership, WorkspaceAccessGuard, type WorkspaceMembership } from "../workspaces/workspace-access.guard.js";
import { BoardService } from "./board.service.js";

/** Boards of a project for humans: list, create, rename, delete; read, changes since a version, operations. Any member. */
@Controller("workspaces/:workspaceId/projects/:projectId/boards")
@UseGuards(WorkspaceAccessGuard)
export class BoardsController {
  constructor(private readonly board: BoardService) {}

  @Get()
  async list(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string): Promise<BoardListResponse> {
    return { boards: await this.board.listForMember(membership.workspaceId, projectId) };
  }

  @Post()
  create(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string, @Body() body: unknown): Promise<BoardSummary> {
    const { name } = parseOrBadRequest(CreateBoardRequest, body);
    return this.board.createForMember(membership.workspaceId, projectId, name);
  }

  @Patch(":boardId")
  rename(
    @Membership() membership: WorkspaceMembership,
    @Param("projectId", UuidPipe) projectId: string,
    @Param("boardId", UuidPipe) boardId: string,
    @Body() body: unknown,
  ): Promise<BoardSummary> {
    const { name } = parseOrBadRequest(RenameBoardRequest, body);
    return this.board.renameForMember(membership.workspaceId, projectId, boardId, name);
  }

  @Delete(":boardId")
  @HttpCode(204)
  remove(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string, @Param("boardId", UuidPipe) boardId: string): Promise<void> {
    return this.board.deleteForMember(membership.workspaceId, projectId, boardId);
  }

  @Get(":boardId")
  get(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string, @Param("boardId", UuidPipe) boardId: string): Promise<BoardResponse> {
    return this.board.getForMember(membership.workspaceId, projectId, boardId);
  }

  @Get(":boardId/changes")
  changes(
    @Membership() membership: WorkspaceMembership,
    @Param("projectId", UuidPipe) projectId: string,
    @Param("boardId", UuidPipe) boardId: string,
    @Query() query: unknown,
  ): Promise<BoardChangesResponse> {
    const { since } = parseOrBadRequest(BoardChangesQuery, query);
    return this.board.changesForMember(membership.workspaceId, projectId, boardId, since);
  }

  @Post(":boardId/ops")
  @HttpCode(200)
  apply(
    @Membership() membership: WorkspaceMembership,
    @Param("projectId", UuidPipe) projectId: string,
    @Param("boardId", UuidPipe) boardId: string,
    @Body() body: unknown,
  ): Promise<BoardOpsResponse> {
    const { ops } = parseOrBadRequest(BoardOpsInput, body);
    return this.board.applyByMember(membership.workspaceId, projectId, boardId, membership.userId, ops);
  }
}

/** The default board under the old path (one board per project), for clients that do not know several boards yet. */
@Controller("workspaces/:workspaceId/projects/:projectId/board")
@UseGuards(WorkspaceAccessGuard)
export class BoardController {
  constructor(private readonly board: BoardService) {}

  @Get()
  get(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string): Promise<BoardResponse> {
    return this.board.getForMember(membership.workspaceId, projectId, undefined);
  }

  @Get("changes")
  changes(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string, @Query() query: unknown): Promise<BoardChangesResponse> {
    const { since } = parseOrBadRequest(BoardChangesQuery, query);
    return this.board.changesForMember(membership.workspaceId, projectId, undefined, since);
  }

  @Post("ops")
  @HttpCode(200)
  apply(@Membership() membership: WorkspaceMembership, @Param("projectId", UuidPipe) projectId: string, @Body() body: unknown): Promise<BoardOpsResponse> {
    const { ops } = parseOrBadRequest(BoardOpsInput, body);
    return this.board.applyByMember(membership.workspaceId, projectId, undefined, membership.userId, ops);
  }
}
