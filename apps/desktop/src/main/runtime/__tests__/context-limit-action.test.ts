/**
 * The one route that writes a context window.
 *
 * The page's policy decides which window a reader asked for. This is the half that
 * has to make it true: the engine call, the entity that owns the window, and the
 * store the context page divides by. Each case is chosen so that removing the store
 * write turns it red -- a route that told the engine and left the store with the old
 * figure would leave the page printing a ceiling the conversation no longer has,
 * which is the one inconsistency a reader notices because the number sits next to
 * the share of it.
 */

import { describe, expect, it, vi } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";
import { createSessionStore } from "@haruyuki/core";
import type { IpcMain } from "electron";

import { BRIDGE_CHANNEL_NAMES } from "../../../shared/bridge.js";
import type { PaneBinding, PaneBindingRegistry } from "../conversation.js";
import {
  readContextLimitRequest,
  registerContextLimitIpc,
  writeContextWindow,
} from "../context-limit-action.js";

/** A store holding one agent and one conversation with a report already filed. */
function seeded() {
  const store = createSessionStore({});

  store.ingestAgents([{ id: "agent-a", name: "Agent A" }]);
  store.ingestConversations([{ id: "c-1", agent_id: "agent-a" }], { hasMore: false });
  store.ingestUsage("c-1", { contextTokens: 1000 }, null);

  return store;
}

/**
 * The denominator the context page would draw for one conversation.
 *
 * The page asks for `view.context`; this asks the same selector, so a case that
 * passes here is a case the page would draw. A conversation with no answer at all
 * reads as an empty record rather than a failure, so a case can assert the absence
 * of a limit as well as its value.
 */
function limitOf(
  store: ReturnType<typeof seeded>,
  conversationId: string,
): { readonly limit?: unknown; readonly source?: unknown } {
  const value = store.select({
    instanceId: "context-limit-probe",
    selector: "view.context",
    params: { conversationId },
  }).value;

  return typeof value === "object" && value !== null
    ? (value as { readonly limit?: unknown; readonly source?: unknown })
    : {};
}

/**
 * The denominator the context page would draw for one pair.
 *
 * The page asks for `view.context` with the agent and conversation it is showing;
 * this asks the same question, so a case that passes here is a case the page
 * would draw for that pair.
 */
function limitOfPair(
  store: ReturnType<typeof createSessionStore>,
  conversationId: string,
  agentId: string,
): { readonly limit?: unknown; readonly source?: unknown } {
  const value = store.select({
    instanceId: "context-limit-probe",
    selector: "view.context",
    params: { conversationId, agentId },
  }).value;

  return typeof value === "object" && value !== null
    ? (value as { readonly limit?: unknown; readonly source?: unknown })
    : {};
}

/** A dispatcher that answers yes and records exactly what it was asked. */
function accepting() {
  const calls: CommandCall[] = [];

  return {
    calls,
    invoke: async (call: CommandCall): Promise<CommandReply> => {
      calls.push(call);

      return { ok: true, completion: "answered", data: {} };
    },
  };
}

const BASE = {
  agentId: "agent-a",
  token: "claim-token-1",
  tokens: 200_000,
  reset: false,
  override: false,
} as const;

