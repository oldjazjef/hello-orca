import { getStroke } from "perfect-freehand";
import type { BoardElementData } from "./board.js";

// Geometrie zum Zeichnen des Boards, gemeinsam für die Weboberfläche (SVG im Browser) und den Server (Bild für Agents).

type StrokeData = Extract<BoardElementData, { kind: "stroke" }>;
type ShapeData = Extract<BoardElementData, { kind: "shape" }>;

/** Umriss eines Freihand-Strichs als SVG-Pfad (gefüllt zeichnen), in Weltkoordinaten. */
export function strokeOutlinePath(data: StrokeData): string {
  const hasPressure = data.points.some((point) => point.length === 3);
  const input = data.points.map((point) => [data.x + point[0], data.y + point[1], point[2] ?? 0.5]);
  const outline = getStroke(input, {
    size: data.size,
    thinning: hasPressure ? 0.6 : 0.4,
    smoothing: 0.5,
    streamline: 0.4,
    simulatePressure: !hasPressure,
    last: true,
  });
  return outlineToPath(outline);
}

function round(value: number): string {
  return (Math.round(value * 100) / 100).toString();
}

/** Glatter, geschlossener Pfad durch die Punkte eines Umrisses (quadratische Kurven über die Mittelpunkte). */
function outlineToPath(points: readonly (readonly number[])[]): string {
  const count = points.length;
  if (count < 2) {
    return "";
  }
  const at = (index: number): readonly [number, number] => {
    const point = points[index % count] ?? [0, 0];
    return [point[0] ?? 0, point[1] ?? 0];
  };
  const [startX, startY] = at(0);
  const [nextX, nextY] = at(1);
  let path = `M${round(startX)},${round(startY)} Q${round(nextX)},${round(nextY)} ${round((nextX + at(2)[0]) / 2)},${round((nextY + at(2)[1]) / 2)} T`;
  for (let index = 2; index < count - 1; index += 1) {
    const [ax, ay] = at(index);
    const [bx, by] = at(index + 1);
    path += `${round((ax + bx) / 2)},${round((ay + by) / 2)} `;
  }
  return `${path}Z`;
}

/** Pfad einer Linie oder eines Pfeils (mit Spitze am Ende), in Weltkoordinaten. */
export function linePath(data: ShapeData): string {
  const x1 = data.x;
  const y1 = data.y;
  const x2 = data.x + data.w;
  const y2 = data.y + data.h;
  let path = `M${round(x1)},${round(y1)} L${round(x2)},${round(y2)}`;
  if (data.shape === "arrow") {
    const angle = Math.atan2(y2 - y1, x2 - x1);
    const head = Math.min(Math.max(12, data.size * 4), Math.hypot(x2 - x1, y2 - y1) / 2 || 12);
    const spread = Math.PI / 7;
    const leftX = x2 - head * Math.cos(angle - spread);
    const leftY = y2 - head * Math.sin(angle - spread);
    const rightX = x2 - head * Math.cos(angle + spread);
    const rightY = y2 - head * Math.sin(angle + spread);
    path += ` M${round(leftX)},${round(leftY)} L${round(x2)},${round(y2)} L${round(rightX)},${round(rightY)}`;
  }
  return path;
}

/** Normiertes Rechteck einer Form mit möglicherweise negativer Breite oder Höhe. */
export function shapeRect(data: { x: number; y: number; w: number; h: number }): { x: number; y: number; w: number; h: number } {
  return { x: Math.min(data.x, data.x + data.w), y: Math.min(data.y, data.y + data.h), w: Math.abs(data.w), h: Math.abs(data.h) };
}
