import { describe, expect, it } from "vitest";

import {
  GRAPH_VIEW_HEIGHT,
  GRAPH_VIEW_WIDTH,
  MAX_SIMULATION_TICKS,
  SETTLE_ENERGY_THRESHOLD,
  createInitialSimulationNodes,
  stepForceSimulation,
} from "./graph-simulation.js";
import { memoryGraphFixture, memoryGraphNodeFixture } from "./test-fixtures.js";

describe("memory graph force simulation", () => {
  it("places initial nodes deterministically", () => {
    const graph = memoryGraphFixture({ links: [] });

    const first = createInitialSimulationNodes(graph);
    const second = createInitialSimulationNodes(graph);

    expect(first).toEqual(second);
    expect(first).toHaveLength(2);
    expect(first[0]?.vx).toBe(0);
    expect(first[0]?.vy).toBe(0);
  });

  it("settles smoothly below the energy threshold within bounded ticks", () => {
    const graph = memoryGraphFixture({
      nodes: [
        memoryGraphNodeFixture({ path: "a.md", isSystem: true }),
        memoryGraphNodeFixture({ path: "b.md", isSystem: false }),
        memoryGraphNodeFixture({ path: "c.md", isSystem: false }),
        memoryGraphNodeFixture({ path: "d.md", isSystem: false }),
      ],
      links: [
        { from: "a.md", to: "b.md" },
        { from: "b.md", to: "c.md" },
      ],
    });

    let current = createInitialSimulationNodes(graph);
    let energy = Number.POSITIVE_INFINITY;
    let ticks = 0;

    while (energy >= SETTLE_ENERGY_THRESHOLD && ticks < MAX_SIMULATION_TICKS) {
      const next = stepForceSimulation(current, graph.links);
      current = next.nodes;
      energy = next.energy;
      ticks += 1;
    }

    expect(ticks).toBeLessThan(MAX_SIMULATION_TICKS);
    expect(energy).toBeLessThan(SETTLE_ENERGY_THRESHOLD);
    for (const node of current) {
      expect(node.x).toBeGreaterThanOrEqual(0);
      expect(node.x).toBeLessThanOrEqual(GRAPH_VIEW_WIDTH);
      expect(node.y).toBeGreaterThanOrEqual(0);
      expect(node.y).toBeLessThanOrEqual(GRAPH_VIEW_HEIGHT);
    }
  });

  it("keeps a pinned node fixed while neighbors react", () => {
    const graph = memoryGraphFixture({
      links: [{ from: "notes/today.md", to: "notes/plan.md" }],
    });
    const initial = createInitialSimulationNodes(graph);
    const pinnedBefore = initial[0]!;
    const neighborBefore = initial[1]!;

    const { nodes: after } = stepForceSimulation(initial, graph.links, pinnedBefore.node.path);

    expect(after[0]?.x).toBe(pinnedBefore.x);
    expect(after[0]?.y).toBe(pinnedBefore.y);
    expect(after[0]?.vx).toBe(0);
    expect(after[0]?.vy).toBe(0);
    expect(after[1]?.x !== neighborBefore.x || after[1]?.y !== neighborBefore.y).toBe(true);
  });
});
