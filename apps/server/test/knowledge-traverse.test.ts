import { type KnowledgeEdgeKind, type KnowledgeGraphResponse, KnowledgeRelatedInput } from "@orca/protocol";
import { describe, expect, it } from "vitest";
import { selectInsights } from "../src/knowledge/knowledge-insights.js";
import { rankBriefingRules } from "../src/knowledge/knowledge-match.js";
import { type TraversalEdge, type TraversalOptions, traverseKnowledge } from "../src/knowledge/knowledge-traverse.js";

/** A graph of `[from, kind, to]`; the titles are the IDs. */
function loader(edges: readonly (readonly [string, KnowledgeEdgeKind, string])[]) {
  return (ids: readonly string[]): Promise<TraversalEdge[]> =>
    Promise.resolve(
      edges.flatMap(([from, kind, to]) => [
        ...(ids.includes(from) ? [{ nodeId: from, direction: "out" as const, kind, otherId: to, otherTitle: to }] : []),
        ...(ids.includes(to) ? [{ nodeId: to, direction: "in" as const, kind, otherId: from, otherTitle: from }] : []),
      ]),
    );
}

const GRAPH = [
  ["decision", "justifies", "rule"],
  ["requirement", "justifies", "decision"],
  ["goal", "justifies", "requirement"],
  ["beta", "concerns", "rule"],
  ["alpha", "concerns", "rule"],
  ["rule", "depends_on", "alpha"],
  ["alpha", "implements", "requirement"],
] as const;

const OPTIONS: TraversalOptions = { depth: 1, limit: 50, direction: "both" };
const walk = (options: Partial<TraversalOptions>) => traverseKnowledge("rule", { ...OPTIONS, ...options }, loader(GRAPH));
const names = (items: readonly { entryId: string; depth: number; kind: string }[]) => items.map((item) => `${String(item.depth)} ${item.kind} ${item.entryId}`);

describe("traverseKnowledge", () => {
  it("keeps the old input of knowledge_related valid", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    expect(KnowledgeRelatedInput.parse({ id })).toEqual({ id, depth: 1, direction: "both", limit: 50 });
    expect(KnowledgeRelatedInput.safeParse({ id, depth: 4 }).success).toBe(false);
  });

  it("lists every relation of the neighbours at depth 1, by kind and title", async () => {
    expect(names((await walk({})).items)).toEqual(["1 concerns alpha", "1 concerns beta", "1 depends_on alpha", "1 justifies decision"]);
  });

  it("goes breadth first, lists far entries once and gives the path from the start", async () => {
    const { items, truncated } = await walk({ depth: 3 });
    expect(truncated).toBe(false);
    expect(names(items).slice(4)).toEqual(["2 implements requirement", "3 justifies goal"]);
    expect(items.at(-1)?.path).toEqual([
      { fromId: "alpha", kind: "concerns", toId: "rule" },
      { fromId: "alpha", kind: "implements", toId: "requirement" },
      { fromId: "goal", kind: "justifies", toId: "requirement" },
    ]);
  });

  it("filters kinds and direction on every step", async () => {
    const why = await walk({ depth: 3, direction: "in", kinds: ["justifies"] });
    expect(names(why.items)).toEqual(["1 justifies decision", "2 justifies requirement", "3 justifies goal"]);
    expect(why.items.every((item) => item.direction === "in")).toBe(true);
    expect((await walk({ depth: 3, direction: "out" })).items.map((item) => item.entryId)).toEqual(["alpha", "requirement", "decision"]);
  });

  it("stops at the limit and says so, and ignores cycles", async () => {
    const cut = await walk({ depth: 3, limit: 2 });
    expect(cut.items).toHaveLength(2);
    expect(cut.truncated).toBe(true);
    const cycle = await traverseKnowledge("a", { ...OPTIONS, depth: 3 }, loader([["a", "depends_on", "b"], ["b", "depends_on", "a"], ["a", "depends_on", "a"]]));
    expect(cycle.items.map((item) => [item.entryId, item.direction, item.depth])).toEqual([["b", "out", 1], ["b", "in", 1]]);
  });
});