describe("a window written at the engine", () => {
  it("goes to the agent when the conversation is the agent's own", async () => {
    const store = seeded();
    const { calls, invoke } = accepting();

    const reply = await writeContextWindow(
      { invoke, store },
      { ...BASE, conversationId: "default" },
    );

    expect(reply).toEqual({ ok: true, tokens: 200_000 });
    expect(calls.map((call) => call.capability)).toEqual(["agent.update"]);
    // The agent's window is patched through the update body, not a top-level field:
    // the wire takes one agent id and a patch, and a flat body would patch nothing.
    expect(calls[0]?.body).toEqual({
      agent_id: "agent-a",
      body: { context_window_limit: 200_000 },
    });
  });

  it("goes to the conversation when the conversation is a listed one", async () => {
    const store = seeded();
    const { calls, invoke } = accepting();

    const reply = await writeContextWindow({ invoke, store }, { ...BASE, conversationId: "c-1" });

    expect(reply).toEqual({ ok: true, tokens: 200_000 });
    expect(calls.map((call) => call.capability)).toEqual(["conversation.update"]);
    expect(calls[0]?.body).toEqual({
      conversation_id: "c-1",
      body: { context_window_limit: 200_000 },
    });
  });

  it("is filed in the store, which is what the context page divides by", async () => {
    const store = seeded();
    const { invoke } = accepting();

    // Before the write the conversation's report has no denominator at all.
    expect(limitOf(store, "c-1")).toMatchObject({ limit: null, source: "none" });

    await writeContextWindow(
      { invoke, store },
      { ...BASE, conversationId: "c-1", tokens: 128_000 },
    );

    // The same selector the page asks, answering the number that was just written.
    // Removing the store write from the route turns this red.
    expect(limitOf(store, "c-1")).toMatchObject({
      limit: 128_000,
      source: "conversation-override",
    });
  });

  it("is filed for the agent's own conversation too", async () => {
    const store = seeded();
    const { invoke } = accepting();

    await writeContextWindow(
      { invoke, store },
      { ...BASE, conversationId: "default", tokens: 64_000 },
    );

    // The default conversation is never listed, so nothing else would ever give it
    // a denominator: only this write can make the page print one.
    expect(limitOf(store, "default")).toMatchObject({
      limit: 64_000,
      source: "conversation-override",
    });
  });

  it("keeps a write for one agent's default off the other agent's row", async () => {
    const store = createSessionStore();

    store.ingestAgents([{ id: "agent-a" }, { id: "agent-b" }]);
    store.ingestConversations([{ id: "default", agent_id: "agent-a" }], { hasMore: false });
    store.ingestUsage("default", { contextTokens: 10_000 }, null);

    const { invoke } = accepting();

    // Agent B writes its own default. The published row is Agent A's, and A has
    // stated no ceiling, so the page showing A must not divide by B's number.
    await writeContextWindow(
      { invoke, store },
      { ...BASE, agentId: "agent-b", conversationId: "default", tokens: 200_000 },
    );

    expect(limitOfPair(store, "default", "agent-a")).toMatchObject({
      limit: null,
      source: "none",
    });

    // Agent A's own write is the ceiling its row divides by.
    await writeContextWindow(
      { invoke, store },
      { ...BASE, agentId: "agent-a", conversationId: "default", tokens: 64_000 },
    );

    expect(limitOfPair(store, "default", "agent-a")).toMatchObject({
      limit: 64_000,
      source: "conversation-override",
    });
  });
});

describe("a window the engine refuses", () => {
  it("is not filed and answers in the engine's own words", async () => {
    const store = seeded();
    const invoke = async (): Promise<CommandReply> => ({
      ok: false,
      code: "COMMAND_CAPABILITY_UNAVAILABLE",
      engineText: "context_window_limit must be a positive integer",
    });

    const reply = await writeContextWindow({ invoke, store }, { ...BASE, conversationId: "c-1" });

    expect(reply).toEqual({
      ok: false,
      reason: "context_window_limit must be a positive integer",
    });
    // Nothing moved: a page that showed a new ceiling here would be showing one the
    // engine never accepted.
    expect(limitOf(store, "c-1")).toMatchObject({ limit: null });
  });

  it("answers a thrown dispatch rather than rejecting the channel", async () => {
    const store = seeded();
    const invoke = async (): Promise<CommandReply> => {
      throw new Error("the engine is not connected");
    };

    const reply = await writeContextWindow({ invoke, store }, { ...BASE, conversationId: "c-1" });

    expect(reply).toEqual({ ok: false, reason: "the engine is not connected" });
    expect(limitOf(store, "c-1")).toMatchObject({ limit: null });
  });
});

