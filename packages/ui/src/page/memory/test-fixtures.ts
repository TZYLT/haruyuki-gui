/**
 * Fixtures for the memory page tests.
 *
 * Every value is synthetic. The shapes mirror what a host hands the page after
 * it decoded the capability's answer, so the tests exercise the page's inputs
 * rather than a second decoder.
 */

import { createMemoryTranslator } from "./copy.js";
import type {
  MemoryCommit,
  MemoryFileContent,
  MemoryFileEntry,
  MemoryGraph,
  MemoryGraphNode,
  MemoryGraphReading,
  MemoryListReading,
  MemoryPageInjection,
  MemoryReadings,
  MemoryScope,
} from "./types.js";

/**
 * One scope.
 *
 * @param overrides fields to replace
 * @returns the scope
 */
export function memoryScopeFixture(overrides: Partial<MemoryScope> = {}): MemoryScope {
  return { homeId: "home-a", agentId: "agent-a", generation: 1, ...overrides };
}

/**
 * One folder entry.
 *
 * @param overrides fields to replace
 * @returns the entry
 */
export function memoryEntryFixture(overrides: Partial<MemoryFileEntry> = {}): MemoryFileEntry {
  return {
    path: "notes/today.md",
    isSystem: false,
    description: null,
    sizeBytes: 42,
    kind: "markdown",
    ...overrides,
  };
}

/**
 * One completed listing.
 *
 * @param overrides fields to replace
 * @returns the listing
 */
export function memoryListFixture(overrides: Partial<MemoryListReading> = {}): MemoryListReading {
  return {
    entries: [memoryEntryFixture()],
    done: true,
    total: 1,
    memfsEnabled: true,
    memfsInitialized: true,
    // A listing read without the references flag: the graph says so rather than
    // claiming this file links nowhere. A test that draws a graph supplies one.
    graph: { kind: "unreadable" },
    ...overrides,
  };
}

/**
 * One graph with no links: the ordinary shape of a store nothing links in.
 *
 * @param overrides fields to replace
 * @returns the graph
 */
export function memoryGraphFixture(overrides: Partial<MemoryGraph> = {}): MemoryGraph {
  return {
    nodes: [
      memoryGraphNodeFixture(),
      memoryGraphNodeFixture({ path: "notes/plan.md", description: "Plan" }),
    ],
    links: [],
    partial: false,
    total: 2,
    refused: [],
    missing: [],
    ...overrides,
  };
}

/**
 * One graph node.
 *
 * @param overrides fields to replace
 * @returns the node
 */
export function memoryGraphNodeFixture(overrides: Partial<MemoryGraphNode> = {}): MemoryGraphNode {
  return {
    path: "notes/today.md",
    isSystem: false,
    description: null,
    kind: "markdown",
    ...overrides,
  };
}

/**
 * One listing that carries a graph.
 *
 * @param graph the graph it states
 * @param overrides fields to replace
 * @returns the listing
 */
export function memoryListWithGraphFixture(
  graph: MemoryGraph,
  overrides: Partial<MemoryListReading> = {},
): MemoryListReading {
  const entries = graph.nodes.map((node) => memoryEntryFixture({ path: node.path }));
  const reading: MemoryGraphReading = { kind: "graph", graph };

  return memoryListFixture({
    entries,
    total: entries.length,
    graph: reading,
    ...overrides,
  });
}

/**
 * One file read.
 *
 * @param overrides fields to replace
 * @returns the read
 */
export function memoryFileFixture(overrides: Partial<MemoryFileContent> = {}): MemoryFileContent {
  const content = "# Today\nA note kept by the agent.\n";

  return {
    path: "notes/today.md",
    content,
    encoding: "utf8",
    truncated: false,
    sizeBytes: content.length,
    returnedChars: content.length,
    ...overrides,
  };
}

/**
 * One history commit.
 *
 * @param overrides fields to replace
 * @returns the commit
 */
export function memoryCommitFixture(overrides: Partial<MemoryCommit> = {}): MemoryCommit {
  return {
    sha: "0123456789abcdef0123456789abcdef01234567",
    message: "remember the standup notes",
    timestamp: "2026-11-30T09:12:00.000Z",
    authorName: "agent-a",
    ...overrides,
  };
}

/**
 * One set of readings, stamped with the given scope.
 *
 * @param overrides fields to replace
 * @returns the readings
 */
export function memoryReadingsFixture(overrides: Partial<MemoryReadings> = {}): MemoryReadings {
  const scope = overrides.scope ?? memoryScopeFixture();

  return {
    scope,
    list: { kind: "ready", reading: memoryListFixture() },
    file: { kind: "ready", file: memoryFileFixture() },
    history: { kind: "empty", path: "notes/today.md", truncated: false },
    ...overrides,
  };
}

/**
 * One complete injection.
 *
 * @param overrides fields to replace
 * @returns the injection
 */
export function memoryInjectionFixture(
  overrides: Partial<MemoryPageInjection> = {},
): MemoryPageInjection {
  return {
    scope: memoryScopeFixture(),
    link: { status: "connected" },
    readings: memoryReadingsFixture(),
    t: createMemoryTranslator(),
    ...overrides,
  };
}
