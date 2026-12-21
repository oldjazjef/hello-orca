import { z } from "zod";
import { FileAuthor, FilePath } from "./files.js";
import { KnowledgeKind } from "./knowledge.js";
import { IsoTimestamp } from "./workspaces.js";

// Boards of a project: each one a free canvas like a whiteboard on which humans and agents draw,
// write, place notes and images and add comments. Every element is a small JSON object with
// world coordinates (pixels at 100 % zoom, y pointing down). Images are files in Files (prefix `board/`); the
// element only references the file.
//
// Writing always goes through operations (`BoardOp`): create, change, delete, reply to a comment. Each
// operation is logged as an event with a sequence number (`seq`); the live update comes from it
// (`boardChanged` over the project stream, the browser loads `…/board/changes?since=`) and the history "who did what".

/** Largest magnitude of a coordinate. */
export const BOARD_COORD_MAX = 1_000_000;
/** Maximum number of elements on a board. */
export const BOARD_ELEMENTS_MAX = 5000;
/** Maximum number of operations per request. */
export const BOARD_OPS_MAX = 200;
/** Maximum number of points of a stroke. */
export const BOARD_STROKE_POINTS_MAX = 4000;
/** Longest text of an element (text, note, comment, reply). */
export const BOARD_TEXT_MAX = 10_000;
/** Maximum number of replies to a comment. */
export const BOARD_REPLIES_MAX = 100;
/** How many history entries the server delivers with the board. */
export const BOARD_EVENTS_RECENT = 50;

/** Prefix of board images in Files. */
export const BOARD_FILES_PREFIX = "board/";

const Coord = z.number().min(-BOARD_COORD_MAX).max(BOARD_COORD_MAX);
/** Width/height of an element (lines and arrows may be negative, see `shape`). */
const Extent = z.number().min(-BOARD_COORD_MAX).max(BOARD_COORD_MAX);
const PositiveExtent = z.number().min(1).max(BOARD_COORD_MAX);

/** Color as `#rrggbb`. */
export const BoardColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, { error: "Specify the color as #rrggbb." }).transform((value) => value.toLowerCase());
export type BoardColor = z.infer<typeof BoardColor>;

/** Default color for strokes and text ("ink"); drawn light in dark mode. */
export const BOARD_INK = "#1e1e1e";

/** Colors of the toolbar (strokes, shapes, text). */
export const BOARD_PALETTE = [BOARD_INK, "#e03131", "#f08c00", "#2f9e44", "#1572a1", "#3fc1d6", "#9c36b5", "#868e96"] as const;
/** Background colors for notes (sticky notes). */
export const BOARD_NOTE_COLORS = ["#fff3bf", "#ffd8a8", "#d3f9d8", "#d0ebff", "#f3d9fa", "#ffe3e3"] as const;

const Text = z.string().max(BOARD_TEXT_MAX, { error: `At most ${String(BOARD_TEXT_MAX)} characters.` });
const NonEmptyText = z.string().trim().min(1, { error: "The text is empty." }).max(BOARD_TEXT_MAX, { error: `At most ${String(BOARD_TEXT_MAX)} characters.` });

/** A point of a stroke relative to `x`/`y` of the element: `[x, y]` or with pressure `[x, y, pressure]` (0 to 1). */
export const BoardPoint = z.union([z.tuple([Coord, Coord]), z.tuple([Coord, Coord, z.number().min(0).max(1)])]);
export type BoardPoint = z.infer<typeof BoardPoint>;

/** Freehand stroke (pen). */
export const BoardStrokeData = z.object({
  kind: z.literal("stroke"),
  x: Coord,
  y: Coord,
  points: z.array(BoardPoint).min(1).max(BOARD_STROKE_POINTS_MAX),
  color: BoardColor,
  /** Stroke width in pixels. */
  size: z.number().min(1).max(64),
});

/** Shape: rectangle and ellipse fill `w`×`h`; line and arrow go from (`x`,`y`) to (`x+w`,`y+h`). */
export const BoardShapeData = z.object({
  kind: z.literal("shape"),
  shape: z.enum(["rect", "ellipse", "line", "arrow"]),
  x: Coord,
  y: Coord,
  w: Extent,
  h: Extent,
  color: BoardColor,
  /** Fill color (rectangle and ellipse only); `null` = no fill. */
  fill: BoardColor.nullable().default(null),
  size: z.number().min(1).max(64),
});

/** Free text; `w` = wrap width, `null` = as wide as the text. */
export const BoardTextData = z.object({
  kind: z.literal("text"),
  x: Coord,
  y: Coord,
  w: PositiveExtent.nullable().default(null),
  text: NonEmptyText,
  fontSize: z.number().min(8).max(200),
  color: BoardColor,
});

