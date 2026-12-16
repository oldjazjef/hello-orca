import { applyBoardPatch, type BoardElementData, boardImagePath } from "@orca/protocol";
import { describe, expect, it } from "vitest";
import { fitImage, fitViewport, hits, toScreen, toWorld, zoomAt } from "./board-geometry";

const stroke: BoardElementData = { kind: "stroke", x: 100, y: 100, points: [[0, 0], [50, 0]], color: "#1e1e1e", size: 4 };
const note: BoardElementData = { kind: "note", x: 0, y: 0, w: 200, h: 100, text: "", color: "#fff3bf" };

describe("Board geometry", () => {
  it("converts between world and screen and zooms around a point", () => {
    const viewport = { x: 10, y: 20, zoom: 2 };
    expect(toScreen(viewport, { x: 15, y: 25 })).toEqual({ x: 10, y: 10 });
    expect(toWorld(viewport, { x: 10, y: 10 })).toEqual({ x: 15, y: 25 });
    const zoomed = zoomAt(viewport, { x: 10, y: 10 }, 4);
    expect(toWorld(zoomed, { x: 10, y: 10 })).toEqual({ x: 15, y: 25 });
  });

  it("hits strokes along the line and notes within their area", () => {
    expect(hits(stroke, { x: 125, y: 102 }, 1)).toBe(true);
    expect(hits(stroke, { x: 125, y: 120 }, 1)).toBe(false);
    expect(hits(note, { x: 150, y: 50 }, 0)).toBe(true);
    expect(hits(note, { x: 250, y: 50 }, 0)).toBe(false);
  });

  it("fits images and viewport", () => {
    expect(fitImage(1280, 800)).toEqual({ w: 640, h: 400 });
    expect(fitImage(100, 50)).toEqual({ w: 100, h: 50 });
    expect(fitViewport({ x: 0, y: 0, w: 100, h: 100 }, 1000, 800)).toEqual({ zoom: 1, x: -450, y: -350 });
  });
});

describe("Board protocol", () => {
  it("rejects fields that do not exist for the element kind", () => {
    expect(applyBoardPatch(note, { text: "Hallo", x: 5 })).toMatchObject({ ok: true, data: { text: "Hallo", x: 5 } });
    expect(applyBoardPatch(note, { points: [[0, 0]] })).toMatchObject({ ok: false });
  });

  it("stores images under board/<date>/", () => {
    expect(boardImagePath("Mein Bild (1).png", new Date("2026-12-08T10:00:00Z"), "ab12cd34")).toBe("board/2026-12-08/ab12cd34-Mein-Bild-1-.png");
  });
});
