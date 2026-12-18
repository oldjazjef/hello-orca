import { Body, Controller, Get, HttpCode, Param, Post, Query, Res, UseGuards } from "@nestjs/common";
import { BOARD_REGION_HEADER, BoardCreateInput, BoardEditInput, type BoardListResponse, type BoardOpsResponse, BoardRegion, type BoardResponse, BoardSelector, type BoardSummary } from "@orca/protocol";
import type { Response } from "express";
import { z } from "zod";
import { Public } from "../auth/public.decorator.js";
import { UuidPipe } from "../common/uuid.pipe.js";
import { parseOrBadRequest } from "../common/zod-validation.pipe.js";
import { FilesService } from "../files/files.service.js";
import { AuthenticatedHost, HostAuthGuard } from "../files/host-auth.guard.js";
import { BoardService } from "./board.service.js";

/** Query of `…/board/view`: region (all four values) or element IDs (comma-separated). */
const ViewQuery = z
  .object({
    x: z.coerce.number().optional(),
    y: z.coerce.number().optional(),
    w: z.coerce.number().optional(),
    h: z.coerce.number().optional(),
    ids: z.string().max(200 * 37).optional(),
    board: BoardSelector.optional(),
  })
  .transform((query, ctx) => {
    const ids = query.ids === undefined || query.ids === "" ? undefined : query.ids.split(",");
    if (ids !== undefined && !ids.every((id) => z.uuid().safeParse(id).success)) {
      ctx.addIssue({ code: "custom", message: "Invalid element ID." });
    }
    const hasRegion = query.x !== undefined || query.y !== undefined || query.w !== undefined || query.h !== undefined;
    const region = hasRegion ? BoardRegion.safeParse({ x: query.x, y: query.y, w: query.w, h: query.h }) : undefined;
    if (region !== undefined && !region.success) {
      ctx.addIssue({ code: "custom", message: "The region needs x, y, w and h (w and h at least 1)." });
    }
    return { region: region?.success === true ? region.data : undefined, ids, board: query.board };
  });

/** Query of `…/board`: which board (name or ID); without it the default board. */
const ReadQuery = z.object({ board: BoardSelector.optional() });

/**
 * Boards for a host's agents: the host executes a job's MCP tools `board_read`, `board_view`, `board_edit` and
 * `board_create` via these endpoints. Only for jobs that run on a runner of this host. Changes carry the job's agent
 * as author.
 */
@Controller("host/jobs/:jobId/board")
@Public()
@UseGuards(HostAuthGuard)
export class HostBoardController {
  constructor(
    private readonly board: BoardService,
    private readonly files: FilesService,
  ) {}

  @Get()
  async read(@AuthenticatedHost() hostId: string, @Param("jobId", UuidPipe) jobId: string, @Query() query: unknown): Promise<BoardResponse> {
    const { board } = parseOrBadRequest(ReadQuery, query);
    const job = await this.files.liveJobOfHost(hostId, jobId, "board");
    return this.board.board((await this.board.select(job.projectId, board)).id);
  }

  /** All boards of the project (for `board_read`, so the agent can pick another board). */
  @Get("list")
  async list(@AuthenticatedHost() hostId: string, @Param("jobId", UuidPipe) jobId: string): Promise<BoardListResponse> {
    const job = await this.files.liveJobOfHost(hostId, jobId, "board");
    return { boards: await this.board.summaries(job.projectId) };
  }

  /** New, empty board (`board_create`), e.g. one per topic. */
  @Post("boards")
  async create(@AuthenticatedHost() hostId: string, @Param("jobId", UuidPipe) jobId: string, @Body() body: unknown): Promise<BoardSummary> {
    const { name } = parseOrBadRequest(BoardCreateInput, body);
    const job = await this.files.liveJobOfHost(hostId, jobId, "board");
    return this.board.create(job.projectId, name);
  }

  @Post("ops")
  @HttpCode(200)
  async edit(@AuthenticatedHost() hostId: string, @Param("jobId", UuidPipe) jobId: string, @Body() body: unknown): Promise<BoardOpsResponse> {
    const { board, ops } = parseOrBadRequest(BoardEditInput, body);
    return this.board.applyByJob(await this.files.liveJobOfHost(hostId, jobId, "board"), board, ops);
  }

  @Get("view")
  async view(@AuthenticatedHost() hostId: string, @Param("jobId", UuidPipe) jobId: string, @Query() query: unknown, @Res() response: Response): Promise<void> {
    const { region, ids, board } = parseOrBadRequest(ViewQuery, query);
    const job = await this.files.liveJobOfHost(hostId, jobId, "board");
    const target = await this.board.selectForView(job.projectId, board, ids);
    const image = await this.board.view(job.projectId, target.id, region, ids);
    response.setHeader("content-type", "image/png");
    response.setHeader("cache-control", "no-store");
    response.setHeader(BOARD_REGION_HEADER, JSON.stringify(image.region));
    response.end(image.png);
  }
}
