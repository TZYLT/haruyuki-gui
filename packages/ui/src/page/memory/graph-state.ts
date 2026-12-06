/**
 * What the graph section may draw, as one closed set.
 *
 * The section is a second view of the list the page already holds, not a second
 * read: every arm below is derived from {@link MemoryListState}, so the graph
 * can never be drawn from an answer the folder is not drawn from, and a scope
 * change clears both at the same moment.
 *
 * ## Why `empty`, `unreadable` and `no-links` are three different sentences
 *
 * - `empty` means the store answered with no entries at all, so there is
 *   nothing a graph could draw. The section says that much; the folder column
 *   beside it already names the store's own state (off, no repository yet,
 *   empty) with the page's sentences, so this section does not repeat it.
 * - `unreadable` means the answer carried entries but stated no entry's links:
 *   the read did not ask for references, or the answer did not carry them. No
 *   graph can be honestly derived from that, and saying "no links" would be a
 *   confident false statement about this agent's memory.
 * - `no-links` means the answer was read with references and every one of them
 *   was empty: files exist, and none of them links anywhere. That is a real and
 *   ordinary state, and it is the one most stores are in.
 *
 * `partial` travels on the two graph-bearing arms, because a graph drawn from a
 * cut-short listing or with a dropped link is a part of the store and must say
 * so.
 */

import type { MemoryGraph, MemoryListState } from "./types.js";

/** One graph section's state. */
export type MemoryGraphState =
  /** The folder has not been read yet: the graph has nothing to draw from. */
  | { readonly kind: "idle" }
  /** The folder read is in flight. */
  | { readonly kind: "loading" }
  /**
   * The folder read failed, so there is no answer to draw a graph from.
   *
   * The arm carries no failure payload: the folder section states the reason
   * with the host's own words, and this section's claim is only that the graph
   * did not arrive. Carrying a second copy here would give the page two places
   * to say one thing.
   */
  | { readonly kind: "error" }
  /**
   * The store answered with no entries, so there is nothing to draw.
   *
   * The arm does not carry why: the folder column beside this section names the
   * store's own state with the page's sentences (off, no repository yet, empty),
   * and the graph's claim is only that it has no files to draw. Carrying the
   * reason here as well would put the same sentence on the page twice.
   */
  | { readonly kind: "empty" }
  /** The answer stated no entry's links, so no graph can be derived from it. */
  | { readonly kind: "unreadable" }
  /** Files exist and none of them links to another. */
  | { readonly kind: "no-links"; readonly graph: MemoryGraph }
  /** The graph, from a listing that stated links. */
  | { readonly kind: "ready"; readonly graph: MemoryGraph };

/**
 * Derive the graph section's state from the folder listing.
 *
 * @param state the folder listing as the page draws it
 * @returns the graph section's state
 */
export function memoryGraphStateOf(state: MemoryListState): MemoryGraphState {
  switch (state.kind) {
    case "idle":
      return { kind: "idle" };
    case "loading":
      return { kind: "loading" };
    case "error":
      return { kind: "error" };
    case "ready": {
      const reading = state.reading;

      if (reading.entries.length === 0) {
        return { kind: "empty" };
      }

      const graph = reading.graph;
      if (graph.kind === "unreadable") {
        return { kind: "unreadable" };
      }

      return graph.graph.links.length === 0
        ? { kind: "no-links", graph: graph.graph }
        : { kind: "ready", graph: graph.graph };
    }
  }
}
