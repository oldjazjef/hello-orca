import { applyBoardPatch, type BoardElementData, boardImagePath } from "@orca/protocol";
import { describe, expect, it } from "vitest";
import { fitImage, fitViewport, hits, toScreen, toWorld, zoomAt } from "./board-geometry";

const stroke: BoardElementData = { kind: "stroke", x: 100, y: 100, points: [[0, 0], [50, 0]], color: "#1e1e1e", size: 4 };
const note: BoardElementData = { kind: "note", x: 0, y: 0, w: 200, h: 100, text: "", color: "#fff3bf" };

describe("Board-Geometrie", () => {
  it("rechnet zwischen Welt und Bildschirm um und zoomt um einen Punkt", () => {
    const viewport = { x: 10, y: 20, zoom: 2 };
    expect(toScreen(viewport, { x: 15, y: 25 })).toEqual({ x: 10, y: 10 });
    expect(toWorld(viewport, { x: 10, y: 10 })).toEqual({ x: 15, y: 25 });
    const zoomed = zoomAt(viewport, { x: 10, y: 10 }, 4);
    expect(toWorld(zoomed, { x: 10, y: 10 })).toEqual({ x: 15, y: 25 });
  });

  it("trifft Striche entlang der Linie und Notizen in ihrer Fläche", () => {
    expect(hits(stroke, { x: 125, y: 102 }, 1)).toBe(true);
    expect(hits(stroke, { x: 125, y: 120 }, 1)).toBe(false);
    expect(hits(note, { x: 150, y: 50 }, 0)).toBe(true);
    expect(hits(note, { x: 250, y: 50 }, 0)).toBe(false);
  });

  it("passt Bilder und Ausschnitt an", () => {
    expect(fitImage(1280, 800)).toEqual({ w: 640, h: 400 });
    expect(fitImage(100, 50)).toEqual({ w: 100, h: 50 });
    expect(fitViewport({ x: 0, y: 0, w: 100, h: 100 }, 1000, 800)).toEqual({ zoom: 1, x: -450, y: -350 });
  });
});

describe("Board-Protokoll", () => {
  it("lehnt Felder ab, die es bei der Elementart nicht gibt", () => {
    expect(applyBoardPatch(note, { text: "Hallo", x: 5 })).toMatchObject({ ok: true, data: { text: "Hallo", x: 5 } });
    expect(applyBoardPatch(note, { points: [[0, 0]] })).toMatchObject({ ok: false });
  });

  it("legt Bilder unter board/<Datum>/ ab", () => {
    expect(boardImagePath("Mein Bild (1).png", new Date("2026-12-08T10:00:00Z"), "ab12cd34")).toBe("board/2026-12-08/ab12cd34-Mein-Bild-1-.png");
  });
});
