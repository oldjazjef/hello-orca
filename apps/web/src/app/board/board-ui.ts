import { computed, Injectable, signal } from "@angular/core";
import { BOARD_INK, BOARD_NOTE_COLORS, type BoardElementKind } from "@orca/protocol";
import { t } from "../i18n/i18n";

/** Tools of the toolbar. */
export type BoardTool = "select" | "hand" | "pen" | "eraser" | "rect" | "ellipse" | "arrow" | "text" | "note" | "comment";

/** Visible area: world point at the top left and zoom (1 = 100%). */
export interface Viewport {
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
}

export const ZOOM_MIN = 0.1;
/** Far in, images load in full resolution (see board-images.ts). */
export const ZOOM_MAX = 40;

/** Stroke widths of the toolbar. */
export const STROKE_SIZES = [
  { id: "s", size: 2 },
  { id: "m", size: 4 },
  { id: "l", size: 8 },
] as const;

/** Keyboard shortcuts of the tools. */
export const TOOL_KEYS: Readonly<Record<string, BoardTool>> = {
  v: "select",
  h: "hand",
  p: "pen",
  b: "pen",
  e: "eraser",
  r: "rect",
  o: "ellipse",
  a: "arrow",
  t: "text",
  n: "note",
  c: "comment",
};

/** Singular or plural name of an element kind in the active language, e.g. "note" / "2 notes". */
export function kindLabel(kind: BoardElementKind, count = 1): string {
  const one = count === 1;
  switch (kind) {
    case "stroke":
      return one ? t("board.kinds.stroke.one") : t("board.kinds.stroke.other");
    case "shape":
      return one ? t("board.kinds.shape.one") : t("board.kinds.shape.other");
    case "text":
      return one ? t("board.kinds.text.one") : t("board.kinds.text.other");
    case "note":
      return one ? t("board.kinds.note.one") : t("board.kinds.note.other");
    case "image":
      return one ? t("board.kinds.image.one") : t("board.kinds.image.other");
    case "comment":
      return one ? t("board.kinds.comment.one") : t("board.kinds.comment.other");
    case "knowledge":
      return one ? t("board.kinds.knowledge.one") : t("board.kinds.knowledge.other");
  }
}

/** Short summary of a selection for humans, e.g. "2 notes, 1 image". */
export function selectionSummary(kinds: readonly BoardElementKind[]): string {
  const counts = new Map<BoardElementKind, number>();
  for (const kind of kinds) {
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  return [...counts.entries()].map(([kind, n]) => `${String(n)} ${kindLabel(kind, n)}`).join(", ");
}

export function clampZoom(zoom: number): number {
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom));
}

/** Shared interaction state of a board (tool, colors, selection, viewport), per board view. */
@Injectable()
export class BoardUi {
  readonly tool = signal<BoardTool>("select");
  readonly color = signal<string>(BOARD_INK);
  readonly size = signal<number>(4);
  readonly noteColor = signal<string>(BOARD_NOTE_COLORS[0]);
  readonly selection = signal<ReadonlySet<string>>(new Set());
  readonly viewport = signal<Viewport>({ x: -80, y: -80, zoom: 1 });
  /** Open comment (popover). */
  readonly openComment = signal<string | null>(null);
  /** Side panel with history and comments. */
  readonly sidebarOpen = signal(false);
  readonly zoomPercent = computed(() => Math.round(this.viewport().zoom * 100));

  select(ids: Iterable<string>): void {
    this.selection.set(new Set(ids));
  }

  clearSelection(): void {
    if (this.selection().size > 0) {
      this.selection.set(new Set());
    }
  }
}
