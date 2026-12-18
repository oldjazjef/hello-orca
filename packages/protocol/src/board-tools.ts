import { z } from "zod";
import { BOARD_COORD_MAX, BOARD_NAME_MAX, BOARD_OPS_MAX, BoardCreateOp, BoardName, BoardDeleteOp, BoardOpsResponse, BoardReplyOp, BoardResponse, BoardSummary, BoardUpdateOp } from "./board.js";
import { FilePath, StagedFileName } from "./files.js";

// Board tools for agents in the runner. Like Files, the host executes them itself over HTTP
// (`/api/host/jobs/:jobId/board…`); the host puts the image of `board_view` in the job's staging folder.

export const BoardToolName = z.enum(["board_read", "board_view", "board_edit", "board_create"]);
export type BoardToolName = z.infer<typeof BoardToolName>;

/** Longest edge of the `board_view` image in pixels. */
export const BOARD_VIEW_MAX_PIXELS = 1600;

const Coord = z.number().min(-BOARD_COORD_MAX).max(BOARD_COORD_MAX);

/** Region in world coordinates. */
export const BoardRegion = z.object({ x: Coord, y: Coord, w: z.number().min(1).max(BOARD_COORD_MAX), h: z.number().min(1).max(BOARD_COORD_MAX) });
export type BoardRegion = z.infer<typeof BoardRegion>;

/**
 * Which board of the project a tool works on: its name (case-insensitive) or ID. Without it the default board (the
 * project's first board). Older hosts drop the field and always use the default board.
 */
export const BoardSelector = z.string().trim().min(1).max(BOARD_NAME_MAX).describe("Board name or ID; without it the project's first board");
/** Query parameter with the `BoardSelector` on the host endpoints. */
export const BOARD_SELECTOR_PARAM = "board";

/** Input of `board_read`. */
export const BoardReadInput = z.object({ board: BoardSelector.optional() });
export type BoardReadInput = z.infer<typeof BoardReadInput>;

/** Input of `board_view`: without arguments the whole board, otherwise a region or the surroundings of specific elements. */
export const BoardViewInput = z.object({
  board: BoardSelector.optional(),
  region: BoardRegion.optional(),
  elementIds: z.array(z.uuid()).min(1).max(200).optional(),
});
export type BoardViewInput = z.infer<typeof BoardViewInput>;

/** Input of the MCP tool `board_view`: additionally an optional path in the container where the PNG is saved. */
export const BoardViewToolInput = BoardViewInput.extend({ saveTo: z.string().min(1).max(4096).optional() });
export type BoardViewToolInput = z.infer<typeof BoardViewToolInput>;

/** Put an image from Files on the board (for agents): `path` in Files, width optional (height by aspect ratio). */
export const BoardAddImageOp = z.object({
  op: z.literal("add_image"),
  path: FilePath,
  x: Coord,
  y: Coord,
  w: z.number().min(8).max(BOARD_COORD_MAX).optional(),
});
export type BoardAddImageOp = z.infer<typeof BoardAddImageOp>;

export const AgentBoardOp = z.discriminatedUnion("op", [BoardCreateOp, BoardUpdateOp, BoardDeleteOp, BoardReplyOp, BoardAddImageOp]);
export type AgentBoardOp = z.infer<typeof AgentBoardOp>;

/** Input of `board_edit`: operations that apply together or not at all. */
export const BoardEditInput = z.object({ board: BoardSelector.optional(), ops: z.array(AgentBoardOp).min(1).max(BOARD_OPS_MAX) });
export type BoardEditInput = z.infer<typeof BoardEditInput>;

/**
 * Input of `board_create`: a new, empty board in the project (e.g. one per topic). The name must be unique in the
 * project (case-insensitive); the agent then works on it with `board` = this name.
 */
export const BoardCreateInput = z.object({ name: BoardName.describe("Name of the new board, unique in the project") });
export type BoardCreateInput = z.infer<typeof BoardCreateInput>;

export const BoardToolCall = z.discriminatedUnion("tool", [
  z.object({ tool: z.literal("board_read"), input: BoardReadInput }),
  z.object({ tool: z.literal("board_view"), input: BoardViewInput }),
  z.object({ tool: z.literal("board_edit"), input: BoardEditInput }),
  z.object({ tool: z.literal("board_create"), input: BoardCreateInput }),
]);
export type BoardToolCall = z.infer<typeof BoardToolCall>;

/** Result of `board_read`: the board and all boards of the project (so the agent can pick another one). */
export const BoardReadResult = z.object({ tool: z.literal("board_read"), board: BoardResponse, boards: z.array(BoardSummary).default([]) });
export type BoardReadResult = z.infer<typeof BoardReadResult>;

/** Result of `board_view`: the PNG is in the staging folder as `staged`; `region` is the region shown. */
export const BoardViewResult = z.object({ tool: z.literal("board_view"), staged: StagedFileName, region: BoardRegion, width: z.number().int(), height: z.number().int() });
export type BoardViewResult = z.infer<typeof BoardViewResult>;

export const BoardEditResult = z.object({ tool: z.literal("board_edit"), result: BoardOpsResponse });
export type BoardEditResult = z.infer<typeof BoardEditResult>;

/** Result of `board_create`: the new board and all boards of the project. */
export const BoardCreateResult = z.object({ tool: z.literal("board_create"), board: BoardSummary, boards: z.array(BoardSummary).default([]) });
export type BoardCreateResult = z.infer<typeof BoardCreateResult>;

/** Header of the `…/board/view` response with the region shown as JSON (`BoardRegion`). */
export const BOARD_REGION_HEADER = "x-orca-board-region";
