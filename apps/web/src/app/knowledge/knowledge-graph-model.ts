import type { KnowledgeEdgeKind, KnowledgeGraphNode, KnowledgeKind, KnowledgeStatus } from "@orca/protocol";

// Pure helpers of the graph view: colours, sizes, the time window and the outline of a cluster. The drawing itself
// (sigma, WebGL) lives in `knowledge-graph.ts`; everything here is testable without a browser.

/** Colour per kind; mid tones that read on a light and on a dark background. */
export const KIND_COLORS: Readonly<Record<KnowledgeKind, string>> = {
  requirement: "#3b82f6",
  decision: "#8b5cf6",
  rule: "#f59e0b",
  fact: "#94a3b8",
  content: "#14b8a6",
  concept: "#ec4899",
};

/** Colours of cluster areas, used in turn. */
export const CLUSTER_COLORS: readonly string[] = ["#3b82f6", "#10b981", "#f59e0b", "#a855f7", "#ef4444", "#06b6d4", "#84cc16", "#f97316"];

export const CONTRADICTION_COLOR = "#ef4444";

export function clusterColor(clusterId: number): string {
  return CLUSTER_COLORS[clusterId % CLUSTER_COLORS.length] ?? "#94a3b8";
}

/** Radius of a node: grows with its degree, within bounds. */
export function nodeSize(degree: number): number {
  return Math.min(20, 5 + 2.6 * Math.sqrt(Math.max(0, degree)));
}

/** `#rrggbb` with an alpha as `rgba(…)`, which sigma understands. */
export function withAlpha(hex: string, alpha: number): string {
  const value = hex.replace("#", "");
  const red = Number.parseInt(value.slice(0, 2), 16);
  const green = Number.parseInt(value.slice(2, 4), 16);
  const blue = Number.parseInt(value.slice(4, 6), 16);
  return `rgba(${String(red)}, ${String(green)}, ${String(blue)}, ${String(Math.max(0, Math.min(1, alpha)))})`;
}

/** How a node is drawn. `hollow`: only the ring, for proposed entries (not yet reviewed). */
export interface NodeLook {
  readonly color: string;
  readonly borderColor: string;
  readonly hollow: boolean;
  readonly faded: boolean;
}

/** Proposed entries are hollow, entries that are outdated, merged, rejected or stale are faded. */
export function nodeLook(node: Pick<KnowledgeGraphNode, "kind" | "status" | "stale">): NodeLook {
  const base = KIND_COLORS[node.kind];
  const inactive: readonly KnowledgeStatus[] = ["outdated", "superseded", "rejected"];
  const faded = node.stale || inactive.includes(node.status);
  const alpha = faded ? 0.38 : 1;
  const hollow = node.status === "proposed";
  return { color: hollow ? withAlpha(base, 0.1) : withAlpha(base, alpha), borderColor: withAlpha(base, alpha), hollow, faded };
}

/** Colour and thickness of an edge: contradictions stand out in red. */
export function edgeLook(kind: KnowledgeEdgeKind, dark: boolean): { readonly color: string; readonly size: number } {
  if (kind === "contradicts") {
    return { color: CONTRADICTION_COLOR, size: 2.5 };
  }
  return { color: dark ? "rgba(148, 163, 184, 0.45)" : "rgba(100, 116, 139, 0.4)", size: kind === "supersedes" || kind === "similar_to" ? 1 : 1.4 };
}

export interface Point {
  readonly x: number;
  readonly y: number;
}

function cross(origin: Point, a: Point, b: Point): number {
  return (a.x - origin.x) * (b.y - origin.y) - (a.y - origin.y) * (b.x - origin.x);
}

/** Convex hull (monotone chain), counter-clockwise; fewer than three distinct points are returned as they are. */
export function convexHull(points: readonly Point[]): Point[] {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y).filter((point, index, all) => index === 0 || point.x !== all[index - 1]?.x || point.y !== all[index - 1]?.y);
  if (sorted.length < 3) {
    return sorted;
  }
  const lower: Point[] = [];
  for (const point of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2] ?? point, lower[lower.length - 1] ?? point, point) <= 0) {
      lower.pop();
    }
    lower.push(point);
  }
  const upper: Point[] = [];
  for (const point of [...sorted].reverse()) {
    while (upper.length >= 2 && cross(upper[upper.length - 2] ?? point, upper[upper.length - 1] ?? point, point) <= 0) {
      upper.pop();
    }
    upper.push(point);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

/** The hull of the given points pushed outwards by `padding`, as a polygon that also works for one or two points. */
export function paddedHull(points: readonly Point[], padding: number, steps = 10): Point[] {
  // Every point becomes a small circle, so a single node or a line of nodes still get an area.
  const circles = points.flatMap((point) =>
    Array.from({ length: steps }, (_, index) => ({ x: point.x + padding * Math.cos((2 * Math.PI * index) / steps), y: point.y + padding * Math.sin((2 * Math.PI * index) / steps) })),
  );
  return convexHull(circles);
}

/** Position (0 to 1) of a time in the range of the slider. */
export function fractionOf(time: number, from: number, to: number): number {
  return to <= from ? 0 : Math.max(0, Math.min(1, (time - from) / (to - from)));
}

/** Time at a position (0 to 1) of the slider. */
export function timeAt(fraction: number, from: number, to: number): number {
  return Math.round(from + Math.max(0, Math.min(1, fraction)) * (to - from));
}

/** The window of the slider as ISO times; a handle at its end means "no limit" (`undefined`). */
export function windowOf(range: { readonly from: string; readonly to: string }, lowFraction: number, highFraction: number): { since?: string; until?: string } {
  const from = Date.parse(range.from);
  const to = Date.parse(range.to);
  return {
    ...(lowFraction <= 0 ? {} : { since: new Date(timeAt(lowFraction, from, to)).toISOString() }),
    ...(highFraction >= 1 ? {} : { until: new Date(timeAt(highFraction, from, to)).toISOString() }),
  };
}

/** Rows of the metrics panel for a node id, to focus it on click. */
export function titleOf(nodes: readonly Pick<KnowledgeGraphNode, "id" | "title">[]): ReadonlyMap<string, string> {
  return new Map(nodes.map((node) => [node.id, node.title]));
}
