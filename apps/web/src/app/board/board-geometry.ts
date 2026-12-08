import { BOARD_INK, type BoardBounds, type BoardElement, type BoardElementData, BOARD_PIN_SIZE, elementBounds, linePath, shapeRect, strokeOutlinePath } from "@orca/protocol";
import type { Viewport } from "./board-ui";

/** Punkt in Welt- oder Bildschirmkoordinaten. */
export interface Point {
  readonly x: number;
  readonly y: number;
}

export function toWorld(viewport: Viewport, screen: Point): Point {
  return { x: viewport.x + screen.x / viewport.zoom, y: viewport.y + screen.y / viewport.zoom };
}

export function toScreen(viewport: Viewport, world: Point): Point {
  return { x: (world.x - viewport.x) * viewport.zoom, y: (world.y - viewport.y) * viewport.zoom };
}

/** Zoomt um einen Bildschirmpunkt, so dass der Weltpunkt darunter liegen bleibt. */
export function zoomAt(viewport: Viewport, screen: Point, zoom: number): Viewport {
  const world = toWorld(viewport, screen);
  return { zoom, x: world.x - screen.x / zoom, y: world.y - screen.y / zoom };
}

/** Ausschnitt, der die Fläche mit etwas Rand zeigt (höchstens 100 %). */
export function fitViewport(bounds: BoardBounds | undefined, width: number, height: number): Viewport {
  if (bounds === undefined || width <= 0 || height <= 0) {
    return { x: -80, y: -80, zoom: 1 };
  }
  const margin = 64;
  const zoom = Math.max(0.1, Math.min(1, (width - margin * 2) / Math.max(bounds.w, 1), (height - margin * 2) / Math.max(bounds.h, 1)));
  return { zoom, x: bounds.x + bounds.w / 2 - width / 2 / zoom, y: bounds.y + bounds.h / 2 - height / 2 / zoom };
}

/** Farbe zum Zeichnen: die Standardtinte folgt dem Farbschema (im Dunkeln hell). */
export function displayColor(color: string): string {
  return color === BOARD_INK ? "var(--board-ink)" : color;
}

const outlineCache = new WeakMap<BoardElementData, string>();

/** SVG-Pfad eines Strichs bzw. einer Linie (zwischengespeichert je Inhalt). */
export function pathOf(data: BoardElementData): string {
  const cached = outlineCache.get(data);
  if (cached !== undefined) {
    return cached;
  }
  const path = data.kind === "stroke" ? strokeOutlinePath(data) : data.kind === "shape" ? linePath(data) : "";
  outlineCache.set(data, path);
  return path;
}

export { shapeRect };

function distanceToSegment(point: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = dx * dx + dy * dy;
  const t = length === 0 ? 0 : Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / length));
  return Math.hypot(point.x - (a.x + t * dx), point.y - (a.y + t * dy));
}

/** Liegt der Weltpunkt auf dem Element? `tolerance` in Weltkoordinaten. */
export function hits(data: BoardElementData, point: Point, tolerance: number): boolean {
  switch (data.kind) {
    case "stroke": {
      const reach = data.size / 2 + tolerance;
      const points = data.points.map(([px, py]) => ({ x: data.x + px, y: data.y + py }));
      if (points.length === 1) {
        const only = points[0];
        return only !== undefined && Math.hypot(point.x - only.x, point.y - only.y) <= reach;
      }
      for (let index = 1; index < points.length; index += 1) {
        const a = points[index - 1];
        const b = points[index];
        if (a !== undefined && b !== undefined && distanceToSegment(point, a, b) <= reach) {
          return true;
        }
      }
      return false;
    }
    case "shape": {
      if (data.shape === "line" || data.shape === "arrow") {
        return distanceToSegment(point, { x: data.x, y: data.y }, { x: data.x + data.w, y: data.y + data.h }) <= data.size / 2 + tolerance;
      }
      return inside(elementBounds(data), point, tolerance);
    }
    case "comment":
      return inside({ x: data.x, y: data.y - BOARD_PIN_SIZE, w: BOARD_PIN_SIZE, h: BOARD_PIN_SIZE }, point, tolerance);
    default:
      return inside(elementBounds(data), point, tolerance);
  }
}

function inside(box: BoardBounds, point: Point, tolerance: number): boolean {
  return point.x >= box.x - tolerance && point.x <= box.x + box.w + tolerance && point.y >= box.y - tolerance && point.y <= box.y + box.h + tolerance;
}

/** Schneiden sich zwei Rechtecke? */
export function intersects(a: BoardBounds, b: BoardBounds): boolean {
  return a.x <= b.x + b.w && a.x + a.w >= b.x && a.y <= b.y + b.h && a.y + a.h >= b.y;
}

/** Das oberste Element unter dem Punkt (Kommentare zählen hier nicht, sie liegen als Nadeln darüber). */
export function topmostAt(elements: readonly BoardElement[], point: Point, tolerance: number): BoardElement | undefined {
  for (let index = elements.length - 1; index >= 0; index -= 1) {
    const element = elements[index];
    if (element !== undefined && element.data.kind !== "comment" && hits(element.data, point, tolerance)) {
      return element;
    }
  }
  return undefined;
}

/** Verschiebt ein Element um (dx, dy). */
export function moved(data: BoardElementData, dx: number, dy: number): BoardElementData {
  return { ...data, x: data.x + dx, y: data.y + dy };
}

/** Rechteck aus zwei Ecken. */
export function rectFrom(a: Point, b: Point): BoardBounds {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) };
}

/** Grösse eines Bilds für das Board: höchstens 640 breit bzw. 480 hoch, Seitenverhältnis bleibt. */
export function fitImage(width: number, height: number): { w: number; h: number } {
  const scale = Math.min(1, 640 / Math.max(width, 1), 480 / Math.max(height, 1));
  return { w: Math.max(1, Math.round(width * scale)), h: Math.max(1, Math.round(height * scale)) };
}
