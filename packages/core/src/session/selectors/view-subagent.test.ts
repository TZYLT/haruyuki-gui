/**
 * The subagent tree selector: one conversation's runs as a forest.
 *
 * Kept apart from `view.test.ts`, which is about the selector table as a whole.
 * This file owns two responsibilities of its own: the walk over parent ids, and
 * the figures one node publishes - including the difference between "the engine
 * measured zero" and "the report carried no figure at all".
 */

import type { ConversationEntity, SessionSnapshot, SubagentEntity } from "@haruyuki/protocol";
import { describe, expect, it } from "vitest";

import { createViewSelectors } from "./view.js";

/** A conversation with no turns of its own: the tree does not read them. */
function conversation(conversationId: string): ConversationEntity {
  return {
    conversationId,
    agentId: "agent-1",
    row: { title: `title-${conversationId}` },
    lastActivityAt: "2026-11-18T00:00:00Z",
    turns: [],
    context: null,
    incompleteTurnRefs: [],
  };
}

/** One subagent run; `parentAgentId` names the row above it. */
function subagent(
  subagentId: string,
  parentAgentId: string | null,
  conversationId: string | null = "conv-1",
): SubagentEntity {
  return {
    subagentId,
    parentAgentId,
    conversationId,
    type: null,
    description: null,
    status: "running",
    totalTokens: 10,
    durationMs: 20,
    error: null,
  };
}

/** One snapshot with `runs` filed under conv-1 and nothing else in it. */
function snapshotWith(runs: readonly SubagentEntity[]): SessionSnapshot {
  return {
    revision: 1,
    epoch: 1,
    agents: new Map(),
    conversations: new Map([["conv-1", conversation("conv-1")]]),
    turns: new Map(),
    blocks: new Map(),
    queues: new Map(),
    subagents: new Map([["conv-1", runs]]),
    usage: new Map(),
    approvals: new Map(),
    devices: new Map(),
  };
}

/** The tree the selector answers, required to have answered at all. */
function treeOf(snapshot: SessionSnapshot, conversationId = "conv-1"): readonly unknown[] {
  const selectors = createViewSelectors({ snapshot: () => snapshot });
  const outcome = selectors.run("view.subagentTree", { conversationId });

  expect(outcome.ok).toBe(true);

  return outcome.ok ? (outcome.value as readonly unknown[]) : [];
}

describe("view.subagentTree", () => {
  it("nests children under their parent in engine order, depth first", () => {
    const tree = treeOf(
      snapshotWith([
        subagent("root-a", null),
        subagent("child-b", "root-a"),
        subagent("grandchild-c", "child-b"),
        subagent("root-d", null),
        subagent("child-e", "root-d"),
      ]),
    ) as readonly { subagentId: string; children: readonly { subagentId: string }[] }[];

    expect(tree.map((node) => node.subagentId)).toEqual(["root-a", "root-d"]);
    expect(tree[0]?.children.map((node) => node.subagentId)).toEqual(["child-b"]);
  });

  it("keeps an unreadable token or duration figure absent rather than zero", () => {
    // The engine's own `0` is a measurement and stays 0; this is the other case,
    // a row whose figure cannot be read as a number at all. A page drawing 0
    // tokens for a run that is still working would be inventing a measurement.
    const tree = treeOf(
      snapshotWith([
        { ...subagent("root-a", null), totalTokens: Number.NaN, durationMs: Number.NaN },
      ]),
    ) as readonly { totalTokens: number | null; durationMs: number | null }[];

    expect(tree[0]?.totalTokens).toBeNull();
    expect(tree[0]?.durationMs).toBeNull();
  });

  it("ends on a parent chain that closes on itself instead of hanging", () => {
    // A names B as its parent and B names A: there is no root, so a walk that
    // waited for one would return nothing at all.
    const tree = treeOf(snapshotWith([subagent("a", "b"), subagent("b", "a")])) as readonly {
      subagentId: string;
      children: readonly { subagentId: string; children: readonly unknown[] }[];
    }[];

    const seen: string[] = [];

    const walk = (nodes: readonly { subagentId: string; children: readonly unknown[] }[]): void => {
      for (const node of nodes) {
        seen.push(node.subagentId);
        walk(node.children as readonly { subagentId: string; children: readonly unknown[] }[]);
      }
    };

    // The walk terminating is the assertion; the rest says nothing was lost.
    walk(tree as readonly { subagentId: string; children: readonly unknown[] }[]);
    expect(seen.sort()).toEqual(["a", "b"]);
    expect(tree.length).toBeGreaterThan(0);
  });

  it("returns an empty list for a conversation with no runs", () => {
    expect(treeOf(snapshotWith([]))).toEqual([]);
    expect(treeOf(snapshotWith([]), "conv-missing")).toEqual([]);
  });
});
