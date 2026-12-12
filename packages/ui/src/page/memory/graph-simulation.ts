/**
 * Pure force-directed layout simulation for the memory knowledge graph.
 *
 * Initial positions are deterministic (a ring ordered by `graph.nodes`), so
 * first render and SSR always produce the same coordinates. Each simulation step
 * applies node-node repulsion, edge spring attraction, center gravity, and
 * velocity damping, then reports total kinetic energy so the caller can stop
 * animating once the graph settles.
 */

import type { MemoryGraph, MemoryGraphLink, MemoryGraphNode } from "./types.js";

/** Drawing surface width, in SVG user units. */
export const GRAPH_VIEW_WIDTH = 420;
/** Drawing surface height, in SVG user units. */
export const GRAPH_VIEW_HEIGHT = 320;
const CENTER_X = GRAPH_VIEW_WIDTH / 2;
const CENTER_Y = GRAPH_VIEW_HEIGHT / 2;

/** Ring radius, in user units, for a small and a large store. */
const NARROW_RADIUS = 96;
const WIDE_RADIUS = 132;
/** How many nodes a ring can hold before switching to the wider radius. */
const WIDE_RING_AT = 10;

/** Padding from SVG edges so node circles and labels stay inside the viewBox. */
const BOUNDARY_PADDING_X = 28;
const BOUNDARY_PADDING_Y = 28;

/** Simulation tuning constants. */
const REPULSION_STRENGTH = 1800;
const MIN_DISTANCE_SQ = 16;
const SPRING_REST_LENGTH = 84;
const SPRING_STRENGTH = 0.045;
const CENTER_GRAVITY = 0.018;
const VELOCITY_DAMPING = 0.82;
const MAX_SPEED = 14;
/** Kinetic energy threshold below which the simulation is considered settled. */
export const SETTLE_ENERGY_THRESHOLD = 0.04;
/** Upper bound on ticks per settle run so a dense graph cannot loop forever. */
export const MAX_SIMULATION_TICKS = 240;

/** A simulated node with position and velocity in SVG user units. */
export interface SimulatedNode {
  readonly node: MemoryGraphNode;
  readonly x: number;
  readonly y: number;
  readonly vx: number;
  readonly vy: number;
}

/** Clamp a coordinate within the padded SVG viewBox. */
export function clampGraphCoordinate(
  x: number,
  y: number,
): { readonly x: number; readonly y: number } {
  return {
    x: Math.max(BOUNDARY_PADDING_X, Math.min(GRAPH_VIEW_WIDTH - BOUNDARY_PADDING_X, x)),
    y: Math.max(BOUNDARY_PADDING_Y, Math.min(GRAPH_VIEW_HEIGHT - BOUNDARY_PADDING_Y, y)),
  };
}

/**
 * Create deterministic initial node positions on a ring.
 *
 * @param graph the memory graph
 * @returns initial simulated nodes with zero velocity
 */
export function createInitialSimulationNodes(graph: MemoryGraph): readonly SimulatedNode[] {
  const count = graph.nodes.length;
  if (count === 0) return [];

  if (count === 1) {
    return [
      {
        node: graph.nodes[0] as MemoryGraphNode,
        x: CENTER_X,
        y: CENTER_Y,
        vx: 0,
        vy: 0,
      },
    ];
  }

  const radius = count >= WIDE_RING_AT ? WIDE_RADIUS : NARROW_RADIUS;

  return graph.nodes.map((node, index) => {
    const angle = -Math.PI / 2 + (2 * Math.PI * index) / count;
    return {
      node,
      x: CENTER_X + radius * Math.cos(angle),
      y: CENTER_Y + radius * Math.sin(angle),
      vx: 0,
      vy: 0,
    };
  });
}

/**
 * Advance the force-directed simulation by one step.
 *
 * @param nodes current simulated nodes
 * @param links graph links
 * @param pinnedPath path of a node currently pinned by pointer drag, or `null`
 * @returns updated nodes and total kinetic energy after the step
 */
