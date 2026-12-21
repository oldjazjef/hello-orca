import type { KnowledgeEdgeKind, KnowledgeGapReason, KnowledgeGraphCluster, KnowledgeGraphMetrics, KnowledgeKind, KnowledgeStatus } from "@orca/protocol";

// Pure computations of the knowledge graph (stage 2): clusters, density, gaps, contradictions, staleness and bridges.
// Everything here is deterministic (fixed order, no randomness) and free of I/O, so the results are reproducible and tested.

/** What the computations need of an entry. */
export interface GraphEntry {
  readonly id: string;
  readonly kind: KnowledgeKind;
  readonly status: KnowledgeStatus;
  readonly title: string;
  readonly tags: readonly string[];
  /** Length of the trimmed body (for "decision without a reason"). */
  readonly bodyLength: number;
  readonly projectId: string | null;
  readonly updatedAt: Date;
}

export interface GraphLink {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly kind: KnowledgeEdgeKind;
}

/** A decision whose text is shorter than this has no reason worth the name. */
export const MIN_REASON_LENGTH = 20;
const MAX_ROUNDS = 25;
const MS_PER_DAY = 86_400_000;

/** Edges divided by the possible edges of `nodes` nodes (n·(n−1)/2); 0 for fewer than two nodes. */
export function density(nodes: number, edges: number): number {
  if (nodes < 2) {
    return 0;
  }
  return Math.min(1, edges / ((nodes * (nodes - 1)) / 2));
}

/**
 * Communities by greedy modularity optimisation (the first phase of the Louvain method) over the undirected edges: every
 * node starts alone and moves into the neighbouring community that raises the modularity most, until nothing moves.
 * Nodes are visited in the order of their IDs and ties go to the smallest community number, so the result is the same
 * for the same graph. Nodes without a neighbour are grouped by their first tag (sorted), and those without a tag
 * together. The returned cluster numbers are 0.. by size, largest first.
 */
export function computeClusters(entries: readonly GraphEntry[], links: readonly GraphLink[]): Map<string, number> {
  const ordered = [...entries].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const index = new Map(ordered.map((entry, position) => [entry.id, position]));
  const neighbourSets: Set<number>[] = ordered.map(() => new Set<number>());
  for (const link of links) {
    const from = index.get(link.from);
    const to = index.get(link.to);
    if (from !== undefined && to !== undefined && from !== to) {
      neighbourSets[from]?.add(to);
      neighbourSets[to]?.add(from);
    }
  }
  const neighbours = neighbourSets.map((set) => [...set].sort((a, b) => a - b));
  const twiceEdges = neighbours.reduce((sum, around) => sum + around.length, 0);
  const labels = ordered.map((_, position) => position);
  // Sum of the degrees of the members of every community.
  const total = neighbours.map((around) => around.length);
  for (let round = 0; round < MAX_ROUNDS && twiceEdges > 0; round += 1) {
    let moved = false;
    for (let position = 0; position < ordered.length; position += 1) {
      const around = neighbours[position] ?? [];
      if (around.length === 0) {
        continue;
      }
      const own = labels[position] ?? position;
      const degree = around.length;
      total[own] = (total[own] ?? 0) - degree;
      const toward = new Map<number, number>();
      for (const other of around) {
        const label = labels[other] ?? other;
        toward.set(label, (toward.get(label) ?? 0) + 1);
      }
      toward.set(own, toward.get(own) ?? 0);
      const gain = (label: number): number => (toward.get(label) ?? 0) - ((total[label] ?? 0) * degree) / twiceEdges;
      let best = own;
      let bestGain = gain(own);
      for (const label of [...toward.keys()].sort((a, b) => a - b)) {
        if (gain(label) > bestGain + 1e-12) {
          best = label;
          bestGain = gain(label);
        }
      }
      total[best] = (total[best] ?? 0) + degree;
      if (best !== own) {
        labels[position] = best;
        moved = true;
      }
    }
    if (!moved) {
      break;
    }
  }
  // Group: connected nodes by label, isolated nodes by their first tag.
  const groupOf = new Map<string, string[]>();
  ordered.forEach((entry, position) => {
    const isolated = (neighbours[position] ?? []).length === 0;
    const tag = [...entry.tags].map((value) => value.toLowerCase()).sort()[0];
    const key = isolated ? `tag:${tag ?? ""}` : `label:${String(labels[position])}`;
    groupOf.set(key, [...(groupOf.get(key) ?? []), entry.id]);
  });
  const groups = [...groupOf.values()].sort((a, b) => b.length - a.length || (a[0] ?? "").localeCompare(b[0] ?? ""));
  const result = new Map<string, number>();
  groups.forEach((members, clusterId) => {
    for (const id of members) {
      result.set(id, clusterId);
    }
  });
  return result;
}

