import type { KnowledgeEdgeKind, KnowledgePathStep, KnowledgeRelatedDirection } from "@orca/protocol";

// Multi-hop traversal of the knowledge graph (`knowledge_related`): breadth first from one entry, deterministic. Free of
// I/O: the caller loads the relations of one level at a time (and leaves out what the viewer must not see).

/** A relation of an entry of the current level (`nodeId`) to another one. */
export interface TraversalEdge {
  readonly nodeId: string;
  /** `out`: the edge starts at `nodeId`; `in`: it ends there. */
  readonly direction: "out" | "in";
  readonly kind: KnowledgeEdgeKind;
  readonly otherId: string;
  readonly otherTitle: string;
}

export interface TraversalItem {
  readonly entryId: string;
  readonly direction: "out" | "in";
  readonly kind: KnowledgeEdgeKind;
  readonly depth: number;
  readonly path: KnowledgePathStep[];
}

export interface TraversalOptions {
  readonly depth: number;
  readonly limit: number;
  readonly direction: KnowledgeRelatedDirection;
  readonly kinds?: readonly KnowledgeEdgeKind[] | undefined;
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The entries up to `depth` relations from `startId`, ordered by depth, relation kind and title. An entry appears at the
 * shortest distance only and the start never. At depth 1 every relation to a neighbour is listed; further away each entry
 * once, with the first path in that order.
 */
export async function traverseKnowledge(
  startId: string,
  options: TraversalOptions,
  load: (ids: readonly string[]) => Promise<readonly TraversalEdge[]>,
): Promise<{ items: TraversalItem[]; truncated: boolean }> {
  const items: TraversalItem[] = [];
  const seen = new Set([startId]);
  // The entries of the current level in result order, each with its path from the start.
  let level = new Map<string, KnowledgePathStep[]>([[startId, []]]);
  for (let depth = 1; depth <= options.depth && level.size > 0; depth += 1) {
    const rank = new Map([...level.keys()].map((id, position) => [id, position]));
    const edges = (await load([...level.keys()]))
      .filter((edge) => !seen.has(edge.otherId) && rank.has(edge.nodeId))
      .filter((edge) => (options.direction === "both" || edge.direction === options.direction) && (options.kinds === undefined || options.kinds.includes(edge.kind)))
      .sort(
        (a, b) =>
          compare(a.kind, b.kind) ||
          compare(a.otherTitle.toLowerCase(), b.otherTitle.toLowerCase()) ||
          compare(a.otherId, b.otherId) ||
          compare(b.direction, a.direction) ||
          (rank.get(a.nodeId) ?? 0) - (rank.get(b.nodeId) ?? 0),
      );
    const next = new Map<string, KnowledgePathStep[]>();
    for (const edge of edges) {
      if (depth > 1 && next.has(edge.otherId)) {
        continue;
      }
      if (items.length >= options.limit) {
        return { items, truncated: true };
      }
      const [fromId, toId] = edge.direction === "out" ? [edge.nodeId, edge.otherId] : [edge.otherId, edge.nodeId];
      const path = [...(level.get(edge.nodeId) ?? []), { fromId, kind: edge.kind, toId }];
      items.push({ entryId: edge.otherId, direction: edge.direction, kind: edge.kind, depth, path });
      if (!next.has(edge.otherId)) {
        next.set(edge.otherId, path);
      }
    }
    for (const id of next.keys()) {
      seen.add(id);
    }
    level = next;
  }
  return { items, truncated: false };
}
