import { z } from "zod";
import { FileAuthor, FilePath } from "./files.js";
import { IsoTimestamp } from "./workspaces.js";

// Board (Kreativboard) eines Projekts: eine freie Fläche wie ein Whiteboard, auf der Menschen und Agents malen,
// schreiben, Notizen und Bilder platzieren und Kommentare anbringen. Jedes Element ist ein kleines JSON-Objekt mit
// Weltkoordinaten (Pixel bei Zoom 100 %, y nach unten). Bilder liegen als Dateien in der Ablage (Präfix `board/`); das
// Element verweist nur auf die Datei.
//
// Schreiben geht immer über Operationen (`BoardOp`): anlegen, ändern, löschen, auf einen Kommentar antworten. Jede
// Operation wird als Ereignis mit fortlaufender Nummer (`seq`) protokolliert; daraus kommen die Live-Aktualisierung
// (`boardChanged` über den Projekt-Stream, der Browser lädt `…/board/changes?since=`) und der Verlauf «wer hat was gemacht».

/** Grösster Betrag einer Koordinate. */
export const BOARD_COORD_MAX = 1_000_000;
/** Höchstzahl Elemente eines Boards. */
export const BOARD_ELEMENTS_MAX = 5000;
/** Höchstzahl Operationen je Anfrage. */
export const BOARD_OPS_MAX = 200;
/** Höchstzahl Punkte eines Strichs. */
export const BOARD_STROKE_POINTS_MAX = 4000;
/** Längster Text eines Elements (Text, Notiz, Kommentar, Antwort). */
export const BOARD_TEXT_MAX = 10_000;
/** Höchstzahl Antworten auf einen Kommentar. */
export const BOARD_REPLIES_MAX = 100;
/** Wie viele Verlaufseinträge der Server mit dem Board ausliefert. */
export const BOARD_EVENTS_RECENT = 50;

/** Präfix der Board-Bilder in der Ablage. */
export const BOARD_FILES_PREFIX = "board/";

const Coord = z.number().min(-BOARD_COORD_MAX).max(BOARD_COORD_MAX);
/** Breite/Höhe eines Elements (Linien und Pfeile dürfen negativ sein, siehe `shape`). */
const Extent = z.number().min(-BOARD_COORD_MAX).max(BOARD_COORD_MAX);
const PositiveExtent = z.number().min(1).max(BOARD_COORD_MAX);

/** Farbe als `#rrggbb`. */
export const BoardColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, { error: "Farbe als #rrggbb angeben." }).transform((value) => value.toLowerCase());
export type BoardColor = z.infer<typeof BoardColor>;

/** Standardfarbe für Striche und Text («Tinte»); im dunklen Modus wird sie hell gezeichnet. */
export const BOARD_INK = "#1e1e1e";

/** Farben der Werkzeugleiste (Striche, Formen, Text). */
export const BOARD_PALETTE = [BOARD_INK, "#e03131", "#f08c00", "#2f9e44", "#1572a1", "#3fc1d6", "#9c36b5", "#868e96"] as const;
/** Hintergrundfarben für Notizen (Haftnotizen). */
export const BOARD_NOTE_COLORS = ["#fff3bf", "#ffd8a8", "#d3f9d8", "#d0ebff", "#f3d9fa", "#ffe3e3"] as const;

const Text = z.string().max(BOARD_TEXT_MAX, { error: `Höchstens ${String(BOARD_TEXT_MAX)} Zeichen.` });
const NonEmptyText = z.string().trim().min(1, { error: "Der Text ist leer." }).max(BOARD_TEXT_MAX, { error: `Höchstens ${String(BOARD_TEXT_MAX)} Zeichen.` });

/** Ein Punkt eines Strichs relativ zu `x`/`y` des Elements: `[x, y]` oder mit Druck `[x, y, druck]` (0 bis 1). */
export const BoardPoint = z.union([z.tuple([Coord, Coord]), z.tuple([Coord, Coord, z.number().min(0).max(1)])]);
export type BoardPoint = z.infer<typeof BoardPoint>;

/** Freihand-Strich (Stift). */
export const BoardStrokeData = z.object({
  kind: z.literal("stroke"),
  x: Coord,
  y: Coord,
  points: z.array(BoardPoint).min(1).max(BOARD_STROKE_POINTS_MAX),
  color: BoardColor,
  /** Strichstärke in Pixeln. */
  size: z.number().min(1).max(64),
});

/** Form: Rechteck und Ellipse füllen `w`×`h`; Linie und Pfeil gehen von (`x`,`y`) nach (`x+w`,`y+h`). */
export const BoardShapeData = z.object({
  kind: z.literal("shape"),
  shape: z.enum(["rect", "ellipse", "line", "arrow"]),
  x: Coord,
  y: Coord,
  w: Extent,
  h: Extent,
  color: BoardColor,
  /** Füllfarbe (nur Rechteck und Ellipse); `null` = keine Füllung. */
  fill: BoardColor.nullable().default(null),
  size: z.number().min(1).max(64),
});

