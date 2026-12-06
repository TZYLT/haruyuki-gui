/**
 * The derivation rules, one case each.
 *
 * Every fixture is an answer in the shape the memory action's own reading has:
 * `entries` of decoded rows, each with `path`, `isSystem`, `description`,
 * `kind` and `references`. `references: null` is "the answer did not state this
 * entry's links"; `[]` is "asked, and this file links nowhere". The cases below
 * pin that difference, because collapsing it turns a build that forgot the flag
 * into a confident "no links".
 *
 * The real engine was also probed for this shape; see the evidence notes. One
 * fact from that probe is used here deliberately: a `[[target]]` naming no real
 * file produces **no reference at all**, so a reference whose target is not an
 * entry can only come from an inconsistent answer — which is why it is dropped
 * and recorded rather than drawn.
 */

import { describe, expect, it } from "vitest";

import { memoryGraphOf } from "./memory-graph.js";

/** One decoded list row, as the reply codec would hand it to the action. */
function row(
  path: string,
  references: readonly string[] | null,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    path,
    isSystem: false,
    description: null,
    kind: "markdown",
    references,
    ...overrides,
  };
}

/** One answer: entries plus the flags the action's reading carries. */
function answer(
  entries: readonly unknown[],
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    entries,
    total: entries.length,
    memfsEnabled: true,
    memfsInitialized: true,
    truncated: false,
    empty: entries.length === 0,
    chunks: 1,
    ...overrides,
  };
}

