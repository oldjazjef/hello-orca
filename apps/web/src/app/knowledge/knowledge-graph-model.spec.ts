import { describe, expect, it } from "vitest";
import { convexHull, edgeLook, fractionOf, KIND_COLORS, nodeLook, nodeSize, paddedHull, timeAt, windowOf, withAlpha } from "./knowledge-graph-model";

describe("knowledge graph model", () => {
  it("draws proposed entries hollow and fades stale, outdated and rejected ones", () => {
    expect(nodeLook({ kind: "rule", status: "approved", stale: false })).toMatchObject({ hollow: false, faded: false, color: withAlpha(KIND_COLORS.rule, 1) });
    expect(nodeLook({ kind: "rule", status: "proposed", stale: false })).toMatchObject({ hollow: true, faded: false });
    expect(nodeLook({ kind: "rule", status: "approved", stale: true }).faded).toBe(true);
    expect(nodeLook({ kind: "fact", status: "outdated", stale: false }).faded).toBe(true);
    expect(nodeLook({ kind: "fact", status: "rejected", stale: false }).borderColor).toContain("0.38");
  });

  it("sizes nodes by degree within bounds", () => {
    expect(nodeSize(0)).toBe(5);
    expect(nodeSize(4)).toBeCloseTo(10.2);
    expect(nodeSize(10_000)).toBe(20);
    expect(nodeSize(-3)).toBe(5);
  });

  it("colours contradictions red and thicker than other edges, in light and dark", () => {
    expect(edgeLook("contradicts", false)).toEqual({ color: "#ef4444", size: 2.5 });
    expect(edgeLook("contradicts", true).color).toBe("#ef4444");
    expect(edgeLook("justifies", true).size).toBeLessThan(2.5);
    expect(edgeLook("justifies", true).color).not.toBe(edgeLook("justifies", false).color);
  });

  it("builds the convex hull and a padded hull for few points", () => {
    const square = [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 4 }, { x: 0, y: 4 }, { x: 2, y: 2 }];
    expect(convexHull(square)).toHaveLength(4);
    expect(convexHull([{ x: 1, y: 1 }])).toEqual([{ x: 1, y: 1 }]);
    expect(convexHull([{ x: 1, y: 1 }, { x: 1, y: 1 }])).toHaveLength(1);
    const around = paddedHull([{ x: 0, y: 0 }], 10);
    expect(around.length).toBeGreaterThanOrEqual(8);
    expect(Math.max(...around.map((point) => point.x))).toBeCloseTo(10);
  });

  it("converts between times and slider positions and builds the window", () => {
    expect(fractionOf(50, 0, 100)).toBe(0.5);
    expect(fractionOf(200, 0, 100)).toBe(1);
    expect(fractionOf(5, 10, 10)).toBe(0);
    expect(timeAt(0.25, 0, 1000)).toBe(250);
    const range = { from: "2026-01-01T00:00:00.000Z", to: "2026-01-11T00:00:00.000Z" };
    expect(windowOf(range, 0, 1)).toEqual({});
    expect(windowOf(range, 0.5, 1)).toEqual({ since: "2026-01-06T00:00:00.000Z" });
    expect(windowOf(range, 0, 0.1)).toEqual({ until: "2026-01-02T00:00:00.000Z" });
  });
});