/** Freier Text; `w` = Umbruchbreite, `null` = so breit wie der Text. */
export const BoardTextData = z.object({
  kind: z.literal("text"),
  x: Coord,
  y: Coord,
  w: PositiveExtent.nullable().default(null),
  text: NonEmptyText,
  fontSize: z.number().min(8).max(200),
  color: BoardColor,
});

/** Haftnotiz: farbiges Rechteck mit Text. */
export const BoardNoteData = z.object({
  kind: z.literal("note"),
  x: Coord,
  y: Coord,
  w: PositiveExtent,
  h: PositiveExtent,
  text: Text,
  color: BoardColor,
});

/** Bild aus der Ablage. `path` füllt der Server aus der Datei (Lesehilfe für Agents). */
export const BoardImageData = z.object({
  kind: z.literal("image"),
  x: Coord,
  y: Coord,
  w: PositiveExtent,
  h: PositiveExtent,
  fileId: z.uuid(),
  path: z.string().max(512).nullable().default(null),
});

/** Antwort auf einen Kommentar. */
export const BoardReply = z.object({
  id: z.uuid(),
  author: FileAuthor,
  text: NonEmptyText,
  createdAt: IsoTimestamp,
});
export type BoardReply = z.infer<typeof BoardReply>;

/** Kommentar: eine Stecknadel an (`x`,`y`) mit Text und Antworten. */
export const BoardCommentData = z.object({
  kind: z.literal("comment"),
  x: Coord,
  y: Coord,
  text: NonEmptyText,
  resolved: z.boolean().default(false),
  replies: z.array(BoardReply).max(BOARD_REPLIES_MAX).default([]),
});

/** Inhalt eines Elements, unterschieden nach `kind`. */
export const BoardElementData = z.discriminatedUnion("kind", [BoardStrokeData, BoardShapeData, BoardTextData, BoardNoteData, BoardImageData, BoardCommentData]);
export type BoardElementData = z.infer<typeof BoardElementData>;
export type BoardElementKind = BoardElementData["kind"];

export const BoardElementKindSchema = z.enum(["stroke", "shape", "text", "note", "image", "comment"]);

/** Deutsche Namen der Elementarten (Verlauf, Agents). */
export const BOARD_KIND_LABELS: Readonly<Record<BoardElementKind, string>> = {
  stroke: "Zeichnung",
  shape: "Form",
  text: "Text",
  note: "Notiz",
  image: "Bild",
  comment: "Kommentar",
};

/** Mehrzahl der Elementarten («2 Notizen»). */
export const BOARD_KIND_PLURALS: Readonly<Record<BoardElementKind, string>> = {
  stroke: "Zeichnungen",
  shape: "Formen",
  text: "Texte",
  note: "Notizen",
  image: "Bilder",
  comment: "Kommentare",
};

