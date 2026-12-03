/**
 * Whose ceiling a conversation row is divided by.
 *
 * The three-layer fallback in `./context.ts` and the wire readers in
 * `./context-window.ts` are each correct on their own, and the conversation map
 * is keyed by id alone. Every agent calls its primary conversation `default`, so a
 * denominator filed by id alone is one key for two conversations: one agent's
 * ceiling overwrites the other's, and the page prints the wrong number beside the
 * share. These cases pin the writing side of the fix - an attributed write is read
 * only for its own pair, and an id-only write answers only for an id that names a
 * single agent.
 */

import { describe, expect, it } from "vitest";

import { createSessionStore } from "./store.js";

/** The store shape this file drives, named without importing the core contract. */
type Store = ReturnType<typeof createSessionStore>;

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

/** One conversation row, with a stated override when the case needs one. */
function row(conversationId: string, agentId: string, window?: number): Record<string, unknown> {
  return window === undefined
    ? { id: conversationId, agent_id: agentId }
    : { id: conversationId, agent_id: agentId, context_window_limit: window };
}

/** The selector answer the context page draws, for one pair. */
function contextFor(
  store: Store,
  conversationId: string,
  agentId: string,
): Record<string, unknown> | null {
  const value = store.select({
    instanceId: "context-limit-owner",
    selector: "view.context",
    params: { conversationId, agentId },
  }).value;

  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
}

/** A store holding both agents, with `agent-a` owning the published `default`. */
function twoAgents(): Store {
  const store = createSessionStore();

  store.ingestAgents([{ id: "agent-a" }, { id: "agent-b" }]);
  store.ingestConversations([row("default", "agent-a")], { hasMore: false });
  store.ingestUsage("default", { contextTokens: 10_000 }, null);

  return store;
}

describe("two agents' shared default", () => {
  it("never divides one agent's share by the other agent's ceiling", () => {
    const store = twoAgents();

    // Agent B's start answer states a ceiling. The published row is Agent A's,
    // so that number must not become A's denominator.
    store.setContextLimit("default", 200_000, "agent-config", "agent-b");

    expect(contextFor(store, "default", "agent-a")).toMatchObject({
      tokens: 10_000,
      limit: null,
      source: "none",
      percentage: null,
    });

    // A's own answer is the one its row divides by, even though B's write came
    // first and both name the same conversation id.
    store.setContextLimit("default", 100_000, "agent-config", "agent-a");

    expect(contextFor(store, "default", "agent-a")).toMatchObject({
      limit: 100_000,
      source: "agent-config",
      percentage: 10,
    });

    // B's row arrives and B reports its own occupancy: the other pair keeps its
    // own ceiling and its own figure, and the two never merge.
    store.ingestConversations([row("default", "agent-b")], { hasMore: false });
    store.ingest(
      usageChange({ conversationId: "default", agentId: "agent-b", tokens: 50_000, at: 2 }),
    );

    expect(contextFor(store, "default", "agent-b")).toMatchObject({
      tokens: 50_000,
      limit: 200_000,
      source: "agent-config",
      percentage: 25,
    });
  });

  it("keeps a nullable reset from clearing the other agent's ceiling", () => {
    const store = twoAgents();

    store.setContextLimit("default", 100_000, "agent-config", "agent-a");
    store.setContextLimit("default", 200_000, "agent-config", "agent-b");

    // Clearing A's layer is A's answer alone: B's layer is untouched, and A's
    // view no longer divides by the number it just cleared.
    store.setContextLimit("default", null, "agent-config", "agent-a");

    expect(contextFor(store, "default", "agent-a")).toMatchObject({
      limit: null,
      source: "none",
      percentage: null,
    });

    store.ingestConversations([row("default", "agent-b")], { hasMore: false });

    expect(contextFor(store, "default", "agent-b")).toMatchObject({
      limit: 200_000,
      source: "agent-config",
    });
  });

  it("keeps the model-catalogue fallback on the pair that stated it", () => {
    const store = twoAgents();

    store.setContextLimit("default", 200_000, "model-catalog", "agent-b");

    // The lowest layer is still a pair's answer: B's catalogue entry does not
    // become A's denominator.
    expect(contextFor(store, "default", "agent-a")).toMatchObject({
      limit: null,
      source: "none",
    });

    store.setContextLimit("default", 400_000, "model-catalog", "agent-a");

    expect(contextFor(store, "default", "agent-a")).toMatchObject({
      limit: 400_000,
      source: "model-catalog",
      percentage: 2.5,
    });
  });

  it("keeps a conversation override with the row that stated it", () => {
    const store = createSessionStore();

    store.ingestAgents([{ id: "agent-a" }, { id: "agent-b" }]);
    store.ingestConversations([row("default", "agent-a", 4_000)], { hasMore: false });
    store.ingestUsage("default", { contextTokens: 1000 }, null);

    expect(contextFor(store, "default", "agent-a")).toMatchObject({
      limit: 4_000,
      source: "conversation-override",
      percentage: 25,
    });

    // Agent B's row states a different override for the same shared id.
    store.ingestConversations([row("default", "agent-b", 8_000)], { hasMore: false });

    // The row the map now holds is B's; A's ceiling is still the one A's row
    // stated, not the number B's row brought with it.
    store.ingestConversations([row("default", "agent-a")], { hasMore: false });

    expect(contextFor(store, "default", "agent-a")).toMatchObject({
      limit: 4_000,
      source: "conversation-override",
      percentage: 25,
    });
  });
});

describe("an id-only write", () => {
  it("still answers the unique conversation it was written for", () => {
    const store = createSessionStore();

    store.ingestAgents([{ id: "agent-a" }]);
    store.ingestConversations([row("c-1", "agent-a")], { hasMore: false });
    store.ingestUsage("c-1", { contextTokens: 50_000 }, null);

    // The old three-argument call keeps working where the id names one agent:
    // this is the compatibility the change must not take away.
    store.setContextLimit("c-1", 200_000, "agent-config");

    expect(contextFor(store, "c-1", "agent-a")).toMatchObject({
      limit: 200_000,
      source: "agent-config",
      percentage: 25,
    });
  });

  it("is not answered as either agent's ceiling once the id is shared", () => {
    const store = createSessionStore();

    store.ingestAgents([{ id: "agent-a" }, { id: "agent-b" }]);
    // Two pages naming the same id with two agents prove the id is shared.
    store.ingestConversations([row("default", "agent-a")], { hasMore: false });
    store.ingestConversations([row("default", "agent-b")], { hasMore: false });
    store.ingestUsage("default", { contextTokens: 10_000 }, null);

    // A caller that named no owner cannot say whose ceiling this is.
    store.setContextLimit("default", 500_000, "agent-config");

    // The published row is B's. Unattributed, the number is nobody's: the view
    // reports no ceiling rather than borrowing one for B (or for A).
    expect(contextFor(store, "default", "agent-b")).toMatchObject({
      tokens: 10_000,
      limit: null,
      source: "none",
      percentage: null,
    });
    expect(contextFor(store, "default", "agent-a")).toBeNull();
  });
});