/** Sticky note: colored rectangle with text. */
export const BoardNoteData = z.object({
  kind: z.literal("note"),
  x: Coord,
  y: Coord,
  w: PositiveExtent,
  h: PositiveExtent,
  text: Text,
  color: BoardColor,
});

/** Image from Files. `path` is filled in by the server from the file (reading aid for agents). */
export const BoardImageData = z.object({
  kind: z.literal("image"),
  x: Coord,
  y: Coord,
  w: PositiveExtent,
  h: PositiveExtent,
  fileId: z.uuid(),
  path: z.string().max(512).nullable().default(null),
});

/**
 * Card of a knowledge entry (stage 3): refers to an entry of the project's knowledge by ID. `title` and `entryKind` are filled in
 * by the server from the entry when the card is placed (and are what clients and the agents' image show); the entry itself is
 * the source of truth.
 */
export const BoardKnowledgeData = z.object({
  kind: z.literal("knowledge"),
  x: Coord,
  y: Coord,
  w: PositiveExtent.default(260),
  h: PositiveExtent.default(84),
  entryId: z.uuid(),
  entryKind: KnowledgeKind.default("fact"),
  title: z.string().max(200).default(""),
});

/** Reply to a comment. */
export const BoardReply = z.object({
  id: z.uuid(),
  author: FileAuthor,
  text: NonEmptyText,
  createdAt: IsoTimestamp,
});
export type BoardReply = z.infer<typeof BoardReply>;

/** Comment: a pin at (`x`,`y`) with text and replies. */
export const BoardCommentData = z.object({
  kind: z.literal("comment"),
  x: Coord,
  y: Coord,
  text: NonEmptyText,
  resolved: z.boolean().default(false),
  replies: z.array(BoardReply).max(BOARD_REPLIES_MAX).default([]),
});

/** Content of an element, discriminated by `kind`. */
export const BoardElementData = z.discriminatedUnion("kind", [BoardStrokeData, BoardShapeData, BoardTextData, BoardNoteData, BoardImageData, BoardCommentData, BoardKnowledgeData]);
export type BoardElementData = z.infer<typeof BoardElementData>;
export type BoardElementKind = BoardElementData["kind"];

export const BoardElementKindSchema = z.enum(["stroke", "shape", "text", "note", "image", "comment", "knowledge"]);

/** English names of the element kinds (history, agents). */
export const BOARD_KIND_LABELS: Readonly<Record<BoardElementKind, string>> = {
  stroke: "Drawing",
  shape: "Shape",
  text: "Text",
  note: "Note",
  image: "Image",
  comment: "Comment",
  knowledge: "Knowledge card",
};

/** Plural of the element kinds ("2 notes"). */
export const BOARD_KIND_PLURALS: Readonly<Record<BoardElementKind, string>> = {
  stroke: "Drawings",
  shape: "Shapes",
  text: "Texts",
  note: "Notes",
  image: "Images",
  comment: "Comments",
  knowledge: "Knowledge cards",
};

