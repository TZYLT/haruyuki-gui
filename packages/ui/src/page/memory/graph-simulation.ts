/**
 * Layout for the memory graph. Every file gets a label-sized cell. Neighbours
 * occupy consecutive cells and tug on one another without pulling a whole
 * group into the same spot. Both placement and one frame take linear time in
 * the size of the graph, including when none of the files are linked.
 */

import type { MemoryGraph, MemoryGraphLink, MemoryGraphNode } from "./types.js";

const CELL_WIDTH = 160;
const CELL_HEIGHT = 90;
const DEFAULT_COLUMNS = 3;
export const SETTLE_ENERGY_THRESHOLD = 0.04;
export const MAX_SIMULATION_TICKS = 100;

export interface GraphSize {
  readonly columns: number;
  readonly width: number;
  readonly height: number;
}

/** A resize can fit more cells across, but never stretches their contents. */
export function graphColumns(width: number): number {
  return Math.max(1, Math.floor(width / CELL_WIDTH));
}

export function graphSize(count: number, available = DEFAULT_COLUMNS): GraphSize {
  const columns = Math.max(1, Math.min(count, available));
  return {
    columns,
    width: columns * CELL_WIDTH,
    height: Math.max(1, Math.ceil(count / columns)) * CELL_HEIGHT,
  };
}

export interface SimulatedNode {
  readonly node: MemoryGraphNode;
  readonly x: number;
  readonly y: number;
  readonly anchorX: number;
  readonly anchorY: number;
  readonly vx: number;
  readonly vy: number;
}

/** Leave room for the complete label when dragging against a boundary. */
export function clampGraphCoordinate(
  x: number,
  y: number,
  size: GraphSize,
): {
  readonly x: number;
  readonly y: number;
} {
  return {
    x: Math.max(64, Math.min(size.width - 64, x)),
    y: Math.max(20, Math.min(size.height - 36, y)),
  };
}

/** Visit each connected component before starting the next, retaining isolated files. */
function groupedNodes(graph: MemoryGraph): MemoryGraphNode[] {
  const pending = new Map(graph.nodes.map((node) => [node.path, node]));
  const neighbours = new Map<string, string[]>();
  for (const node of graph.nodes) neighbours.set(node.path, []);
  for (const { from, to } of graph.links) {
    neighbours.get(from)?.push(to);
    neighbours.get(to)?.push(from);
  }

  const ordered: MemoryGraphNode[] = [];
  function visit(path: string): void {
    const node = pending.get(path);
    if (!node) return;
    ordered.push(node);
    pending.delete(path);
  }

  for (const [path, links] of neighbours) {
    if (!links.length || !pending.has(path)) continue;
    const start = ordered.length;
    visit(path);
    for (let i = start; i < ordered.length; i++) {
      const node = ordered[i]!;
      for (const neighbour of neighbours.get(node.path) ?? []) visit(neighbour);
    }
  }
  return ordered.concat([...pending.values()]);
}

/** Turn at row ends so a reference chain doesn't jump back across the graph. */
export function createInitialSimulationNodes(
  graph: MemoryGraph,
  size = graphSize(graph.nodes.length),
): readonly SimulatedNode[] {
  return groupedNodes(graph).map((node, index) => {
    const row = Math.floor(index / size.columns);
    const slot = index % size.columns;
    const column = row % 2 === 0 ? slot : size.columns - 1 - slot;
    const x = (column + 0.5) * CELL_WIDTH;
    const y = row * CELL_HEIGHT + 36;
    return { node, x, y, anchorX: x, anchorY: y, vx: 0, vy: 0 };
  });
}

/** Balance link attraction against the anchor for each label, even on high-degree hubs. */
export function stepForceSimulation(
  nodes: readonly SimulatedNode[],
  links: readonly MemoryGraphLink[],
  pinnedPath: string | null = null,
): { readonly nodes: readonly SimulatedNode[]; readonly energy: number } {
  const forces = new Map(nodes.map((entry) => [entry.node.path, { entry, x: 0, y: 0 }]));
  for (const { from, to } of links) {
    const a = forces.get(from);
    const b = forces.get(to);
    if (!a || !b) continue;
    const dx = b.entry.x - a.entry.x;
    const dy = b.entry.y - a.entry.y;
    const distance = Math.hypot(dx, dy) || 1;
    a.x += dx / distance;
    a.y += dy / distance;
    b.x -= dx / distance;
    b.y -= dy / distance;
  }

  let energy = 0;
  const next = nodes.map((entry) => {
    if (entry.node.path === pinnedPath) return { ...entry, vx: 0, vy: 0 };
    const force = forces.get(entry.node.path)!;
    const strength = Math.max(1, Math.hypot(force.x, force.y));
    const targetX = entry.anchorX + (12 * force.x) / strength;
    const targetY = entry.anchorY + (10 * force.y) / strength;
    const vx = entry.vx * 0.5 + (targetX - entry.x) * 0.12;
    const vy = entry.vy * 0.5 + (targetY - entry.y) * 0.12;
    energy += vx * vx + vy * vy;
    return { ...entry, x: entry.x + vx, y: entry.y + vy, vx, vy };
  });
  return { nodes: next, energy };
}
