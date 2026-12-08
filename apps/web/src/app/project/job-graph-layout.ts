import type { Job } from "@orca/protocol";

// Ablauf-Graph der Jobs eines Projekts: welche Jobs zusammengehören (Plan, Vorgänger, neuer Versuch, Folgeauftrag) und
// wie sie als Baum von oben nach unten liegen. Reine Funktionen ohne Angular, damit Layout und Kanten testbar sind.

/** Warum zwei Jobs verbunden sind. */
export type JobEdgeKind =
  /** Der Job startet erst, wenn der Vorgänger erfolgreich war (FR-JOB-12). */
  | "depends"
  /** Der Plan des Koordinators hat den Job angelegt (Teilaufgabe ohne Vorgänger im Plan). */
  | "plan"
  /** Neuer Versuch eines Jobs (FR-JOB-10), z. B. eine Reparatur. */
  | "retry"
  /** Ein Job hat den Auftrag per `request_job` gestellt (FR-MCP-04). */
  | "request";

export interface JobEdge {
  readonly from: string;
  readonly to: string;
  readonly kind: JobEdgeKind;
}

export interface PositionedNode {
  readonly job: Job;
  /** Linke obere Ecke in Pixeln innerhalb des Ablaufs. */
  readonly x: number;
  readonly y: number;
  readonly layer: number;
}

export interface PositionedEdge extends JobEdge {
  /** SVG-Pfad von der Unterkante der Quelle zur Oberkante des Ziels. */
  readonly path: string;
}

/** Ein zusammenhängender Ablauf (z. B. ein Plan mit allen Teilaufgaben, Reparaturen und Folgeaufträgen). */
export interface JobFlow {
  /** ID des ältesten Jobs; stabil für `track`. */
  readonly id: string;
  /** Der älteste Job, sein Auftrag benennt den Ablauf. */
  readonly root: Job;
  readonly nodes: readonly PositionedNode[];
  readonly edges: readonly PositionedEdge[];
  readonly width: number;
  readonly height: number;
  /** Höchste Jobnummer: neueste Abläufe zuerst. */
  readonly latestNumber: number;
}

export interface GraphMetrics {
  readonly nodeWidth: number;
  readonly nodeHeight: number;
  readonly gapX: number;
  readonly gapY: number;
}

export const DEFAULT_METRICS: GraphMetrics = { nodeWidth: 232, nodeHeight: 104, gapX: 28, gapY: 52 };

/**
 * Kanten zwischen den Jobs, soweit beide Enden in der Liste stehen. Pro Paar nur eine Kante, in der Rangfolge
 * Vorgänger > neuer Versuch > Folgeauftrag > Plan; die Plan-Kante nur für Teilaufgaben ohne Vorgänger im Plan, damit der
 * Koordinator die Wurzel des Baums ist, ohne jede Teilaufgabe direkt anzubinden.
 */
export function jobEdges(jobs: readonly Job[]): JobEdge[] {
  const ids = new Set(jobs.map((job) => job.id));
  const edges = new Map<string, JobEdge>();
  const add = (from: string | null, to: string, kind: JobEdgeKind): void => {
    if (from === null || from === to || !ids.has(from)) {
      return;
    }
    const key = `${from}>${to}`;
    if (!edges.has(key)) {
      edges.set(key, { from, to, kind });
    }
  };
  for (const job of jobs) {
    for (const dependency of job.dependsOnJobIds) {
      add(dependency, job.id, "depends");
    }
    add(job.retryOfJobId, job.id, "retry");
    add(job.requestedByJobId, job.id, "request");
    const hasPredecessor = job.dependsOnJobIds.some((dependency) => ids.has(dependency));
    if (!hasPredecessor) {
      add(job.plannedByJobId, job.id, "plan");
    }
  }
  return [...edges.values()];
}

/** Ordnet die Jobs zu Abläufen und legt jeden als Baum aus (Ebenen von oben nach unten), neueste Abläufe zuerst. */
export function layoutJobFlows(jobs: readonly Job[], metrics: GraphMetrics = DEFAULT_METRICS): JobFlow[] {
  const edges = jobEdges(jobs);
  const groups = connectedGroups(jobs, edges);
  return groups.map((group) => layoutFlow(group, edges, metrics)).sort((a, b) => b.latestNumber - a.latestNumber);
}

/** Zusammenhängende Gruppen (Union-Find über die Kanten), Jobs je Gruppe nach Nummer aufsteigend. */
function connectedGroups(jobs: readonly Job[], edges: readonly JobEdge[]): Job[][] {
  const parent = new Map(jobs.map((job): [string, string] => [job.id, job.id]));
  const find = (id: string): string => {
    let current = id;
    let next = parent.get(current) ?? current;
    while (next !== current) {
      current = next;
      next = parent.get(current) ?? current;
    }
    parent.set(id, current);
    return current;
  };
  for (const edge of edges) {
    const a = find(edge.from);
    const b = find(edge.to);
    if (a !== b) {
      parent.set(a, b);
    }
  }
  const groups = new Map<string, Job[]>();
  for (const job of [...jobs].sort((a, b) => a.number - b.number)) {
    const root = find(job.id);
    groups.set(root, [...(groups.get(root) ?? []), job]);
  }
  return [...groups.values()];
}