/** Requirements nobody implements, decisions nobody justifies (or without a reason), concepts without a rule or fact. */
export function findGaps(entries: readonly GraphEntry[], links: readonly GraphLink[]): { entryId: string; reason: KnowledgeGapReason }[] {
  const incoming = (id: string, kind: KnowledgeEdgeKind): boolean => links.some((link) => link.to === id && link.kind === kind);
  const kinds = new Map(entries.map((entry) => [entry.id, entry.kind]));
  const gaps: { entryId: string; reason: KnowledgeGapReason }[] = [];
  for (const entry of entries) {
    if (entry.status !== "approved" && entry.status !== "proposed") {
      continue;
    }
    if (entry.kind === "requirement" && !incoming(entry.id, "implements")) {
      gaps.push({ entryId: entry.id, reason: "requirement_not_implemented" });
    }
    if (entry.kind === "decision") {
      if (!incoming(entry.id, "justifies")) {
        gaps.push({ entryId: entry.id, reason: "decision_not_justified" });
      }
      if (entry.bodyLength < MIN_REASON_LENGTH) {
        gaps.push({ entryId: entry.id, reason: "decision_without_reason" });
      }
    }
    if (entry.kind === "concept") {
      const connected = links.some((link) => {
        const other = link.from === entry.id ? link.to : link.to === entry.id ? link.from : undefined;
        const kind = other === undefined ? undefined : kinds.get(other);
        return kind === "rule" || kind === "fact";
      });
      if (!connected) {
        gaps.push({ entryId: entry.id, reason: "concept_without_rule_or_fact" });
      }
    }
  }
  return gaps;
}

/** Pairs of entries joined by a `contradicts` edge. */
export function findContradictions(links: readonly GraphLink[]): { edgeId: string; fromId: string; toId: string }[] {
  return links.filter((link) => link.kind === "contradicts").map((link) => ({ edgeId: link.id, fromId: link.from, toId: link.to }));
}

/** Days since the entry was last confirmed or edited (`updatedAt`); at least `staleDays` makes it stale. */
export function ageInDays(entry: Pick<GraphEntry, "updatedAt">, now: Date): number {
  return Math.max(0, Math.floor((now.getTime() - entry.updatedAt.getTime()) / MS_PER_DAY));
}

export function isStale(entry: Pick<GraphEntry, "updatedAt" | "status">, now: Date, staleDays: number): boolean {
  return (entry.status === "approved" || entry.status === "proposed") && ageInDays(entry, now) >= staleDays;
}

/**
 * Entries that tie projects together: concepts linked to entries of at least two projects, and entries joined by a
 * `similar_to` edge across projects.
 */