/** Kurze Zusammenfassung einer Auswahl für Menschen, z. B. «2 Notizen, 1 Bild». */
export function boardSelectionSummary(kinds: readonly BoardElementKind[]): string {
  const counts = new Map<BoardElementKind, number>();
  for (const kind of kinds) {
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  return [...counts.entries()].map(([kind, n]) => `${String(n)} ${n === 1 ? BOARD_KIND_LABELS[kind] : BOARD_KIND_PLURALS[kind]}`).join(", ");
}

/** Ein Element des Boards mit Reihenfolge (`z`, grösser = weiter oben) und Urhebern. */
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

/** Was eine Operation getan hat (Verlauf). */
export const BoardAction = z.enum(["create", "update", "delete", "reply"]);
export type BoardAction = z.infer<typeof BoardAction>;

/** Eintrag im Verlauf des Boards. */
export const BoardEvent = z.object({
  seq: z.number().int().min(1),
  action: BoardAction,
  elementId: z.uuid(),
  kind: BoardElementKindSchema,
  actor: FileAuthor,
  createdAt: IsoTimestamp,
});
export type BoardEvent = z.infer<typeof BoardEvent>;

/** Das ganze Board. `version` = `seq` des letzten Ereignisses (0 = leer, nie geändert). */
export const BoardResponse = z.object({
  version: z.number().int().min(0),
  elements: z.array(BoardElement).max(BOARD_ELEMENTS_MAX),
  /** Die letzten Einträge des Verlaufs, neueste zuerst. */
  events: z.array(BoardEvent).max(BOARD_EVENTS_RECENT),
});
export type BoardResponse = z.infer<typeof BoardResponse>;

/** Änderungen seit einer Version: aktuelle Fassung der geänderten Elemente und die gelöschten IDs. */
export const BoardChangesResponse = z.object({
  version: z.number().int().min(0),
  elements: z.array(BoardElement).max(BOARD_ELEMENTS_MAX),
  deleted: z.array(z.uuid()).max(BOARD_ELEMENTS_MAX),
  /** Neue Verlaufseinträge seit der Version, neueste zuerst (höchstens `BOARD_EVENTS_RECENT`). */
  events: z.array(BoardEvent).max(BOARD_EVENTS_RECENT),
  /** `true`, wenn die Version zu alt ist und der Client das ganze Board neu laden soll. */
  reset: z.boolean(),
});
export type BoardChangesResponse = z.infer<typeof BoardChangesResponse>;

export const BoardChangesQuery = z.object({ since: z.coerce.number().int().min(0) });
export type BoardChangesQuery = z.infer<typeof BoardChangesQuery>;

/**
 * Änderungen an einem Element. Nur die angegebenen Felder ändern sich; der Server prüft das Ergebnis mit dem Schema der
 * Elementart (z. B. hat ein Strich kein `text`). `z: "front"`/`"back"` holt das Element nach vorne bzw. hinten.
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

/** Neues Element. `id` darf der Client vergeben (z. B. für Rückgängig); ohne Angabe vergibt sie der Server. */
export const BoardCreateOp = z.object({ op: z.literal("create"), id: z.uuid().optional(), element: BoardElementData });
export const BoardUpdateOp = z.object({ op: z.literal("update"), id: z.uuid(), patch: BoardPatch });
export const BoardDeleteOp = z.object({ op: z.literal("delete"), id: z.uuid() });
/** Antwort auf einen Kommentar. */
export const BoardReplyOp = z.object({ op: z.literal("reply"), id: z.uuid(), text: NonEmptyText });

export const BoardOp = z.discriminatedUnion("op", [BoardCreateOp, BoardUpdateOp, BoardDeleteOp, BoardReplyOp]);
export type BoardOp = z.infer<typeof BoardOp>;

/** Mehrere Operationen; sie gelten zusammen oder gar nicht. */
export const BoardOpsInput = z.object({ ops: z.array(BoardOp).min(1).max(BOARD_OPS_MAX) });
export type BoardOpsInput = z.infer<typeof BoardOpsInput>;

/** Ergebnis von Operationen: neue Version, aktuelle Fassung der betroffenen Elemente und gelöschte IDs. */
export const BoardOpsResponse = z.object({
  version: z.number().int().min(0),
  elements: z.array(BoardElement).max(BOARD_OPS_MAX),
  deleted: z.array(z.uuid()).max(BOARD_OPS_MAX),
});
export type BoardOpsResponse = z.infer<typeof BoardOpsResponse>;

/** Pfad eines Board-Bilds in der Ablage: `board/<JJJJ-MM-TT>/<kurz-id>-<name>`. */
export function boardImagePath(fileName: string, now: Date, shortId: string): FilePath {
  const date = now.toISOString().slice(0, 10);
  const cleaned = fileName
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .replace(/[^\w.-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, 80);
  return `${BOARD_FILES_PREFIX}${date}/${shortId}-${cleaned === "" ? "bild" : cleaned}`;
}

/** Achsenparalleles Rechteck in Weltkoordinaten. */
export interface BoardBounds {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** Grösse eines Kommentar-Pins in Weltkoordinaten (für Treffer und Ausschnitt). */
export const BOARD_PIN_SIZE = 28;

/** Ungefähre Breite eines Texts (für Ausschnitt und Auswahl, ohne Messung im Browser). */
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

/** Umrandendes Rechteck eines Elements in Weltkoordinaten. */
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
      return { x: data.x, y: data.y, w: data.w, h: data.h };
    case "comment":
      return { x: data.x, y: data.y - BOARD_PIN_SIZE, w: BOARD_PIN_SIZE, h: BOARD_PIN_SIZE };
  }
}

/** Umrandendes Rechteck mehrerer Elemente; `undefined` ohne Elemente. */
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
 * Wendet eine Änderung auf ein Element an und prüft das Ergebnis. Liefert den Fehlertext, wenn das Feld zur Elementart
 * nicht passt oder das Ergebnis ungültig ist. `z` ist nicht Teil des Inhalts und wird hier ignoriert.
 */
export function applyBoardPatch(data: BoardElementData, patch: BoardPatch): { ok: true; data: BoardElementData } | { ok: false; error: string } {
  const fields: Record<string, unknown> = { ...patch };
  delete fields["z"];
  const allowed = PATCH_FIELDS[data.kind];
  for (const key of Object.keys(fields)) {
    if (!allowed.has(key)) {
      return { ok: false, error: `Das Feld «${key}» gibt es bei «${BOARD_KIND_LABELS[data.kind]}» nicht.` };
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
};

/** Kurzer Name eines Urhebers, z. B. «Ada» oder «frontend (Job #4)». */
export function boardAuthorLabel(author: FileAuthor): string {
  return author.kind === "agent" ? `${author.name} (Job #${String(author.jobNumber)})` : author.name;
}
