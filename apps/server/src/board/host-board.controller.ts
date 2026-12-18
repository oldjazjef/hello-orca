import { Body, Controller, Get, HttpCode, Param, Post, Query, Res, UseGuards } from "@nestjs/common";
import { type AgentBoardResponse, BOARD_REGION_HEADER, BoardEditInput, type BoardOpsResponse, BoardRefInput, BoardRegion } from "@orca/protocol";
import type { Response } from "express";
import { z } from "zod";
import { Public } from "../auth/public.decorator.js";
import { UuidPipe } from "../common/uuid.pipe.js";
import { parseOrBadRequest } from "../common/zod-validation.pipe.js";
import { FilesService } from "../files/files.service.js";
import { AuthenticatedHost, HostAuthGuard } from "../files/host-auth.guard.js";
import { BoardService } from "./board.service.js";

/** Query of `…/board` and `…/board/ops`: optionally the board (ID or name). */
const RefQuery = z.object({ board: BoardRefInput });

/** Query of `…/board/view`: region (all four values) or element IDs (comma-separated). */
const ViewQuery = z
  .object({
    x: z.coerce.number().optional(),
    y: z.coerce.number().optional(),
    w: z.coerce.number().optional(),
    h: z.coerce.number().optional(),
    ids: z.string().max(200 * 37).optional(),
    board: BoardRefInput,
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

/**
 * Boards for a host's agents: the host executes a job's MCP tools `board_read`, `board_view` and `board_edit`
 * via these endpoints; `?board=` (ID or name) picks the board, without it the most recently changed one. Only for jobs that run on a runner of this host. Changes carry the job's agent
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
  async read(@AuthenticatedHost() hostId: string, @Param("jobId", UuidPipe) jobId: string, @Query() query: unknown): Promise<AgentBoardResponse> {
    const { board } = parseOrBadRequest(RefQuery, query);
    const job = await this.files.liveJobOfHost(hostId, jobId, "board");
    return this.board.readByJob(job, board);
  }

  @Post("ops")
  @HttpCode(200)
  async edit(@AuthenticatedHost() hostId: string, @Param("jobId", UuidPipe) jobId: string, @Query() query: unknown, @Body() body: unknown): Promise<BoardOpsResponse> {
    const input = parseOrBadRequest(BoardEditInput, body);
    // The board may come in the body (new hosts) or as query parameter.
    const board = input.board ?? parseOrBadRequest(RefQuery, query).board;
    return this.board.applyByJob(await this.files.liveJobOfHost(hostId, jobId, "board"), board, input.ops);
  }

  @Get("view")
  async view(@AuthenticatedHost() hostId: string, @Param("jobId", UuidPipe) jobId: string, @Query() query: unknown, @Res() response: Response): Promise<void> {
    const { region, ids, board } = parseOrBadRequest(ViewQuery, query);
    const job = await this.files.liveJobOfHost(hostId, jobId, "board");
    const image = await this.board.viewByJob(job, board, region, ids);
    response.setHeader("content-type", "image/png");
    response.setHeader("cache-control", "no-store");
    response.setHeader(BOARD_REGION_HEADER, JSON.stringify(image.region));
    response.end(image.png);
  }
}
