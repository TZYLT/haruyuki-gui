/**
 * The store's production writing path for a denominator.
 *
 * The three-layer fallback in `./context.ts` and the wire readers in
 * `./context-window.ts` are both testable on their own, and both can be correct
 * while a page still shows no ratio: nothing would ever write the ceiling into
 * the store. These cases pin the writing path itself - a conversation page
 * states a window, the store files it, and the derived view gains a denominator.
 *
 * Each case is chosen so that removing the call from `ingestConversations` turns
 * it red. Nothing here calls `setContextLimit` to set up a window it then asserts
 * on, except where the case is specifically about one layer being overruled by
 * another.
 */

import { describe, expect, it } from "vitest";

import { createSessionStore, type SessionStoreDeps } from "./store.js";

/** A store holding one agent and one conversation that states no window. */
function seeded(deps: SessionStoreDeps = {}) {
  const store = createSessionStore(deps);

  store.ingestAgents([{ id: "agent-a", name: "Agent A" }]);
  store.ingestConversations(
    [{ id: "c-1", agent_id: "agent-a", last_message_at: "2026-11-19T00:00:00.000Z" }],
    { hasMore: false },
  );

  return store;
}

describe("a page of conversations feeds the denominator", () => {
  it("takes the override from the row that states it", () => {
    const store = seeded();

    store.ingestUsage("c-1", { contextTokens: 1000 }, null);

    // The seeded page carried no window: the engine omits the field for a
    // conversation created without one, so the absence is silence rather than a
    // zero ceiling.
    expect(store.getSnapshot().conversations.get("c-1")?.context).toMatchObject({
      limit: null,
      source: "none",
      percentage: null,
    });

    // The recorded override arrives with a later page. Nothing in this case calls
    // `setContextLimit`: the page is the production caller of it.
    store.ingestConversations([{ id: "c-1", agent_id: "agent-a", context_window_limit: 4000 }], {
      hasMore: false,
    });

    expect(store.getSnapshot().conversations.get("c-1")?.context).toMatchObject({
      limit: 4000,
      source: "conversation-override",
      percentage: 25,
    });
  });

  it("publishes the ceiling before the first usage report", () => {
    const store = seeded();

    store.ingestConversations([{ id: "c-1", agent_id: "agent-a", context_window_limit: 4000 }], {
      hasMore: false,
    });

    // A ceiling is a fact about the conversation, not about a report: the ratio
    // waits for a numerator, the ceiling does not.
    expect(store.getSnapshot().conversations.get("c-1")?.context).toMatchObject({
      tokens: null,
      limit: 4000,
      source: "conversation-override",
      percentage: null,
    });
  });

  it("keeps a stated override when a later page does not repeat it", () => {
    const store = seeded();

    store.ingestConversations([{ id: "c-1", agent_id: "agent-a", context_window_limit: 4000 }], {
      hasMore: false,
    });
    store.ingestConversations([{ id: "c-1", agent_id: "agent-a" }], { hasMore: false });
    store.ingestUsage("c-1", { contextTokens: 1000 }, null);

    // An absent key in a later page is not a retraction.
    expect(store.getSnapshot().conversations.get("c-1")?.context).toMatchObject({
      limit: 4000,
      source: "conversation-override",
      percentage: 25,
    });
  });

  it("files nothing from a row that states no window", () => {
    const store = seeded();

    store.ingestConversations([{ id: "c-1", agent_id: "agent-a" }], { hasMore: false });

    // No report and no stated ceiling: the row carries no view at all rather than
    // a view of zeroes.
    expect(store.getSnapshot().conversations.get("c-1")?.context).toBeNull();
  });
});

describe("the clamp literal is read by provenance, not by value", () => {
  it("keeps an explicit conversation window that happens to be the clamp", () => {
    const store = seeded();

    // A conversation created with an explicit 128000 window states a decision,
    // so the literal is its real ceiling rather than the server's default.
    store.ingestConversations([{ id: "c-1", agent_id: "agent-a", context_window_limit: 128_000 }], {
      hasMore: false,
    });
    store.ingestUsage("c-1", { contextTokens: 64_000 }, null);

    expect(store.getSnapshot().conversations.get("c-1")?.context).toMatchObject({
      limit: 128_000,
      source: "conversation-override",
      percentage: 50,
    });
  });

  it("skips the same number from the agent layer", () => {
    const store = seeded();

    store.ingestUsage("c-1", { contextTokens: 64_000 }, null);
    store.setContextLimit("c-1", 128_000, "agent-config");

    // This is the value the server substitutes when a model-bearing update
    // omitted the window: a clamp, not a ceiling, and no ratio may be built on it.
    expect(store.getSnapshot().conversations.get("c-1")?.context).toMatchObject({
      limit: null,
      source: "none",
      percentage: null,
    });
  });

  it("does not carry the conversation's trust into a lower layer", () => {
    const store = seeded();

    store.ingestConversations([{ id: "c-1", agent_id: "agent-a", context_window_limit: 128_000 }], {
      hasMore: false,
    });
    store.ingestUsage("c-1", { contextTokens: 64_000 }, null);

    // Clearing the conversation's own value leaves the agent layer alone with the
    // literal, and there it is the clamp again - the trust belongs to the layer
    // that stated it.
    store.setContextLimit("c-1", null, "conversation-override");
    store.setContextLimit("c-1", 128_000, "agent-config");

    expect(store.getSnapshot().conversations.get("c-1")?.context).toMatchObject({
      limit: null,
      source: "none",
      percentage: null,
    });
  });
});