export function findBridges(entries: readonly GraphEntry[], links: readonly GraphLink[]): KnowledgeGraphMetrics["bridges"] {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const bridges: KnowledgeGraphMetrics["bridges"] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    if (entry.kind !== "concept") {
      continue;
    }
    const projectIds = new Set<string>(entry.projectId === null ? [] : [entry.projectId]);
    for (const link of links) {
      const other = link.from === entry.id ? byId.get(link.to) : link.to === entry.id ? byId.get(link.from) : undefined;
      if (other?.projectId !== undefined && other.projectId !== null) {
        projectIds.add(other.projectId);
      }
    }
    if (projectIds.size >= 2) {
      bridges.push({ entryId: entry.id, projectIds: [...projectIds].sort(), reason: "concept_in_projects" });
      seen.add(entry.id);
    }
  }
  for (const link of links) {
    if (link.kind !== "similar_to") {
      continue;
    }
    const from = byId.get(link.from);
    const to = byId.get(link.to);
    if (from?.projectId != null && to?.projectId != null && from.projectId !== to.projectId) {
      for (const entry of [from, to]) {
        if (!seen.has(entry.id)) {
          seen.add(entry.id);
          bridges.push({ entryId: entry.id, projectIds: [from.projectId, to.projectId].sort(), reason: "similar_across_projects" });
        }
      }
    }
  }
  return bridges;
}

/** Label of a cluster: its most frequent tag, otherwise the title of its best connected entry. */
function clusterLabel(members: readonly GraphEntry[], degrees: ReadonlyMap<string, number>): string {
  const tags = new Map<string, number>();
  for (const member of members) {
    for (const tag of new Set(member.tags.map((value) => value.toLowerCase()))) {
      tags.set(tag, (tags.get(tag) ?? 0) + 1);
    }
  }
  const [top] = [...tags].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  if (top !== undefined && top[1] >= Math.min(2, members.length)) {
    return top[0];
  }
  const best = [...members].sort((a, b) => (degrees.get(b.id) ?? 0) - (degrees.get(a.id) ?? 0) || a.id.localeCompare(b.id))[0];
  return best?.title ?? "";
}

/** Degrees (edges in both directions) per entry. */
export function degreesOf(entries: readonly GraphEntry[], links: readonly GraphLink[]): Map<string, number> {
  const degrees = new Map(entries.map((entry) => [entry.id, 0]));
  for (const link of links) {
    degrees.set(link.from, (degrees.get(link.from) ?? 0) + 1);
    degrees.set(link.to, (degrees.get(link.to) ?? 0) + 1);
  }
  return degrees;
}

/** All metrics of a graph; `links` must connect entries of `entries` only. */
export function computeMetrics(entries: readonly GraphEntry[], links: readonly GraphLink[], clusterIds: ReadonlyMap<string, number>, now: Date, staleDays: number): KnowledgeGraphMetrics {
  const degrees = degreesOf(entries, links);
  const clusters: KnowledgeGraphCluster[] = [];
  const clusterCount = Math.max(-1, ...clusterIds.values()) + 1;
  for (let id = 0; id < clusterCount; id += 1) {
    const members = entries.filter((entry) => clusterIds.get(entry.id) === id);
    if (members.length === 0) {
      continue;
    }
    const inside = links.filter((link) => clusterIds.get(link.from) === id && clusterIds.get(link.to) === id).length;
    // A lone entry is named by its own title: a tag says little about one entry.
    const label = members.length === 1 ? (members[0]?.title ?? "") : clusterLabel(members, degrees);
    clusters.push({ id, size: members.length, label, density: density(members.length, inside) });
  }
  // Two clusters with the same name are told apart by a number ("tooling", "tooling 2").
  const seen = new Map<string, number>();
  for (const cluster of clusters) {
    const count = (seen.get(cluster.label) ?? 0) + 1;
    seen.set(cluster.label, count);
    if (count > 1) {
      cluster.label = `${cluster.label} ${String(count)}`;
    }
  }
  return {
    nodeCount: entries.length,
    edgeCount: links.length,
    density: density(entries.length, links.length),
    clusters,
    gaps: findGaps(entries, links),
    contradictions: findContradictions(links),
    stale: entries.filter((entry) => isStale(entry, now, staleDays)).map((entry) => ({ entryId: entry.id, days: ageInDays(entry, now) })),
    bridges: findBridges(entries, links),
  };
}
