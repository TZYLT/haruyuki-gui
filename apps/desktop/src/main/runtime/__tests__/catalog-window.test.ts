/**
 * The catalogue layer reaches the store from the settings action.
 *
 * The shared reader for a catalogue's window and the store's writing path are
 * each tested on their own; neither can prove that a real shell asks the
 * question. These cases start at the catalogue a settings page reads and end at
 * the conversation's denominator, so removing the filing call leaves them red.
 *
 * The failure cases assert that no denominator was written at all, not merely
 * that the view stayed unknown: the store coerces an unusable number to `null`,
 * so a written zero would look the same through the view.
 */

import { describe, expect, it } from "vitest";

import { createSessionStore, type CommandCall, type CommandReply } from "@haruyuki/core";
import type { ContextView, SessionStore } from "@haruyuki/protocol";

import { installConversationListStore } from "../page-channels.js";
import { actionsFor, answered } from "./settings-actions-fixtures.js";

/** The window the catalogue states for the model under test. */
const WINDOW = 200_000;

/** The token count filed before the catalogue is read, a quarter of {@link WINDOW}. */
const TOKENS = 50_000;

/** One `setContextLimit` call the action made. */
type LimitWrite = {
  readonly conversationId: string;
  readonly limit: number | null;
  readonly source: ContextView["source"];
};

/**
 * A store holding the agent the page shows and one listed conversation of it.
 *
 * The conversation is joined to the agent by the listing, which is how the
 * production store learns which conversations belong to which agent.
 *
 * @returns the seeded store
 */
function seeded(): SessionStore {
  const store = createSessionStore();

  store.ingestAgents([{ id: "agent-1", name: "Agent" }]);
  store.ingestConversations([{ id: "default", agent_id: "agent-1" }], { hasMore: false });
  store.ingestUsage("default", { contextTokens: TOKENS }, null);

  return store;
}

/**
 * The same store, with every denominator write recorded.
 *
 * @param store the seeded store
 * @param writes where the calls are collected
 * @returns the store the action is given
 */
function recording(store: SessionStore, writes: LimitWrite[]): SessionStore {
  return {
    ...store,
    setContextLimit(conversationId, limit, source) {
      writes.push({ conversationId, limit, source });

      store.setContextLimit(conversationId, limit, source);
    },
  };
}

/** A catalogue reply carrying the one entry under test. */
function catalogue(entries: readonly unknown[]): CommandReply {
  return answered({ entries });
}

/** An agent listing naming the model the agent was created with. */
function agentList(model: string | null): CommandReply {
  return answered({ agents: [{ id: "agent-1", name: "Agent", model }] });
}

/** The entry shape the engine sends: the window sits in the model's update args. */
const CATALOGUED = {
  handle: "m-1",
  id: "m-1",
  label: "Catalogued",
  updateArgs: { context_window: WINDOW },
};

describe("a catalogue read files the window it states", () => {
  it("moves the agent's conversation from unknown to the catalogue's window", async () => {
    const writes: LimitWrite[] = [];
    const store = seeded();

    installConversationListStore(recording(store, writes));

    // The conversation starts unknown: no user limit and no agent window.
    expect(store.getSnapshot().conversations.get("default")?.context).toMatchObject({
      limit: null,
      source: "none",
    });

    const { actions } = actionsFor((call: CommandCall) =>
      call.capability === "model.list" ? catalogue([CATALOGUED]) : agentList("m-1"),
    );

    const result = await actions.readModels();

    expect(result.ok).toBe(true);
    expect(writes).toEqual([{ conversationId: "default", limit: WINDOW, source: "model-catalog" }]);
    expect(store.getSnapshot().conversations.get("default")?.context).toMatchObject({
      limit: WINDOW,
      source: "model-catalog",
      percentage: 25,
    });
  });

  it("files nothing when the catalogue read fails", async () => {
    const writes: LimitWrite[] = [];
    const store = seeded();

    installConversationListStore(recording(store, writes));

    const { actions } = actionsFor((call: CommandCall) =>
      call.capability === "model.list"
        ? { ok: false, code: "NOT_CONNECTED", detail: "the engine is not connected" }
        : agentList("m-1"),
    );

    expect((await actions.readModels()).ok).toBe(false);
    expect(writes).toEqual([]);
    expect(store.getSnapshot().conversations.get("default")?.context).toMatchObject({
      limit: null,
      source: "none",
    });
  });

  it("files nothing when the agent listing fails", async () => {
    const writes: LimitWrite[] = [];
    const store = seeded();

    installConversationListStore(recording(store, writes));

    const { actions } = actionsFor((call: CommandCall) =>
      call.capability === "model.list"
        ? catalogue([CATALOGUED])
        : { ok: false, code: "REJECTED", detail: "the agent listing was refused" },
    );

    expect((await actions.readModels()).ok).toBe(true);
    expect(writes).toEqual([]);
  });

  it("files nothing when the agent names no model", async () => {
    const writes: LimitWrite[] = [];
    const store = seeded();

    installConversationListStore(recording(store, writes));

    const { actions } = actionsFor((call: CommandCall) =>
      call.capability === "model.list" ? catalogue([CATALOGUED]) : agentList(null),
    );

    expect((await actions.readModels()).ok).toBe(true);
    expect(writes).toEqual([]);
  });

  it("files nothing when the catalogue does not list the agent's model", async () => {
    const writes: LimitWrite[] = [];
    const store = seeded();

    installConversationListStore(recording(store, writes));

    const { actions } = actionsFor((call: CommandCall) =>
      call.capability === "model.list"
        ? catalogue([{ ...CATALOGUED, handle: "other", id: "other" }])
        : agentList("m-1"),
    );

    expect((await actions.readModels()).ok).toBe(true);
    expect(writes).toEqual([]);
  });
});
