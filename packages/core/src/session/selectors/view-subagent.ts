/**
 * One conversation's subagent forest: the runs it started, nested by the parent
 * each row names.
 *
 * The rows arrive as a flat list in engine order and name their parent. Two
 * facts shape the walk:
 *
 * - **Engine order is kept.** A node's children appear in the order the rows
 *   carried them, never sorted.
 * - **A cycle must not recurse forever.** A parent chain that closes on itself
 *   has no root, so a roots-first walk would return nothing at all and hide rows
 *   that are really there. Instead each row is placed at most once, either under
 *   its parent or, when no root reached it, as a root of its own - and the
 *   recursion refuses to enter an id it is already inside. The visited set bounds
 *   the work by the number of rows and makes the walk terminate on any input.
 *
 * A figure the report did not carry stays `null`, never zero: a page has to be
 * able to say "unknown cost" instead of drawing 0 tokens as a measurement.
 */

import type { SessionSnapshot, SubagentEntity, SubagentNode } from "@haruyuki/protocol";

import { attempt, readCount, readId, readSubagentStatus, readText } from "./view-reads.js";

/**
 * One conversation's subagent forest.
 *
 * @param conversationId the conversation whose runs to nest
 * @param snapshot the snapshot holding the runs
 * @returns the roots, each subtree in engine order; empty when nothing ran
 */
export function subagentTreeOf(
  conversationId: string,
  snapshot: SessionSnapshot,
): readonly SubagentNode[] {
  const rows = snapshot.subagents.get(conversationId) ?? [];
  const byId = new Map<string, SubagentEntity>();
  const order: string[] = [];

  for (const row of rows) {
    const id = readId(attempt(() => row.subagentId, null));

    // First occurrence keeps the place, mirroring how a re-sent row is handled
    // everywhere else in this layer.
    if (id !== null && !byId.has(id)) {
      byId.set(id, row);
      order.push(id);
    }
  }

  const childrenOf = new Map<string, string[]>();

  for (const id of order) {
    const parentId = readId(attempt(() => byId.get(id)?.parentAgentId ?? null, null));

    if (parentId === null || parentId === id || !byId.has(parentId)) {
      continue;
    }

    const held = childrenOf.get(parentId);

    if (held === undefined) {
      childrenOf.set(parentId, [id]);
    } else if (!held.includes(id)) {
      held.push(id);
    }
  }

  const placed = new Set<string>();

  const build = (id: string, path: ReadonlySet<string>): SubagentNode | null => {
    // Already on the path: this edge would close a cycle, so it is dropped
    // rather than followed. Already placed elsewhere: a tree, not a graph.
    if (path.has(id) || placed.has(id)) {
      return null;
    }

    const row = byId.get(id);

    if (row === undefined) {
      return null;
    }

    placed.add(id);

    const nextPath = new Set(path);
    nextPath.add(id);

    const children: SubagentNode[] = [];

    for (const childId of childrenOf.get(id) ?? []) {
      const child = build(childId, nextPath);

      if (child !== null) {
        children.push(child);
      }
    }

    return Object.freeze({
      subagentId: id,
      status: readSubagentStatus(attempt(() => row.status, null)) ?? "pending",
      children: Object.freeze(children),
      // Null, not zero: a run whose report carried no figure has an unknown
      // cost, and a page must be able to say so rather than draw 0 tokens or
      // 0ms as if it had measured them.
      totalTokens: readCount(attempt(() => row.totalTokens, null)),
      durationMs: readCount(attempt(() => row.durationMs, null)),
      error: readText(attempt(() => row.error, null)),
    });
  };

  const roots: SubagentNode[] = [];

  // Pass one: the honest roots.
  for (const id of order) {
    const parentId = readId(attempt(() => byId.get(id)?.parentAgentId ?? null, null));

    if (parentId === null || parentId === id || !byId.has(parentId)) {
      const node = build(id, new Set());

      if (node !== null) {
        roots.push(node);
      }
    }
  }

  // Pass two: whatever no root reached - a cycle, or a row whose ancestor chain
  // is missing. Its own subtree is still a fact worth returning.
  for (const id of order) {
    if (placed.has(id)) {
      continue;
    }

    const node = build(id, new Set());

    if (node !== null) {
      roots.push(node);
    }
  }

  return Object.freeze(roots);
}