export function stepForceSimulation(
  nodes: readonly SimulatedNode[],
  links: readonly MemoryGraphLink[],
  pinnedPath: string | null = null,
): { readonly nodes: readonly SimulatedNode[]; readonly energy: number } {
  const count = nodes.length;
  if (count === 0) return { nodes, energy: 0 };

  const fx = new Float64Array(count);
  const fy = new Float64Array(count);
  const indexByPath = new Map<string, number>();

  for (let i = 0; i < count; i++) {
    const entry = nodes[i] as SimulatedNode;
    indexByPath.set(entry.node.path, i);
  }

  // 1. Pairwise node-node repulsion.
  for (let i = 0; i < count; i++) {
    const a = nodes[i] as SimulatedNode;
    for (let j = i + 1; j < count; j++) {
      const b = nodes[j] as SimulatedNode;
      let dx = b.x - a.x;
      let dy = b.y - a.y;
      if (dx === 0 && dy === 0) {
        dx = 1;
        dy = 0;
      }
      const distSq = Math.max(dx * dx + dy * dy, MIN_DISTANCE_SQ);
      const dist = Math.sqrt(distSq);
      const force = REPULSION_STRENGTH / distSq;
      const pushX = (dx / dist) * force;
      const pushY = (dy / dist) * force;

      fx[i] = (fx[i] ?? 0) - pushX;
      fy[i] = (fy[i] ?? 0) - pushY;
      fx[j] = (fx[j] ?? 0) + pushX;
      fy[j] = (fy[j] ?? 0) + pushY;
    }
  }

  // 2. Edge spring attraction.
  for (const link of links) {
    const fromIdx = indexByPath.get(link.from);
    const toIdx = indexByPath.get(link.to);
    if (fromIdx === undefined || toIdx === undefined || fromIdx === toIdx) continue;

    const from = nodes[fromIdx] as SimulatedNode;
    const to = nodes[toIdx] as SimulatedNode;
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const dist = Math.hypot(dx, dy) || 1;
    const displacement = dist - SPRING_REST_LENGTH;
    const force = SPRING_STRENGTH * displacement;
    const pullX = (dx / dist) * force;
    const pullY = (dy / dist) * force;

    fx[fromIdx] = (fx[fromIdx] ?? 0) + pullX;
    fy[fromIdx] = (fy[fromIdx] ?? 0) + pullY;
    fx[toIdx] = (fx[toIdx] ?? 0) - pullX;
    fy[toIdx] = (fy[toIdx] ?? 0) - pullY;
  }

  // 3. Center gravity + velocity integration with damping.
  let energy = 0;
  const nextNodes: SimulatedNode[] = new Array(count);

  for (let i = 0; i < count; i++) {
    const entry = nodes[i] as SimulatedNode;
    if (entry.node.path === pinnedPath) {
      nextNodes[i] = { ...entry, vx: 0, vy: 0 };
      continue;
    }

    const gx = (CENTER_X - entry.x) * CENTER_GRAVITY;
    const gy = (CENTER_Y - entry.y) * CENTER_GRAVITY;

    let vx = (entry.vx + (fx[i] ?? 0) + gx) * VELOCITY_DAMPING;
    let vy = (entry.vy + (fy[i] ?? 0) + gy) * VELOCITY_DAMPING;

    const speed = Math.hypot(vx, vy);
    if (speed > MAX_SPEED) {
      const scale = MAX_SPEED / speed;
      vx *= scale;
      vy *= scale;
    }

    const clamped = clampGraphCoordinate(entry.x + vx, entry.y + vy);
    energy += vx * vx + vy * vy;

    nextNodes[i] = {
      node: entry.node,
      x: clamped.x,
      y: clamped.y,
      vx,
      vy,
    };
  }

  return { nodes: nextNodes, energy };
}
