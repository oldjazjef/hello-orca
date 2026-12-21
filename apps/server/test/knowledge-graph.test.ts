import { describe, expect, it } from "vitest";
import { computeClusters, computeMetrics, density, findBridges, findContradictions, findGaps, type GraphEntry, type GraphLink, isStale } from "../src/knowledge/knowledge-graph.js";

const NOW = new Date("2026-06-01T00:00:00Z");

function entry(id: string, patch: Partial<GraphEntry> = {}): GraphEntry {
  return { id, kind: "fact", status: "approved", title: `Entry ${id}`, tags: [], bodyLength: 100, projectId: null, updatedAt: new Date("2026-05-20T00:00:00Z"), ...patch };
}

function link(id: string, from: string, to: string, kind: GraphLink["kind"] = "concerns"): GraphLink {
  return { id, from, to, kind };
}

describe("density", () => {
  it("is edges divided by n·(n−1)/2 and 0 below two nodes", () => {
    expect(density(0, 0)).toBe(0);
    expect(density(1, 0)).toBe(0);
    expect(density(4, 3)).toBeCloseTo(0.5);
    expect(density(3, 3)).toBe(1);
    expect(density(2, 5)).toBe(1);
  });
});

describe("computeClusters", () => {
  const entries = ["a1", "a2", "a3", "b1", "b2", "b3", "c1", "c2"].map((id) => entry(id, id === "c1" ? { tags: ["Infra"] } : id === "c2" ? { tags: ["infra"] } : {}));
  const links = [link("e1", "a1", "a2"), link("e2", "a2", "a3"), link("e3", "a1", "a3"), link("e4", "b1", "b2"), link("e5", "b2", "b3"), link("e6", "b1", "b3"), link("e7", "a3", "b1")];

  it("finds the densely connected groups and groups isolated entries by tag", () => {
    const clusters = computeClusters(entries, links);
    expect(clusters.get("a1")).toBe(clusters.get("a2"));
    expect(clusters.get("b2")).toBe(clusters.get("b3"));
    expect(clusters.get("a1")).not.toBe(clusters.get("b1"));
    expect(clusters.get("c1")).toBe(clusters.get("c2"));
    expect(new Set(clusters.values()).size).toBe(3);
  });

  it("is deterministic: the same graph in any input order gives the same clusters", () => {
    const first = computeClusters(entries, links);
    const second = computeClusters([...entries].reverse(), [...links].reverse());
    expect([...first].sort()).toEqual([...second].sort());
  });

  it("numbers clusters by size, largest first", () => {
    const clusters = computeClusters([...entries, entry("a4"), entry("a5")], [...links, link("e8", "a4", "a1"), link("e9", "a5", "a1")]);
    const sizes = new Map<number, number>();
    for (const id of clusters.values()) {
      sizes.set(id, (sizes.get(id) ?? 0) + 1);
    }
    expect([...sizes.entries()].sort((x, y) => x[0] - y[0]).map(([, size]) => size)).toEqual([...sizes.values()].sort((x, y) => y - x));
  });
});

describe("findGaps", () => {
  it("reports requirements without implements, decisions without justifies or reason, and lonely concepts", () => {
    const entries = [
      entry("req-open", { kind: "requirement" }),
      entry("req-done", { kind: "requirement" }),
      entry("impl", { kind: "decision" }),
      entry("dec-ok", { kind: "decision" }),
      entry("dec-short", { kind: "decision", bodyLength: 5 }),
      entry("concept-alone", { kind: "concept" }),
      entry("concept-ok", { kind: "concept" }),
      entry("rule", { kind: "rule" }),
      entry("old-req", { kind: "requirement", status: "outdated" }),
    ];
    const links = [link("1", "impl", "req-done", "implements"), link("2", "req-done", "dec-ok", "justifies"), link("3", "rule", "concept-ok", "concerns"), link("4", "req-done", "impl", "justifies"), link("5", "req-open", "dec-short", "justifies")];
    const gaps = findGaps(entries, links);
    expect(gaps).toContainEqual({ entryId: "req-open", reason: "requirement_not_implemented" });
    expect(gaps).not.toContainEqual({ entryId: "req-done", reason: "requirement_not_implemented" });
    expect(gaps).toContainEqual({ entryId: "dec-short", reason: "decision_without_reason" });
    expect(gaps).not.toContainEqual({ entryId: "dec-short", reason: "decision_not_justified" });
    expect(gaps).toContainEqual({ entryId: "concept-alone", reason: "concept_without_rule_or_fact" });
    expect(gaps.some((gap) => gap.entryId === "concept-ok")).toBe(false);
    expect(gaps.some((gap) => gap.entryId === "old-req")).toBe(false);
    expect(gaps.some((gap) => gap.entryId === "dec-ok")).toBe(false);
  });
});

describe("contradictions, staleness and bridges", () => {
  it("lists contradicts edges", () => {
    expect(findContradictions([link("e", "a", "b", "contradicts"), link("f", "a", "c")])).toEqual([{ edgeId: "e", fromId: "a", toId: "b" }]);
  });

  it("marks entries stale after the configured number of days, but not rejected ones", () => {
    expect(isStale(entry("a", { updatedAt: new Date("2026-01-01T00:00:00Z") }), NOW, 90)).toBe(true);
    expect(isStale(entry("a", { updatedAt: new Date("2026-05-01T00:00:00Z") }), NOW, 90)).toBe(false);
    expect(isStale(entry("a", { status: "rejected", updatedAt: new Date("2020-01-01T00:00:00Z") }), NOW, 90)).toBe(false);
  });

  it("finds concepts used by two projects and similar_to edges across projects", () => {
    const entries = [
      entry("concept", { kind: "concept", projectId: "p1" }),
      entry("x", { projectId: "p1" }),
      entry("y", { projectId: "p2" }),
      entry("s1", { projectId: "p1" }),
      entry("s2", { projectId: "p2" }),
      entry("s3", { projectId: "p1" }),
    ];
    const links = [link("1", "x", "concept"), link("2", "y", "concept"), link("3", "s1", "s2", "similar_to"), link("4", "s1", "s3", "similar_to")];
    const bridges = findBridges(entries, links);
    expect(bridges).toContainEqual({ entryId: "concept", projectIds: ["p1", "p2"], reason: "concept_in_projects" });
    expect(bridges.filter((bridge) => bridge.reason === "similar_across_projects").map((bridge) => bridge.entryId).sort()).toEqual(["s1", "s2"]);
  });
});

describe("computeMetrics", () => {
  it("combines everything with per-cluster density", () => {
    const entries = [entry("a"), entry("b"), entry("c", { updatedAt: new Date("2025-01-01T00:00:00Z") })];
    const links = [link("1", "a", "b")];
    const metrics = computeMetrics(entries, links, computeClusters(entries, links), NOW, 90);
    expect(metrics).toMatchObject({ nodeCount: 3, edgeCount: 1 });
    expect(metrics.density).toBeCloseTo(1 / 3);
    expect(metrics.stale).toMatchObject([{ entryId: "c" }]);
    expect(metrics.clusters.find((cluster) => cluster.size === 2)?.density).toBe(1);
  });
});
