import type { KnowledgeGraphNode, KnowledgeGraphResponse } from "@orca/protocol";
import type Graph from "graphology";
import type Sigma from "sigma";
import { clusterColor, edgeLook, nodeLook, nodeSize, paddedHull, type Point, withAlpha } from "./knowledge-graph-model";

// The drawing of the graph: layout (deterministic start, then ForceAtlas2) and sigma (WebGL) with two canvases around it
// (cluster areas below, rings of proposed entries and labels above). Loaded lazily so that the libraries stay out of the
// main bundle. `buildScene` throws if WebGL is missing; the caller then shows the lists only.

/** The libraries, loaded on first use. */
export interface GraphLibraries {
  readonly Sigma: typeof Sigma;
  readonly Graph: typeof Graph;
  readonly forceAtlas2: typeof import("graphology-layout-forceatlas2").default;
}

export async function loadGraphLibraries(): Promise<GraphLibraries> {
  const [sigma, graphology, layout] = await Promise.all([import("sigma"), import("graphology"), import("graphology-layout-forceatlas2")]);
  return { Sigma: sigma.default, Graph: graphology.default, forceAtlas2: layout.default };
}

/** A small stable number (0 to 1) from a text, for the start positions. */
function hashUnit(text: string, salt: number): number {
  let hash = 2166136261 ^ salt;
  for (let index = 0; index < text.length; index += 1) {
    hash = Math.imul(hash ^ text.charCodeAt(index), 16777619);
  }
  return ((hash >>> 0) % 100_000) / 100_000;
}

/**
 * Start positions: every cluster gets a place on a circle (larger clusters get more room), its entries lie around it at
 * a stable pseudo-random offset. The same graph always starts the same way, so the picture is calm between reloads.
 */
export function initialPositions(nodes: readonly Pick<KnowledgeGraphNode, "id" | "clusterId">[]): Map<string, Point> {
  const sizes = new Map<number, number>();
  for (const node of nodes) {
    sizes.set(node.clusterId, (sizes.get(node.clusterId) ?? 0) + 1);
  }
  const clusters = [...sizes.keys()].sort((a, b) => a - b);
  const radius = 40 + 22 * Math.sqrt(nodes.length);
  const positions = new Map<string, Point>();
  for (const node of nodes) {
    const slot = clusters.indexOf(node.clusterId);
    const angle = clusters.length <= 1 ? 0 : (2 * Math.PI * slot) / clusters.length;
    const centre = { x: clusters.length <= 1 ? 0 : radius * Math.cos(angle), y: clusters.length <= 1 ? 0 : radius * Math.sin(angle) };
    const spread = 10 + 7 * Math.sqrt(sizes.get(node.clusterId) ?? 1);
    const around = 2 * Math.PI * hashUnit(node.id, 1);
    const distance = spread * Math.sqrt(hashUnit(node.id, 2));
    positions.set(node.id, { x: centre.x + distance * Math.cos(around), y: centre.y + distance * Math.sin(around) });
  }
  return positions;
}

/** What `buildScene` needs. */
export interface SceneOptions {
  readonly graph: KnowledgeGraphResponse;
  readonly dark: boolean;
  /** Where sigma draws, and the canvases for cluster areas (below) and rings and labels (above). */
  readonly host: HTMLElement;
  readonly hulls: HTMLCanvasElement;
  readonly marks: HTMLCanvasElement;
  readonly wrap: HTMLElement;
  readonly selectedId: string | null;
  readonly focusedId: string | null;
  readonly onSelect: (id: string) => void;
}

/** A drawn graph. */
export interface GraphScene {
  setHighlight(selectedId: string | null, focusedId: string | null): void;
  /** Moves the camera to the node and zooms in. */
  focus(id: string): void;
  kill(): void;
}

interface NodeAttributes {
  x: number;
  y: number;
  size: number;
  color: string;
  label: string;
  borderColor: string;
  hollow: boolean;
  faded: boolean;
  clusterId: number;
  degree: number;
  [key: string]: unknown;
}

interface EdgeAttributes {
  size: number;
  color: string;
  [key: string]: unknown;
}