function layoutFlow(group: readonly Job[], allEdges: readonly JobEdge[], metrics: GraphMetrics): JobFlow {
  const ids = new Set(group.map((job) => job.id));
  const edges = allEdges.filter((edge) => ids.has(edge.from) && ids.has(edge.to));
  const parents = new Map<string, string[]>();
  const children = new Map<string, string[]>();
  for (const edge of edges) {
    parents.set(edge.to, [...(parents.get(edge.to) ?? []), edge.from]);
    children.set(edge.from, [...(children.get(edge.from) ?? []), edge.to]);
  }

  // Ebene = längster Weg von einer Wurzel; ein Zyklus (sollte es nicht geben) wird beim Besuch abgeschnitten.
  const layerOf = new Map<string, number>();
  const visiting = new Set<string>();
  const layer = (id: string): number => {
    const known = layerOf.get(id);
    if (known !== undefined) {
      return known;
    }
    if (visiting.has(id)) {
      return 0;
    }
    visiting.add(id);
    const value = Math.max(-1, ...(parents.get(id) ?? []).map(layer)) + 1;
    visiting.delete(id);
    layerOf.set(id, value);
    return value;
  };
  const sparse: (string[] | undefined)[] = [];
  for (const job of group) {
    const index = layer(job.id);
    (sparse[index] ??= []).push(job.id);
  }
  const layers = sparse.filter((row): row is string[] => row !== undefined);

  // Reihenfolge je Ebene: Schwerpunkt der Eltern bzw. Kinder (Barycenter), ein paar Durchgänge nach unten und oben.
  const position = new Map<string, number>();
  const remember = (): void => {
    for (const row of layers) {
      row.forEach((id, index) => position.set(id, index));
    }
  };
  remember();
  const sortBy = (row: string[], neighbours: Map<string, string[]>): void => {
    const weight = new Map(
      row.map((id): [string, number] => {
        const around = (neighbours.get(id) ?? []).map((other) => position.get(other)).filter((value): value is number => value !== undefined);
        return [id, around.length === 0 ? (position.get(id) ?? 0) : around.reduce((sum, value) => sum + value, 0) / around.length];
      }),
    );
    row.sort((a, b) => (weight.get(a) ?? 0) - (weight.get(b) ?? 0));
    row.forEach((id, index) => position.set(id, index));
  };
  for (let sweep = 0; sweep < 4; sweep++) {
    for (const row of layers.slice(1)) {
      sortBy(row, parents);
    }
    for (const row of layers.slice(0, -1).reverse()) {
      sortBy(row, children);
    }
  }

  // x: jede Ebene möglichst unter der Mitte ihrer Eltern, ohne Überlappung; danach alles bei 0 beginnen lassen.
  const step = metrics.nodeWidth + metrics.gapX;
  const xOf = new Map<string, number>();
  layers.forEach((row, index) => {
    if (index === 0) {
      row.forEach((id, column) => xOf.set(id, column * step));
      return;
    }
    const wanted = row.map((id) => {
      const above = (parents.get(id) ?? []).map((other) => xOf.get(other)).filter((value): value is number => value !== undefined);
      return above.length === 0 ? 0 : above.reduce((sum, value) => sum + value, 0) / above.length;
    });
    const placed: number[] = [];
    wanted.forEach((value, column) => {
      placed.push(column === 0 ? value : Math.max(value, (placed[column - 1] ?? 0) + step));
    });
    // Nach rechts geschobene Knoten wieder um die halbe Verschiebung zurück, damit die Ebene mittig bleibt.
    const shift = placed.reduce((sum, value, column) => sum + value - (wanted[column] ?? 0), 0) / Math.max(1, placed.length);
    row.forEach((id, column) => xOf.set(id, (placed[column] ?? 0) - shift));
  });
  const minX = Math.min(...[...xOf.values()]);
  const byId = new Map(group.map((job): [string, Job] => [job.id, job]));
  const nodes: PositionedNode[] = layers.flatMap((row, index) =>
    row.flatMap((id) => {
      const job = byId.get(id);
      return job === undefined ? [] : [{ job, x: Math.round((xOf.get(id) ?? 0) - minX), y: index * (metrics.nodeHeight + metrics.gapY), layer: index }];
    }),
  );
  const nodeById = new Map(nodes.map((node): [string, PositionedNode] => [node.job.id, node]));
  const positioned: PositionedEdge[] = edges.flatMap((edge) => {
    const from = nodeById.get(edge.from);
    const to = nodeById.get(edge.to);
    return from === undefined || to === undefined ? [] : [{ ...edge, path: edgePath(from, to, metrics) }];
  });
  const width = Math.max(...nodes.map((node) => node.x + metrics.nodeWidth));
  const height = Math.max(...nodes.map((node) => node.y + metrics.nodeHeight));
  const first = group[0];
  if (first === undefined) {
    throw new Error("Ein Ablauf braucht mindestens einen Job.");
  }
  return { id: first.id, root: first, nodes, edges: positioned, width, height, latestNumber: Math.max(...group.map((job) => job.number)) };
}

/** Weiche Kurve von unten Mitte (Quelle) nach oben Mitte (Ziel). */
function edgePath(from: PositionedNode, to: PositionedNode, metrics: GraphMetrics): string {
  const x1 = from.x + metrics.nodeWidth / 2;
  const y1 = from.y + metrics.nodeHeight;
  const x2 = to.x + metrics.nodeWidth / 2;
  const y2 = to.y - 2;
  const bend = Math.max(24, (y2 - y1) / 2);
  return `M ${String(x1)} ${String(y1)} C ${String(x1)} ${String(y1 + bend)}, ${String(x2)} ${String(y2 - bend)}, ${String(x2)} ${String(y2)}`;
}