describe("the request the renderer may send", () => {
  const valid = {
    conversationId: "c-1",
    agentId: "agent-a",
    token: "claim-token-1",
    tokens: 200_000,
    reset: false,
    override: false,
  };

  it("is read when every field is the right kind", () => {
    expect(readContextLimitRequest(valid)).toEqual(valid);
  });

  it("is refused when it names no conversation, owner or window", () => {
    expect(readContextLimitRequest(null)).toBeNull();
    expect(readContextLimitRequest("c-1")).toBeNull();
    expect(readContextLimitRequest({ ...valid, conversationId: "" })).toBeNull();
    expect(readContextLimitRequest({ ...valid, agentId: "" })).toBeNull();
    expect(readContextLimitRequest({ ...valid, tokens: 0 })).toBeNull();
    expect(readContextLimitRequest({ ...valid, tokens: -1 })).toBeNull();
    expect(readContextLimitRequest({ ...valid, tokens: 1.5 })).toBeNull();
    expect(readContextLimitRequest({ ...valid, tokens: "200000" })).toBeNull();
  });

  it("is refused when it names no pane claim", () => {
    // The pair alone is an assertion: without a claim the route cannot tell this
    // pane from any other tab of the same window, so the request is malformed
    // rather than merely unclaimed.
    expect(readContextLimitRequest({ ...valid, token: undefined })).toBeNull();
    expect(readContextLimitRequest({ ...valid, token: "" })).toBeNull();
    expect(readContextLimitRequest({ ...valid, token: 7 })).toBeNull();
  });

  it("is refused when a flag is missing rather than assumed", () => {
    // A dropped `override` would otherwise read as "the reader did not lift the
    // floor", which is the opposite of what they asked for.
    expect(readContextLimitRequest({ ...valid, override: undefined })).toBeNull();
    expect(readContextLimitRequest({ ...valid, reset: undefined })).toBeNull();
  });
});