/** Draws the graph into the host and the two canvases. Throws without WebGL. */
export function buildScene(libraries: GraphLibraries, options: SceneOptions): GraphScene {
  const { graph: data, dark } = options;
  const graph = new libraries.Graph<NodeAttributes, EdgeAttributes>({ multi: true, type: "undirected" });
  const starts = initialPositions(data.nodes);
  for (const node of data.nodes) {
    const look = nodeLook(node);
    const start = starts.get(node.id) ?? { x: 0, y: 0 };
    graph.addNode(node.id, { x: start.x, y: start.y, size: nodeSize(node.degree), color: look.color, label: node.title, borderColor: look.borderColor, hollow: look.hollow, faded: look.faded, clusterId: node.clusterId, degree: node.degree });
  }
  for (const edge of data.edges) {
    const look = edgeLook(edge.kind, dark);
    graph.addEdgeWithKey(edge.id, edge.from, edge.to, { size: look.size, color: look.color });
  }
  if (graph.size > 0) {
    const settings = libraries.forceAtlas2.inferSettings(graph);
    libraries.forceAtlas2.assign(graph, { iterations: graph.order > 600 ? 120 : 400, settings: { ...settings, gravity: 0.35, scalingRatio: 60, slowDown: 2, barnesHutOptimize: graph.order > 400, adjustSizes: false } });
  }

  let hovered: string | null = null;
  let selected = options.selectedId;
  let focused = options.focusedId;
  const labelColor = dark ? "#e5e7eb" : "#1f2937";
  const neighbours = (id: string): Set<string> => new Set(graph.hasNode(id) ? graph.neighbors(id) : []);

  const sigma = new libraries.Sigma(graph, options.host, {
    settings: { renderEdgeLabels: false, labelRenderedSizeThreshold: 7, labelDensity: 0.35, labelGridCellSize: 140, enableEdgeEvents: false, minCameraRatio: 0.03, maxCameraRatio: 8, stagePadding: 40 },
    nodeReducer: (id, display, attributes) => {
      const active = hovered ?? focused;
      const near = active === null ? undefined : neighbours(active);
      const dimmed = active !== null && id !== active && near?.has(id) !== true;
      const isSelected = id === selected;
      const strong = isSelected || id === active;
      return {
        color: dimmed ? withAlpha("#94a3b8", 0.2) : display.color,
        label: strong || (!dimmed && (attributes.degree >= 7 || near?.has(id) === true)) ? attributes.label : null,
        labelColor,
        size: strong ? display.size * 1.35 : display.size,
        zIndex: strong ? 3 : dimmed ? 0 : 1,
        highlighted: strong,
      };
    },
    edgeReducer: (id, display) => {
      const active = hovered ?? focused;
      if (active === null) {
        return {};
      }
      const [from, to] = graph.extremities(id);
      return from === active || to === active ? { size: Math.max(2, display.size + 0.8) } : { color: dark ? "rgba(148, 163, 184, 0.12)" : "rgba(100, 116, 139, 0.12)" };
    },
  });

  const draw = (): void => {
    const width = options.wrap.clientWidth;
    const height = options.wrap.clientHeight;
    const ratio = window.devicePixelRatio || 1;
    for (const canvas of [options.hulls, options.marks]) {
      if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
        canvas.width = Math.round(width * ratio);
        canvas.height = Math.round(height * ratio);
      }
    }
    const under = options.hulls.getContext("2d");
    const over = options.marks.getContext("2d");
    if (under === null || over === null) {
      return;
    }
    under.setTransform(ratio, 0, 0, ratio, 0, 0);
    over.setTransform(ratio, 0, 0, ratio, 0, 0);
    under.clearRect(0, 0, width, height);
    over.clearRect(0, 0, width, height);
    // Cluster areas.
    const byCluster = new Map<number, Point[]>();
    graph.forEachNode((_id, attributes) => {
      const at = sigma.graphToViewport({ x: attributes.x, y: attributes.y });
      byCluster.set(attributes.clusterId, [...(byCluster.get(attributes.clusterId) ?? []), at]);
    });
    for (const [clusterId, points] of byCluster) {
      if (points.length < 2) {
        continue;
      }
      const hull = paddedHull(points, 26);
      const color = clusterColor(clusterId);
      under.beginPath();
      hull.forEach((point, index) => {
        if (index === 0) {
          under.moveTo(point.x, point.y);
        } else {
          under.lineTo(point.x, point.y);
        }
      });
      under.closePath();
      under.fillStyle = withAlpha(color, dark ? 0.16 : 0.1);
      under.fill();
      under.lineWidth = 1.5;
      under.strokeStyle = withAlpha(color, dark ? 0.5 : 0.4);
      under.stroke();
    }
    // Rings of proposed entries: dashed and hollow.
    graph.forEachNode((id, attributes) => {
      if (!attributes.hollow) {
        return;
      }
      const display = sigma.getNodeDisplayData(id);
      if (display === undefined || display.visibility === "hidden") {
        return;
      }
      const at = sigma.graphToViewport({ x: attributes.x, y: attributes.y });
      over.beginPath();
      over.arc(at.x, at.y, Math.max(3, sigma.scaleSize(display.size)), 0, 2 * Math.PI);
      over.setLineDash([3, 2.5]);
      over.lineWidth = 2;
      over.strokeStyle = attributes.borderColor;
      over.stroke();
      over.setLineDash([]);
    });
    // The selected node gets a ring as well.
    for (const id of new Set([selected, focused])) {
      if (id === null || !graph.hasNode(id)) {
        continue;
      }
      const attributes = graph.getNodeAttributes(id);
      const display = sigma.getNodeDisplayData(id);
      const at = sigma.graphToViewport({ x: attributes.x, y: attributes.y });
      over.beginPath();
      over.arc(at.x, at.y, Math.max(5, sigma.scaleSize(display?.size ?? attributes.size)) + 4, 0, 2 * Math.PI);
      over.lineWidth = 2;
      over.strokeStyle = dark ? "#f8fafc" : "#0f172a";
      over.stroke();
    }
  };
  sigma.on("afterRender", draw);
  sigma.on("clickNode", ({ node }) => {
    options.onSelect(node);
  });
  sigma.on("enterNode", ({ node }) => {
    hovered = node;
    sigma.refresh();
  });
  sigma.on("leaveNode", () => {
    hovered = null;
    sigma.refresh();
  });
  draw();

  return {
    setHighlight(selectedId, focusedId) {
      selected = selectedId;
      focused = focusedId;
      sigma.refresh();
    },
    focus(id) {
      const display = sigma.getNodeDisplayData(id);
      if (display !== undefined) {
        void sigma.getCamera().animate({ x: display.x, y: display.y, ratio: 0.4 }, { duration: 450 });
      }
    },
    kill() {
      sigma.kill();
    },
  };
}
