import { computed, Injectable, signal } from "@angular/core";
import { BOARD_INK, BOARD_NOTE_COLORS } from "@orca/protocol";

/** Werkzeuge der Werkzeugleiste. */
export type BoardTool = "select" | "hand" | "pen" | "eraser" | "rect" | "ellipse" | "arrow" | "text" | "note" | "comment";

/** Sichtbarer Ausschnitt: Weltpunkt oben links und Zoom (1 = 100 %). */
export interface Viewport {
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
}

export const ZOOM_MIN = 0.1;
export const ZOOM_MAX = 8;

/** Strichstärken der Werkzeugleiste. */
export const STROKE_SIZES = [
  { id: "s", label: "Dünn", size: 2 },
  { id: "m", label: "Mittel", size: 4 },
  { id: "l", label: "Dick", size: 8 },
] as const;

/** Tastenkürzel der Werkzeuge. */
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

export function clampZoom(zoom: number): number {
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom));
}

/** Gemeinsamer Zustand der Bedienung eines Boards (Werkzeug, Farben, Auswahl, Ausschnitt), je Board-Ansicht. */
@Injectable()
export class BoardUi {
  readonly tool = signal<BoardTool>("select");
  readonly color = signal<string>(BOARD_INK);
  readonly size = signal<number>(4);
  readonly noteColor = signal<string>(BOARD_NOTE_COLORS[0]);
  readonly selection = signal<ReadonlySet<string>>(new Set());
  readonly viewport = signal<Viewport>({ x: -80, y: -80, zoom: 1 });
  /** Geöffneter Kommentar (Popover). */
  readonly openComment = signal<string | null>(null);
  /** Seitenbereich mit Verlauf und Kommentaren. */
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