describe("the channel that carries one write", () => {
  /** One `ipcMain` handler, as the registrar installs it. */
  type Handler = (event: unknown, ...args: unknown[]) => unknown;

  /** The `handle`/`removeHandler` slice of `ipcMain`, recorded instead of spoken to. */
  class FakeIpc {
    readonly handlers = new Map<string, Handler>();

    handle(channel: string, listener: Handler): void {
      this.handlers.set(channel, listener);
    }

    removeHandler(channel: string): void {
      this.handlers.delete(channel);
    }

    /** Invoke the write handler the way `ipcRenderer.invoke` would. */
    invoke(payload?: unknown): Promise<unknown> {
      const handler = this.handlers.get(BRIDGE_CHANNEL_NAMES.contextLimit);

      if (handler === undefined) throw new Error("no context-limit handler");

      return Promise.resolve(handler({ sender: { id: 7 } }, payload));
    }
  }

  /** The sender the fake ledger tracks. */
  const TRACKED = 7;

  /** A ledger that tracks one sender id and one generation. */
  function ledgerOf(): {
    readonly keyOf: (sender: unknown) => string | null;
    readonly generationOf: (sender: unknown) => number;
  } {
    return {
      keyOf: (sender) =>
        typeof sender === "object" &&
        sender !== null &&
        (sender as { readonly id?: unknown }).id === TRACKED
          ? String(TRACKED)
          : null,
      generationOf: () => 3,
    };
  }

  /** A registry whose one claim is the given binding, and which records resolution. */
  function bindingsOf(binding: PaneBinding | null): PaneBindingRegistry & {
    readonly resolve: ReturnType<typeof vi.fn>;
  } {
    return {
      resolve: vi.fn(() => binding),
      claim: async () => ({ ok: false, reason: "unverified-target" }),
      release: () => undefined,
      releaseSender: () => undefined,
      revokeAll: () => undefined,
      pairs: () => [],
    };
  }

  /** The claim this pane holds over the conversation the request names. */
  const HELD: PaneBinding = {
    token: "claim-token-1",
    agentId: "agent-a",
    conversationId: "c-1",
    generation: 3,
    tabId: "pane-1",
  };

  /**
   * Register the channel over a store, a dispatcher and one claim.
   *
   * @param binding the claim a token resolves to, or `null`
   * @returns the fake IPC, the dispatcher's calls and the registrar's teardown
   */
  function setup(binding: PaneBinding | null = HELD): {
    readonly ipc: FakeIpc;
    readonly calls: CommandCall[];
    readonly bindings: ReturnType<typeof bindingsOf>;
    readonly dispose: () => void;
  } {
    const ipc = new FakeIpc();
    const calls: CommandCall[] = [];
    const bindings = bindingsOf(binding);

    const dispose = registerContextLimitIpc({
      ipc: ipc as unknown as IpcMain,
      bindings,
      ledger: ledgerOf(),
      invoke: async (call: CommandCall): Promise<CommandReply> => {
        calls.push(call);

        return { ok: true, completion: "answered", data: {} };
      },
      store: seeded(),
    });

    return { ipc, calls, bindings, dispose };
  }

  const REQUEST = {
    conversationId: "c-1",
    agentId: "agent-a",
    token: "claim-token-1",
    tokens: 200_000,
    reset: false,
    override: false,
  };

  it("writes a conversation the pane's claim names", async () => {
    const { ipc, calls, bindings, dispose } = setup();

    const reply = await ipc.invoke(REQUEST);

    expect(reply).toEqual({ ok: true, tokens: 200_000 });
    // The token is resolved against the sender this window is filed under and the
    // generation it is currently in: a claim from another generation is not this
    // document's claim.
    expect(bindings.resolve).toHaveBeenCalledWith("7", 3, "claim-token-1");
    expect(calls.map((call) => call.capability)).toEqual(["conversation.update"]);

    dispose();
  });

  it("refuses a request that carries no claim, before any capability is named", async () => {
    const { ipc, calls, dispose } = setup();

    const reply = await ipc.invoke({ ...REQUEST, token: undefined });

    expect(reply).toMatchObject({ ok: false });
    expect(calls).toEqual([]);

    dispose();
  });

  it("refuses a token that names no current claim", async () => {
    const { ipc, calls, dispose } = setup(null);

    const reply = await ipc.invoke(REQUEST);

    expect(reply).toEqual({
      ok: false,
      reason: "the pane's claim is no longer current, so there is no conversation to write",
    });
    expect(calls).toEqual([]);

    dispose();
  });

  it("refuses a claim that names another conversation", async () => {
    const { ipc, calls, dispose } = setup({ ...HELD, conversationId: "c-2" });

    const reply = await ipc.invoke(REQUEST);

    // Not retargeted to the claim: a write the reader aimed at one conversation
    // must not land on another just because both were once on screen.
    expect(reply).toEqual({
      ok: false,
      reason: "the request names a conversation this pane has not claimed",
    });
    expect(calls).toEqual([]);

    dispose();
  });

  it("refuses a sender this process does not track", async () => {
    const ipc = new FakeIpc();
    const calls: CommandCall[] = [];

    const dispose = registerContextLimitIpc({
      ipc: ipc as unknown as IpcMain,
      bindings: bindingsOf(HELD),
      // A window this process has never seen: its key is `null`, and a claim
      // could not have been issued to it.
      ledger: { keyOf: () => null, generationOf: () => 0 },
      invoke: async (call: CommandCall): Promise<CommandReply> => {
        calls.push(call);

        return { ok: true, completion: "answered", data: {} };
      },
      store: seeded(),
    });

    const reply = await ipc.invoke(REQUEST);

    expect(reply).toEqual({
      ok: false,
      reason: "the request did not come from a window this process tracks",
    });
    expect(calls).toEqual([]);

    dispose();
  });

  it("removes its handler when disposed, and a second call removes nothing", async () => {
    const { ipc, dispose } = setup();

    dispose();

    expect(ipc.handlers.has(BRIDGE_CHANNEL_NAMES.contextLimit)).toBe(false);
    expect(() => dispose()).not.toThrow();
  });
});
