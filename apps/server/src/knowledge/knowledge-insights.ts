import { KnowledgeInsightKind, type KnowledgeGraphResponse, type KnowledgeInsights, type KnowledgeInsightsInput } from "@orca/protocol";

// What agents get from the knowledge graph (`knowledge_insights`): a compact, optionally topic-narrowed cut of the graph
// view's metrics. Free of I/O.

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The entries a topic covers: those that match, and the rest of a cluster in which a matching entry has relations. An
 * entry without relations stands for itself (its "cluster" only shares a tag, or none).
 */
function around(graph: Pick<KnowledgeGraphResponse, "nodes">, matched: ReadonlySet<string>): Set<string> {
  const clusters = new Set(graph.nodes.filter((node) => matched.has(node.id) && node.degree > 0).map((node) => node.clusterId));
  return new Set(graph.nodes.filter((node) => matched.has(node.id) || (node.degree > 0 && clusters.has(node.clusterId))).map((node) => node.id));
}

/** `matched`: the entries that match the topic; `undefined` without a topic. */
export function selectInsights(graph: Pick<KnowledgeGraphResponse, "nodes" | "metrics">, input: Pick<KnowledgeInsightsInput, "kinds" | "limit">, matched?: ReadonlySet<string>): KnowledgeInsights {
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const scope = matched === undefined ? new Set(nodes.keys()) : around(graph, matched);
  const clusterIds = new Set([...scope].flatMap((id) => nodes.get(id)?.clusterId ?? []));
  const wanted = new Set(input.kinds ?? KnowledgeInsightKind.options);
  const title = (id: string): string => nodes.get(id)?.title ?? "";
  let truncated = false;
  const cut = <T>(items: T[]): T[] => {
    truncated ||= items.length > input.limit;
    return items.slice(0, input.limit);
  };
  const result: KnowledgeInsights = { matched: matched === undefined ? null : matched.size, truncated: false };
  if (wanted.has("clusters")) {
    result.clusters = cut(graph.metrics.clusters.filter((cluster) => clusterIds.has(cluster.id)).map(({ id, label, size, density }) => ({ id, label, size, density: Math.round(density * 100) / 100 })));
  }
  if (wanted.has("gaps")) {
    result.gaps = cut(
      graph.metrics.gaps
        .flatMap(({ entryId, reason }) => {
          const node = scope.has(entryId) ? nodes.get(entryId) : undefined;
          return node === undefined ? [] : [{ entryId, title: node.title, kind: node.kind, reason }];
        })
        .sort((a, b) => compare(a.title, b.title) || compare(a.entryId, b.entryId) || compare(a.reason, b.reason)),
    );
  }
  if (wanted.has("contradictions")) {
    result.contradictions = cut(
      graph.metrics.contradictions.filter(({ fromId, toId }) => scope.has(fromId) || scope.has(toId)).map(({ fromId, toId }) => ({ aId: fromId, aTitle: title(fromId), bId: toId, bTitle: title(toId) })),
    );
  }
  if (wanted.has("stale")) {
    result.stale = cut(
      graph.metrics.stale
        .flatMap(({ entryId }) => {
          const node = scope.has(entryId) ? nodes.get(entryId) : undefined;
          return node === undefined ? [] : [{ entryId, title: node.title, lastConfirmed: node.updatedAt }];
        })
        .sort((a, b) => compare(a.lastConfirmed, b.lastConfirmed) || compare(a.entryId, b.entryId)),
    );
  }
  if (wanted.has("bridges")) {
    result.bridges = cut(graph.metrics.bridges.filter(({ entryId }) => scope.has(entryId)).map(({ entryId, reason }) => ({ entryId, title: title(entryId), reason })));
  }
  result.truncated = truncated;
  return result;
}