/** Short summary of a selection for humans, e.g. "2 notes, 1 image". */
export function boardSelectionSummary(kinds: readonly BoardElementKind[]): string {
  const counts = new Map<BoardElementKind, number>();
  for (const kind of kinds) {
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  return [...counts.entries()].map(([kind, n]) => `${String(n)} ${n === 1 ? BOARD_KIND_LABELS[kind] : BOARD_KIND_PLURALS[kind]}`).join(", ");
}

/** An element of the board with order (`z`, larger = further up) and authors. */
export const BoardElement = z.object({
  id: z.uuid(),
  z: z.number().int(),
  data: BoardElementData,
  createdBy: FileAuthor,
  updatedBy: FileAuthor,
  createdAt: IsoTimestamp,
  updatedAt: IsoTimestamp,
});
export type BoardElement = z.infer<typeof BoardElement>;

/** What an operation did (history). */
export const BoardAction = z.enum(["create", "update", "delete", "reply"]);
export type BoardAction = z.infer<typeof BoardAction>;

/** Entry in the board's history. */
export const BoardEvent = z.object({
  seq: z.number().int().min(1),
  action: BoardAction,
  elementId: z.uuid(),
  kind: BoardElementKindSchema,
  actor: FileAuthor,
  createdAt: IsoTimestamp,
});
export type BoardEvent = z.infer<typeof BoardEvent>;

/** Longest name of a board. */
export const BOARD_NAME_MAX = 80;
/** Maximum number of boards per project. */
export const BOARDS_MAX = 100;
/** Name of the board every project starts with. */
export const DEFAULT_BOARD_NAME = "Board";

/** Name of a board: trimmed, not empty, unique in the project (case-insensitive, checked by the server). */
export const BoardName = z
  .string()
  .trim()
  .min(1, { error: "The name is empty." })
  .max(BOARD_NAME_MAX, { error: `At most ${String(BOARD_NAME_MAX)} characters.` });

/** A board in the project's list. `version` = `seq` of its last event; `updatedAt` = last change (or creation). */
export const BoardSummary = z.object({
  id: z.uuid(),
  name: BoardName,
  elementCount: z.number().int().min(0),
  version: z.number().int().min(0),
  createdAt: IsoTimestamp,
  updatedAt: IsoTimestamp,
});
export type BoardSummary = z.infer<typeof BoardSummary>;

/** The boards of a project, oldest first (the first one is the default board, e.g. for images agents show in the chat). */
export const BoardListResponse = z.object({ boards: z.array(BoardSummary).min(1).max(BOARDS_MAX) });
export type BoardListResponse = z.infer<typeof BoardListResponse>;

/** New board. */
export const CreateBoardRequest = z.object({ name: BoardName });
export type CreateBoardRequest = z.infer<typeof CreateBoardRequest>;

/** Rename a board. */
export const RenameBoardRequest = z.object({ name: BoardName });
export type RenameBoardRequest = z.infer<typeof RenameBoardRequest>;

/** The whole board. `version` = `seq` of the last event (0 = empty, never changed). */
export const BoardResponse = z.object({
  /** Which board this is. */
  board: BoardSummary,
  version: z.number().int().min(0),
  elements: z.array(BoardElement).max(BOARD_ELEMENTS_MAX),
  /** The latest history entries, newest first. */
  events: z.array(BoardEvent).max(BOARD_EVENTS_RECENT),
});
export type BoardResponse = z.infer<typeof BoardResponse>;

/** Changes since a version: current version of the changed elements and the deleted IDs. */
export const BoardChangesResponse = z.object({
  version: z.number().int().min(0),
  elements: z.array(BoardElement).max(BOARD_ELEMENTS_MAX),
  deleted: z.array(z.uuid()).max(BOARD_ELEMENTS_MAX),
  /** New history entries since the version, newest first (at most `BOARD_EVENTS_RECENT`). */
  events: z.array(BoardEvent).max(BOARD_EVENTS_RECENT),
  /** `true` if the version is too old and the client should reload the whole board. */
  reset: z.boolean(),
});
export type BoardChangesResponse = z.infer<typeof BoardChangesResponse>;

export const BoardChangesQuery = z.object({ since: z.coerce.number().int().min(0) });
export type BoardChangesQuery = z.infer<typeof BoardChangesQuery>;

/**
 * Changes to an element. Only the given fields change; the server checks the result against the schema of the
 * element kind (e.g. a stroke has no `text`). `z: "front"`/`"back"` brings the element to the front or back respectively.
 */
export const BoardPatch = z
  .object({
    x: Coord,
    y: Coord,
    w: Extent.nullable(),
    h: Extent,
    text: Text,
    color: BoardColor,
    fill: BoardColor.nullable(),
    size: z.number().min(1).max(64),
    fontSize: z.number().min(8).max(200),
    points: z.array(BoardPoint).min(1).max(BOARD_STROKE_POINTS_MAX),
    shape: z.enum(["rect", "ellipse", "line", "arrow"]),
    resolved: z.boolean(),
    z: z.enum(["front", "back"]),
  })
  .partial()
  .strict();
export type BoardPatch = z.infer<typeof BoardPatch>;

/** New element. The client may assign `id` (e.g. for undo); without it the server assigns one. */
export const BoardCreateOp = z.object({ op: z.literal("create"), id: z.uuid().optional(), element: BoardElementData });
export const BoardUpdateOp = z.object({ op: z.literal("update"), id: z.uuid(), patch: BoardPatch });
export const BoardDeleteOp = z.object({ op: z.literal("delete"), id: z.uuid() });
/** Reply to a comment. */
export const BoardReplyOp = z.object({ op: z.literal("reply"), id: z.uuid(), text: NonEmptyText });

export const BoardOp = z.discriminatedUnion("op", [BoardCreateOp, BoardUpdateOp, BoardDeleteOp, BoardReplyOp]);
export type BoardOp = z.infer<typeof BoardOp>;

/** Several operations; they apply together or not at all. */
export const BoardOpsInput = z.object({ ops: z.array(BoardOp).min(1).max(BOARD_OPS_MAX) });
export type BoardOpsInput = z.infer<typeof BoardOpsInput>;

/** Result of operations: new version, current version of the affected elements and deleted IDs. */
export const BoardOpsResponse = z.object({
  version: z.number().int().min(0),
  elements: z.array(BoardElement).max(BOARD_OPS_MAX),
  deleted: z.array(z.uuid()).max(BOARD_OPS_MAX),
});
export type BoardOpsResponse = z.infer<typeof BoardOpsResponse>;

/** Path of a board image in Files: `board/<YYYY-MM-DD>/<short-id>-<name>`. */
export function boardImagePath(fileName: string, now: Date, shortId: string): FilePath {
  const date = now.toISOString().slice(0, 10);
  const cleaned = fileName
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .replace(/[^\w.-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, 80);
  return `${BOARD_FILES_PREFIX}${date}/${shortId}-${cleaned === "" ? "image" : cleaned}`;
}

/** Axis-aligned rectangle in world coordinates. */
export interface BoardBounds {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** Size of a comment pin in world coordinates (for hits and region). */
export const BOARD_PIN_SIZE = 28;

/** Approximate width of a text (for region and selection, without measuring in the browser). */
export function estimateTextSize(text: string, fontSize: number, wrapWidth: number | null): { w: number; h: number } {
  const lines = text.split("\n");
  const charWidth = fontSize * 0.56;
  const lineHeight = fontSize * 1.3;
  if (wrapWidth === null) {
    const longest = Math.max(1, ...lines.map((line) => line.length));
    return { w: longest * charWidth, h: lines.length * lineHeight };
  }
  const perLine = Math.max(1, Math.floor(wrapWidth / charWidth));
  const rows = lines.reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / perLine)), 0);
  return { w: wrapWidth, h: rows * lineHeight };
}

