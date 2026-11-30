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

import { describe, expect, it } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";
import { createSessionStore } from "@haruyuki/core";

import { readContextLimitRequest, writeContextWindow } from "../context-limit-action.js";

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

const BASE = { agentId: "agent-a", tokens: 200_000, reset: false, override: false } as const;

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

  it("is refused when a flag is missing rather than assumed", () => {
    // A dropped `override` would otherwise read as "the reader did not lift the
    // floor", which is the opposite of what they asked for.
    expect(readContextLimitRequest({ ...valid, override: undefined })).toBeNull();
    expect(readContextLimitRequest({ ...valid, reset: undefined })).toBeNull();
  });
});
