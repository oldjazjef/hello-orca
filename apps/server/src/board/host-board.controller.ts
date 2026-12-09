import { Body, Controller, Get, HttpCode, Param, Post, Query, Res, UseGuards } from "@nestjs/common";
import { BOARD_REGION_HEADER, BoardEditInput, type BoardOpsResponse, BoardRegion, type BoardResponse } from "@orca/protocol";
import type { Response } from "express";
import { z } from "zod";
import { Public } from "../auth/public.decorator.js";
import { UuidPipe } from "../common/uuid.pipe.js";
import { parseOrBadRequest } from "../common/zod-validation.pipe.js";
import { FilesService } from "../files/files.service.js";
import { AuthenticatedHost, HostAuthGuard } from "../files/host-auth.guard.js";
import { BoardService } from "./board.service.js";

/** Query von `…/board/view`: Ausschnitt (alle vier Werte) oder Element-IDs (Komma-getrennt). */
const ViewQuery = z
  .object({
    x: z.coerce.number().optional(),
    y: z.coerce.number().optional(),
    w: z.coerce.number().optional(),
    h: z.coerce.number().optional(),
    ids: z.string().max(200 * 37).optional(),
  })
  .transform((query, ctx) => {
    const ids = query.ids === undefined || query.ids === "" ? undefined : query.ids.split(",");
    if (ids !== undefined && !ids.every((id) => z.uuid().safeParse(id).success)) {
      ctx.addIssue({ code: "custom", message: "Ungültige Element-ID." });
    }
    const hasRegion = query.x !== undefined || query.y !== undefined || query.w !== undefined || query.h !== undefined;
    const region = hasRegion ? BoardRegion.safeParse({ x: query.x, y: query.y, w: query.w, h: query.h }) : undefined;
    if (region !== undefined && !region.success) {
      ctx.addIssue({ code: "custom", message: "Der Ausschnitt braucht x, y, w und h (w und h mindestens 1)." });
    }
    return { region: region?.success === true ? region.data : undefined, ids };
  });

/**
 * Board für die Agents eines Hosts: Der Host führt die MCP-Werkzeuge `board_read`, `board_view` und `board_edit` eines Jobs
 * über diese Endpunkte aus. Nur für Jobs, die auf einem Runner dieses Hosts laufen. Änderungen tragen den Agent des Jobs
 * als Urheber.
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
  async read(@AuthenticatedHost() hostId: string, @Param("jobId", UuidPipe) jobId: string): Promise<BoardResponse> {
    const job = await this.files.liveJobOfHost(hostId, jobId, "board");
    return this.board.board(job.projectId);
  }

  @Post("ops")
  @HttpCode(200)
  async edit(@AuthenticatedHost() hostId: string, @Param("jobId", UuidPipe) jobId: string, @Body() body: unknown): Promise<BoardOpsResponse> {
    const { ops } = parseOrBadRequest(BoardEditInput, body);
    return this.board.applyByJob(await this.files.liveJobOfHost(hostId, jobId, "board"), ops);
  }

  @Get("view")
  async view(@AuthenticatedHost() hostId: string, @Param("jobId", UuidPipe) jobId: string, @Query() query: unknown, @Res() response: Response): Promise<void> {
    const { region, ids } = parseOrBadRequest(ViewQuery, query);
    const job = await this.files.liveJobOfHost(hostId, jobId, "board");
    const image = await this.board.view(job.projectId, region, ids);
    response.setHeader("content-type", "image/png");
    response.setHeader("cache-control", "no-store");
    response.setHeader(BOARD_REGION_HEADER, JSON.stringify(image.region));
    response.end(image.png);
  }
}