describe("rankBriefingRules", () => {
  const rule = (id: string, title: string, confirmedAt: string, more: { body?: string; tags?: string[]; global?: boolean } = {}) => ({ id, title, confirmedAt, body: more.body ?? "", tags: more.tags ?? [], global: more.global ?? false });
  const rules = [
    rule("newest", "Write commit messages in English", "2026-03-03T00:00:00.000Z"),
    rule("body", "Stay careful", "2026-01-02T00:00:00.000Z", { body: "Every database change needs a migration." }),
    rule("title", "Database migrations are generated", "2026-01-01T00:00:00.000Z"),
    rule("global", "Be kind", "2025-01-01T00:00:00.000Z", { global: true }),
    rule("older", "Prefer small files", "2026-02-02T00:00:00.000Z"),
  ];

  it("puts global rules first, then the relevant ones, then the most recently confirmed", () => {
    expect(rankBriefingRules("Please add a migration for the database", rules, 10).map((item) => item.id)).toEqual(["global", "title", "body", "newest", "older"]);
    expect(rankBriefingRules("Please add a migration for the database", rules, 2).map((item) => item.id)).toEqual(["global", "title"]);
  });

  it("gives global rules at most half of the places", () => {
    const many = [...rules, rule("global2", "Be brief", "2025-01-02T00:00:00.000Z", { global: true }), rule("global3", "Be calm", "2025-01-03T00:00:00.000Z", { global: true })];
    expect(rankBriefingRules("Please add a migration for the database", many, 4).map((item) => item.id)).toEqual(["global3", "global2", "title", "body"]);
  });

  it("falls back to recency for an instruction without topic words", () => {
    expect(rankBriefingRules("", rules, 3).map((item) => item.id)).toEqual(["global", "newest", "older"]);
  });
});

describe("selectInsights", () => {
  const node = (id: string, clusterId: number, degree: number) => ({ id, kind: "requirement" as const, status: "approved" as const, title: id, scope: "project" as const, projectId: null, degree, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", stale: false, clusterId, tags: [] });
  const graph: Pick<KnowledgeGraphResponse, "nodes" | "metrics"> = {
    nodes: [node("a", 0, 1), node("b", 0, 1), node("c", 1, 0), node("d", 1, 0)],
    metrics: {
      nodeCount: 4,
      edgeCount: 1,
      density: 1 / 6,
      clusters: [{ id: 0, size: 2, label: "one", density: 1 }, { id: 1, size: 2, label: "two", density: 0 }],
      gaps: ["a", "b", "c", "d"].map((entryId) => ({ entryId, reason: "requirement_not_implemented" as const })),
      contradictions: [{ edgeId: "e", fromId: "a", toId: "b" }],
      stale: [],
      bridges: [],
    },
  };

  it("narrows to matches and the connected rest of their clusters, and returns the asked lists only", () => {
    const linked = selectInsights(graph, { limit: 10, kinds: ["gaps", "contradictions"] }, new Set(["a"]));
    expect(linked.gaps?.map((gap) => gap.entryId)).toEqual(["a", "b"]);
    expect(linked.contradictions).toEqual([{ aId: "a", aTitle: "a", bId: "b", bTitle: "b" }]);
    expect(linked).not.toHaveProperty("clusters");
    expect(selectInsights(graph, { limit: 10 }, new Set(["c"])).gaps?.map((gap) => gap.entryId)).toEqual(["c"]);
  });

  it("cuts every list at the limit", () => {
    const all = selectInsights(graph, { limit: 1 });
    expect(all).toMatchObject({ matched: null, truncated: true });
    expect([all.gaps?.length, all.clusters?.length]).toEqual([1, 1]);
  });
});
