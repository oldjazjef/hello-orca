import { z } from "zod";
import { BOARD_COORD_MAX, BOARD_OPS_MAX, BoardCreateOp, BoardDeleteOp, BoardOpsResponse, BoardReplyOp, BoardResponse, BoardUpdateOp } from "./board.js";
import { FilePath, StagedFileName } from "./files.js";

// Werkzeuge des Boards für Agents im Runner. Wie die Ablage führt sie der Host selbst per HTTP aus
// (`/api/host/jobs/:jobId/board…`); das Bild von `board_view` legt der Host in den Bereitstellungsordner des Jobs.

export const BoardToolName = z.enum(["board_read", "board_view", "board_edit"]);
export type BoardToolName = z.infer<typeof BoardToolName>;

/** Grösste Kante des Bilds von `board_view` in Pixeln. */
export const BOARD_VIEW_MAX_PIXELS = 1600;

const Coord = z.number().min(-BOARD_COORD_MAX).max(BOARD_COORD_MAX);

/** Ausschnitt in Weltkoordinaten. */
export const BoardRegion = z.object({ x: Coord, y: Coord, w: z.number().min(1).max(BOARD_COORD_MAX), h: z.number().min(1).max(BOARD_COORD_MAX) });
export type BoardRegion = z.infer<typeof BoardRegion>;

/** Eingabe von `board_read`. */
export const BoardReadInput = z.object({});
export type BoardReadInput = z.infer<typeof BoardReadInput>;

/** Eingabe von `board_view`: ohne Angabe das ganze Board, sonst ein Ausschnitt oder die Umgebung bestimmter Elemente. */
export const BoardViewInput = z.object({
  region: BoardRegion.optional(),
  elementIds: z.array(z.uuid()).min(1).max(200).optional(),
});
export type BoardViewInput = z.infer<typeof BoardViewInput>;

/** Eingabe des MCP-Werkzeugs `board_view`: zusätzlich optional ein Pfad im Container, unter dem das PNG gespeichert wird. */
export const BoardViewToolInput = BoardViewInput.extend({ saveTo: z.string().min(1).max(4096).optional() });
export type BoardViewToolInput = z.infer<typeof BoardViewToolInput>;

/** Bild aus der Ablage auf das Board legen (für Agents): `path` in der Ablage, Breite optional (Höhe nach Seitenverhältnis). */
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

/** Eingabe von `board_edit`: Operationen, die zusammen oder gar nicht gelten. */
export const BoardEditInput = z.object({ ops: z.array(AgentBoardOp).min(1).max(BOARD_OPS_MAX) });
export type BoardEditInput = z.infer<typeof BoardEditInput>;

export const BoardToolCall = z.discriminatedUnion("tool", [
  z.object({ tool: z.literal("board_read"), input: BoardReadInput }),
  z.object({ tool: z.literal("board_view"), input: BoardViewInput }),
  z.object({ tool: z.literal("board_edit"), input: BoardEditInput }),
]);
export type BoardToolCall = z.infer<typeof BoardToolCall>;

export const BoardReadResult = z.object({ tool: z.literal("board_read"), board: BoardResponse });
export type BoardReadResult = z.infer<typeof BoardReadResult>;

/** Ergebnis von `board_view`: das PNG liegt als `staged` im Bereitstellungsordner; `region` ist der gezeigte Ausschnitt. */
export const BoardViewResult = z.object({ tool: z.literal("board_view"), staged: StagedFileName, region: BoardRegion, width: z.number().int(), height: z.number().int() });
export type BoardViewResult = z.infer<typeof BoardViewResult>;

export const BoardEditResult = z.object({ tool: z.literal("board_edit"), result: BoardOpsResponse });
export type BoardEditResult = z.infer<typeof BoardEditResult>;

/** Header der Antwort von `…/board/view` mit dem gezeigten Ausschnitt als JSON (`BoardRegion`). */
export const BOARD_REGION_HEADER = "x-orca-board-region";