/** Bounding rectangle of an element in world coordinates. */
export function elementBounds(data: BoardElementData): BoardBounds {
  switch (data.kind) {
    case "stroke": {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const [px, py] of data.points) {
        minX = Math.min(minX, px);
        minY = Math.min(minY, py);
        maxX = Math.max(maxX, px);
        maxY = Math.max(maxY, py);
      }
      const pad = data.size / 2;
      return { x: data.x + minX - pad, y: data.y + minY - pad, w: maxX - minX + data.size, h: maxY - minY + data.size };
    }
    case "shape": {
      const pad = data.size / 2;
      return {
        x: Math.min(data.x, data.x + data.w) - pad,
        y: Math.min(data.y, data.y + data.h) - pad,
        w: Math.abs(data.w) + data.size,
        h: Math.abs(data.h) + data.size,
      };
    }
    case "text": {
      const size = estimateTextSize(data.text, data.fontSize, data.w);
      return { x: data.x, y: data.y, w: size.w, h: size.h };
    }
    case "note":
    case "image":
    case "knowledge":
      return { x: data.x, y: data.y, w: data.w, h: data.h };
    case "comment":
      return { x: data.x, y: data.y - BOARD_PIN_SIZE, w: BOARD_PIN_SIZE, h: BOARD_PIN_SIZE };
  }
}

/** Bounding rectangle of several elements; `undefined` without elements. */
export function unionBounds(items: readonly BoardElementData[]): BoardBounds | undefined {
  if (items.length === 0) {
    return undefined;
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const item of items) {
    const box = elementBounds(item);
    minX = Math.min(minX, box.x);
    minY = Math.min(minY, box.y);
    maxX = Math.max(maxX, box.x + box.w);
    maxY = Math.max(maxY, box.y + box.h);
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

/**
 * Applies a change to an element and checks the result. Returns the error text if the field does not match the element
 * kind or the result is invalid. `z` is not part of the content and is ignored here.
 */
export function applyBoardPatch(data: BoardElementData, patch: BoardPatch): { ok: true; data: BoardElementData } | { ok: false; error: string } {
  const fields: Record<string, unknown> = { ...patch };
  delete fields["z"];
  const allowed = PATCH_FIELDS[data.kind];
  for (const key of Object.keys(fields)) {
    if (!allowed.has(key)) {
      return { ok: false, error: `The field "${key}" does not exist on "${BOARD_KIND_LABELS[data.kind]}".` };
    }
  }
  const parsed = BoardElementData.safeParse({ ...data, ...fields });
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join(" ") };
  }
  return { ok: true, data: parsed.data };
}

const PATCH_FIELDS: Readonly<Record<BoardElementKind, ReadonlySet<string>>> = {
  stroke: new Set(["x", "y", "color", "size", "points"]),
  shape: new Set(["x", "y", "w", "h", "color", "fill", "size", "shape"]),
  text: new Set(["x", "y", "w", "text", "fontSize", "color"]),
  note: new Set(["x", "y", "w", "h", "text", "color"]),
  image: new Set(["x", "y", "w", "h"]),
  comment: new Set(["x", "y", "text", "resolved"]),
  knowledge: new Set(["x", "y", "w", "h"]),
};

/** Short name of an author, e.g. "Ada" or "frontend (Job #4)". */
export function boardAuthorLabel(author: FileAuthor): string {
  return author.kind === "agent" ? `${author.name} (Job #${String(author.jobNumber)})` : author.name;
}
