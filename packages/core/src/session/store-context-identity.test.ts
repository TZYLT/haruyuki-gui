/**
 * Whose context pressure a conversation row carries.
 *
 * Every agent calls its primary conversation `default`, so the conversation map
 * is keyed by an id two agents share. A usage report names the agent it was read
 * for, and the pressure the store publishes must be derived for that pair: a
 * report from one agent's `default` may never become the figure drawn beside the
 * other agent's row, and a row whose owner never reported must show no figure
 * rather than somebody else's.
 *
 * The cases drive the store's two writing paths: the merged `usage.reported`
 * change, which carries the reporting agent, and the public `ingestUsage` call,
 * which does not and is therefore attributed to the row's owner. The selector
 * cases at the end read the answer through the same selector the pages ask.
 */

import { describe, expect, it } from "vitest";

import type { ConversationEntity, SessionSnapshot } from "@haruyuki/protocol";

import { createSessionStore } from "./store.js";

/** One merged usage report, as the merger writes it. */
function usageChange(options: {
  readonly conversationId: string;
  readonly agentId: string;
  readonly tokens: number;
  readonly at: number;
}): Record<string, unknown> {
  return {
    kind: "usage.reported",
    conversationId: options.conversationId,
    authorAgentId: options.agentId,
    runtimeAgentId: options.agentId,
    at: options.at,
    usage: { contextTokens: options.tokens },
  };
}

/** The pressure on one published conversation row, or `null`. */
function pressureOn(
  snapshot: SessionSnapshot,
  conversationId: string,
): ConversationEntity["context"] {
  return snapshot.conversations.get(conversationId)?.context ?? null;
}

/** The measured occupancy on one row, or `null` when the row measured none. */
function tokensOn(snapshot: SessionSnapshot, conversationId: string): number | null {
  return pressureOn(snapshot, conversationId)?.tokens ?? null;
}

/** One conversation row for an agent, with a ceiling so a ratio exists. */
function row(conversationId: string, agentId: string): Record<string, unknown> {
  return { id: conversationId, agent_id: agentId, context_window_limit: 100_000 };
}

/** Ask the selector the pages ask, ignoring the refusal arm's code. */
function contextFor(
  store: ReturnType<typeof createSessionStore>,
  params: Record<string, unknown>,
): unknown {
  return store.select({ instanceId: "context-identity", selector: "view.context", params }).value;
}

describe("a conversation id two agents share", () => {
  it("never lets one agent's report become the other's reading", () => {
    const store = createSessionStore();

    store.ingestAgents([{ id: "agent-a" }, { id: "agent-b" }]);
    store.ingestConversations([row("default", "agent-a")], { hasMore: false });

    // Agent A's report, filed on the shared id.
    store.ingest(
      usageChange({ conversationId: "default", agentId: "agent-a", tokens: 10_000, at: 1 }),
    );
    expect(pressureOn(store.getSnapshot(), "default")?.tokens).toBe(10_000);

    // Agent B's report arrives before B's conversation row does. The published row
    // still belongs to A, so B's figure is not A's pressure.
    store.ingest(
      usageChange({ conversationId: "default", agentId: "agent-b", tokens: 90_000, at: 2 }),
    );
    expect(pressureOn(store.getSnapshot(), "default")?.tokens).toBe(10_000);

    // B's row arrives and the id now names B's conversation. B's own report is the
    // figure that row carries, and the two agents' readings never merged.
    store.ingestConversations([row("default", "agent-b")], { hasMore: false });
    expect(store.getSnapshot().conversations.get("default")?.agentId).toBe("agent-b");
    expect(tokensOn(store.getSnapshot(), "default")).toBe(90_000);

    // Through the selector, each pair is answered from its own report: the row on
    // screen is B's, and A's figure is not provable for it any more.
    expect(contextFor(store, { conversationId: "default", agentId: "agent-b" })).toMatchObject({
      tokens: 90_000,
    });
    expect(contextFor(store, { conversationId: "default", agentId: "agent-a" })).toBeNull();
    // An id-only caller keeps the answer it had, read through the row's owner.
    expect(contextFor(store, { conversationId: "default" })).toMatchObject({ tokens: 90_000 });
  });

  it("keeps a row with no report of its own free of another agent's figure", () => {
    const store = createSessionStore();

    store.ingestAgents([{ id: "agent-a" }, { id: "agent-b" }]);
    store.ingestConversations([row("default", "agent-a")], { hasMore: false });
    store.ingestConversations([row("default", "agent-b")], { hasMore: false });

    store.ingest(
      usageChange({ conversationId: "default", agentId: "agent-a", tokens: 10_000, at: 1 }),
    );

    // A reported, but the row on screen is B's and B reported nothing.
    expect(tokensOn(store.getSnapshot(), "default")).toBeNull();
  });
});

describe("a report that names no agent", () => {
  it("is filed under the owner of the row it was read for", () => {
    const store = createSessionStore();

    store.ingestAgents([{ id: "agent-a" }, { id: "agent-b" }]);
    store.ingestConversations([row("default", "agent-a")], { hasMore: false });

    // The public writing path carries no agent: the row is the only proof of
    // whose conversation this id names, and here that proof is exact.
    store.ingestUsage("default", { contextTokens: 5000 }, null);
    expect(pressureOn(store.getSnapshot(), "default")?.tokens).toBe(5000);

    // Once the row belongs to B, A's legacy reading is not B's. A fresh row with
    // no report of its own draws no figure.
    store.ingestConversations([row("default", "agent-b")], { hasMore: false });
    expect(tokensOn(store.getSnapshot(), "default")).toBeNull();
  });

  it("still answers a row that reported on its own", () => {
    const store = createSessionStore();

    store.ingestAgents([{ id: "agent-a" }]);
    store.ingestConversations([row("c-1", "agent-a")], { hasMore: false });
    store.ingestUsage("c-1", { contextTokens: 5000 }, null);

    expect(pressureOn(store.getSnapshot(), "c-1")).toMatchObject({ tokens: 5000, limit: 100_000 });
    // An id-only caller keeps the answer it had, because one agent names one row.
    expect(
      store.select({
        instanceId: "context-identity",
        selector: "view.context",
        params: { conversationId: "c-1" },
      }).value,
    ).toMatchObject({ tokens: 5000 });
  });
});
