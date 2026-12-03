/**
 * The catalogue layer reaches the store from the core child's settings host.
 *
 * The shared reader for a catalogue's window and the store's writing path are
 * each tested on their own; neither can prove that the shipped child asks the
 * question. These cases start at the catalogue the panel reads and end at the
 * conversation's denominator, so removing the filing call leaves them red.
 *
 * The failure cases assert that no denominator was written at all, not merely
 * that the view stayed unknown: the store coerces an unusable number to `null`,
 * so a written zero would look the same through the view.
 */

import { describe, expect, it } from "vitest";

import {
  createSessionStore,
  type CommandCall,
  type CommandReply,
  type MergerChange,
} from "@haruyuki/core";
import type { ContextView, SessionStore } from "@haruyuki/protocol";

import { installCatalogWindowStore } from "../catalog-window.js";
import { createCoreSettingsHost, type CoreSettingsReply } from "../settings-actions.js";

/** The pair the panel is drawing. */
const SCOPE = { agentId: "agent-a", conversationId: "conversation-a" } as const;

/** The window the catalogue states for the model under test. */
const WINDOW = 200_000;

/** The token count filed before the catalogue is read, a quarter of {@link WINDOW}. */
const TOKENS = 50_000;

/** One `setContextLimit` call the action made. */
type LimitWrite = {
  readonly conversationId: string;
  readonly limit: number | null;
  readonly source: ContextView["source"];
  readonly agentId: string | undefined;
};

/** One answered command reply. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** A catalogue reply carrying the one entry under test. */
function catalogue(entries: readonly unknown[]): CommandReply {
  return answered({ entries });
}

/** An agent listing naming the model the agent was created with. */
function agentList(model: string | null): CommandReply {
  return answered({ agents: [{ id: SCOPE.agentId, name: "Agent", model }] });
}

/** The entry shape the engine sends: the window sits in the model's update args. */
const CATALOGUED = {
  handle: "m-1",
  id: "m-1",
  label: "Catalogued",
  updateArgs: { context_window: WINDOW },
};

/**
 * A store holding the bound agent and one listed conversation of it.
 *
 * The conversation is joined to the agent by the listing, which is how the
 * production store learns which conversations belong to which agent.
 *
 * @returns the seeded store
 */
function seeded(): SessionStore {
  const store = createSessionStore();

  store.ingestAgents([{ id: SCOPE.agentId, name: "Agent" }]);
  store.ingestConversations([{ id: SCOPE.conversationId, agent_id: SCOPE.agentId }], {
    hasMore: false,
  });
  store.ingestUsage(SCOPE.conversationId, { contextTokens: TOKENS }, null);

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
    setContextLimit(conversationId, limit, source, agentId) {
      writes.push({ conversationId, limit, source, agentId });

      store.setContextLimit(conversationId, limit, source, agentId);
    },
  };
}

/**
 * Build one host whose command port the test decides.
 *
 * @param respond the reply per command
 * @returns the host, the calls it made and the replies it posted
 */
function harness(respond: (call: CommandCall) => CommandReply): {
  readonly host: ReturnType<typeof createCoreSettingsHost>;
  readonly calls: CommandCall[];
  readonly replies: CoreSettingsReply[];
  readonly handle: () => void;
} {
  const calls: CommandCall[] = [];
  const replies: CoreSettingsReply[] = [];

  const host = createCoreSettingsHost({
    invoke: async (call) => {
      calls.push(call);

      return respond(call);
    },
    changes: {
      subscribe: (_listener: (change: MergerChange) => void) => () => undefined,
    },
    generation: () => 1,
    scope: () => SCOPE,
    reply: (message) => replies.push(message),
  });

  return {
    host,
    calls,
    replies,
    handle: () => {
      host.handle(
        JSON.stringify({ kind: "settings.action", requestId: "req-1", action: "readModels" }),
      );
    },
  };
}

/** Wait for the host's promise chain to post one answer. */
async function until(done: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (done()) return;

    await new Promise<void>((resolve) => {
      setTimeout(resolve, 1);
    });
  }
}

describe("a catalogue read files the window it states", () => {
  it("moves the bound agent's conversation from unknown to the catalogue's window", async () => {
    const writes: LimitWrite[] = [];
    const store = seeded();

    installCatalogWindowStore(recording(store, writes));

    // The conversation starts unknown: no user limit and no agent window.
    expect(store.getSnapshot().conversations.get(SCOPE.conversationId)?.context).toMatchObject({
      limit: null,
      source: "none",
    });

    const test = harness((call) =>
      call.capability === "model.list" ? catalogue([CATALOGUED]) : agentList("m-1"),
    );

    test.handle();
    await until(() => test.replies.length === 1);

    expect(test.replies[0]).toMatchObject({
      kind: "settings.action.result",
      value: { ok: true },
    });
    expect(writes).toEqual([
      {
        conversationId: SCOPE.conversationId,
        limit: WINDOW,
        source: "model-catalog",
        agentId: SCOPE.agentId,
      },
    ]);
    expect(store.getSnapshot().conversations.get(SCOPE.conversationId)?.context).toMatchObject({
      limit: WINDOW,
      source: "model-catalog",
      percentage: 25,
    });
  });

  it("files nothing when the catalogue read fails", async () => {
    const writes: LimitWrite[] = [];
    const store = seeded();

    installCatalogWindowStore(recording(store, writes));

    const test = harness((call) =>
      call.capability === "model.list"
        ? { ok: false, code: "NOT_CONNECTED", detail: "the engine is not connected" }
        : agentList("m-1"),
    );

    test.handle();
    await until(() => test.replies.length === 1);

    expect(test.replies[0]).toMatchObject({
      kind: "settings.action.result",
      value: { ok: false },
    });
    expect(writes).toEqual([]);
  });

  it("files nothing when the agent listing fails", async () => {
    const writes: LimitWrite[] = [];
    const store = seeded();

    installCatalogWindowStore(recording(store, writes));

    const test = harness((call) =>
      call.capability === "model.list"
        ? catalogue([CATALOGUED])
        : { ok: false, code: "REJECTED", detail: "the agent listing was refused" },
    );

    test.handle();
    await until(() => test.replies.length === 1);

    expect(writes).toEqual([]);
  });

  it("files nothing when the agent names no model", async () => {
    const writes: LimitWrite[] = [];
    const store = seeded();

    installCatalogWindowStore(recording(store, writes));

    const test = harness((call) =>
      call.capability === "model.list" ? catalogue([CATALOGUED]) : agentList(null),
    );

    test.handle();
    await until(() => test.replies.length === 1);

    expect(writes).toEqual([]);
  });

  it("files nothing when the catalogue does not list the agent's model", async () => {
    const writes: LimitWrite[] = [];
    const store = seeded();

    installCatalogWindowStore(recording(store, writes));

    const test = harness((call) =>
      call.capability === "model.list"
        ? catalogue([{ ...CATALOGUED, handle: "other", id: "other" }])
        : agentList("m-1"),
    );

    test.handle();
    await until(() => test.replies.length === 1);

    expect(writes).toEqual([]);
  });
});