describe("memoryGraphOf", () => {
  it("draws one node per entry, in the answer's order", () => {
    const reading = memoryGraphOf(
      answer([
        row("system/core.md", [], { isSystem: true, description: "Core memory" }),
        row("alpha.md", []),
        row("beta.md", [], { kind: "image", description: null }),
      ]),
    );

    expect(reading.kind).toBe("graph");
    if (reading.kind !== "graph") return;

    expect(reading.graph.nodes).toEqual([
      { path: "system/core.md", isSystem: true, description: "Core memory", kind: "markdown" },
      { path: "alpha.md", isSystem: false, description: null, kind: "markdown" },
      { path: "beta.md", isSystem: false, description: null, kind: "image" },
    ]);
    expect(reading.graph.partial).toBe(false);
    expect(reading.graph.total).toBe(3);
  });

  it("draws one link per stated reference, from the entry that stated it", () => {
    const reading = memoryGraphOf(
      answer([
        row("alpha.md", ["beta.md", "system/core.md"]),
        row("beta.md", ["alpha.md"]),
        row("system/core.md", []),
      ]),
    );

    expect(reading.kind).toBe("graph");
    if (reading.kind !== "graph") return;

    expect(reading.graph.links).toEqual([
      { from: "alpha.md", to: "beta.md" },
      { from: "alpha.md", to: "system/core.md" },
      { from: "beta.md", to: "alpha.md" },
    ]);
    expect(reading.graph.partial).toBe(false);
  });

  it("deduplicates a pair the answer repeated, keeping the first", () => {
    const reading = memoryGraphOf(
      answer([row("alpha.md", ["beta.md", "beta.md"]), row("beta.md", [])]),
    );

    expect(reading.kind).toBe("graph");
    if (reading.kind !== "graph") return;

    expect(reading.graph.links).toEqual([{ from: "alpha.md", to: "beta.md" }]);
  });

  it("keeps a file that links nowhere as a node with no links", () => {
    const reading = memoryGraphOf(answer([row("alpha.md", []), row("beta.md", [])]));

    expect(reading.kind).toBe("graph");
    if (reading.kind !== "graph") return;

    expect(reading.graph.nodes).toHaveLength(2);
    expect(reading.graph.links).toEqual([]);
    expect(reading.graph.partial).toBe(false);
  });

  it("never makes a node of a reference the answer did not list, and says the graph is partial", () => {
    const reading = memoryGraphOf(answer([row("alpha.md", ["missing.md"]), row("gamma.md", [])]));

    expect(reading.kind).toBe("graph");
    if (reading.kind !== "graph") return;

    // The referenced path is not drawn as a node: nodes are entries.
    expect(reading.graph.nodes.map((node) => node.path)).toEqual(["alpha.md", "gamma.md"]);
    // And it is not drawn as a link either: it is recorded instead.
    expect(reading.graph.links).toEqual([]);
    expect(reading.graph.missing).toEqual([{ path: "missing.md", from: "alpha.md" }]);
    expect(reading.graph.partial).toBe(true);
  });

  it("refuses a path outside the memory root instead of drawing it, with the host's sentence", () => {
    const reading = memoryGraphOf(
      answer([
        row("alpha.md", ["../../secrets.md", "/absolute.md"]),
        row("beta.md", []),
        row("../outside.md", []),
      ]),
    );

    expect(reading.kind).toBe("graph");
    if (reading.kind !== "graph") return;

    expect(reading.graph.nodes.map((node) => node.path)).toEqual(["alpha.md", "beta.md"]);
    expect(reading.graph.links).toEqual([]);
    // Entry paths are checked before the links they state, so a refused entry is
    // reported before a refused reference: both are the same rule, in one pass
    // order a surface can reproduce.
    expect(reading.graph.refused.map((refusal) => refusal.path)).toEqual([
      "../outside.md",
      "../../secrets.md",
      "/absolute.md",
    ]);
    // The sentence is the host's own: the same text a refused memory.readFile
    // carries, so the graph never states a permission rule of its own.
    expect(reading.graph.refused[0]?.message).toBe(
      "A memory path must stay inside the memory root.",
    );
    expect(reading.graph.refused[1]?.message).toBe(
      "A memory path must stay inside the memory root.",
    );
    expect(reading.graph.refused[2]?.message).toBe(
      "A memory path must be relative to the memory root.",
    );
    expect(reading.graph.partial).toBe(true);
  });

  it("reports an answer with no entries as an empty graph, not an error", () => {
    const reading = memoryGraphOf(answer([]));

    expect(reading).toEqual({
      kind: "graph",
      graph: {
        nodes: [],
        links: [],
        partial: false,
        total: 0,
        refused: [],
        missing: [],
      },
    });
  });

  it("reports an answer that states no entry's references as unreadable, not as empty", () => {
    const reading = memoryGraphOf(answer([row("alpha.md", null), row("beta.md", null)]));

    expect(reading).toEqual({ kind: "unreadable" });
  });

  it("draws what is stated when only some entries carry references, and says it is partial", () => {
    const reading = memoryGraphOf(answer([row("alpha.md", ["beta.md"]), row("beta.md", null)]));

    expect(reading.kind).toBe("graph");
    if (reading.kind !== "graph") return;

    expect(reading.graph.links).toEqual([{ from: "alpha.md", to: "beta.md" }]);
    expect(reading.graph.partial).toBe(true);
  });

  it("carries the listing's own truncation into the graph's partial flag", () => {
    const reading = memoryGraphOf(
      answer([row("alpha.md", ["beta.md"]), row("beta.md", [])], { truncated: true }),
    );

    expect(reading.kind).toBe("graph");
    if (reading.kind !== "graph") return;

    expect(reading.graph.partial).toBe(true);
  });

  it("refuses an answer whose entries are not readable rows", () => {
    expect(memoryGraphOf({ entries: [{ path: "", isSystem: false }] })).toEqual({
      kind: "unreadable",
    });
    expect(memoryGraphOf({ entries: "not a list" })).toEqual({ kind: "unreadable" });
    expect(memoryGraphOf(null)).toEqual({ kind: "unreadable" });
  });

  it("never repeats a reference resolved from one entry to itself", () => {
    const reading = memoryGraphOf(answer([row("alpha.md", ["alpha.md"])]));

    expect(reading.kind).toBe("graph");
    if (reading.kind !== "graph") return;

    expect(reading.graph.links).toEqual([]);
  });
});
