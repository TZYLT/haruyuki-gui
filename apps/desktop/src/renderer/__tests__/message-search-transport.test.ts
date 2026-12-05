/**
 * The renderer's message-search transport.
 *
 * Three facts are pinned at the one call the page makes: the channel it invokes
 * and the payload it hands over (the caller's request untouched, claim included,
 * no widening invented); the route's classified answer passed back unchanged,
 * engine sentence included; and the two failures that only exist on this side of
 * the bridge -- a bridge that cannot carry the call and an answer that cannot be
 * read -- resolved as values rather than exceptions. The bridge is a fake, so no
 * Electron and no preload are involved.
 */

import { describe, expect, it, vi } from "vitest";

import {
  MESSAGE_SEARCH_CHANNEL,
  type MessageSearchRequest,
} from "../../shared/channels/message-search.js";
import { createMessageSearchTransport } from "../message-search-transport.js";

/** What the fake bridge resolves; the transport validates it like any answer. */
type ReplyFixture = unknown;

/** The pane claim the page presents. */
const CLAIM = {
  token: "claim-1",
  agentId: "agent-a",
  conversationId: "conv-1",
} as const;

/** One whole-message hit, as the main process forwards it. */
const HIT = {
  triple: { agentId: "agent-a", conversationId: "conv-1", messageId: "message-1" },
  createdAt: "2026-12-01T10:00:00.000Z",
  messageType: "user_message",
  raw: { message_id: "message-1" },
} as const;

/** @param reply the answer the fake bridge resolves @returns the fake + the transport */
function harnessOf(
  reply: ReplyFixture | Error = {
    ok: true,
    reading: { hits: [HIT], empty: false, hidden: 0, unattributed: 0 },
  },
) {
  const invoke = vi.fn(async (_channel: string, _payload?: unknown) => {
    if (reply instanceof Error) throw reply;

    return reply;
  });

  const search = createMessageSearchTransport({ bridge: { invoke } });

  return { invoke, search };
}

describe("createMessageSearchTransport", () => {
  it("invokes the one channel with the caller's payload and its pane claim", async () => {
    const { invoke, search } = harnessOf();
    const request: MessageSearchRequest = {
      query: "needle",
      search_mode: "fts",
      claim: { ...CLAIM },
    };

    await search.search(request);

    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith(MESSAGE_SEARCH_CHANNEL, request);
  });

  it("does not invent the widening for a request that did not ask", async () => {
    const { invoke, search } = harnessOf();
    const request: MessageSearchRequest = { query: "needle", claim: { ...CLAIM } };

    await search.search(request);

    expect(invoke.mock.calls[0]?.[1]).not.toHaveProperty("all_agents");
  });

  it("hands a stated widening through untouched", async () => {
    const { invoke, search } = harnessOf();
    const request: MessageSearchRequest = {
      query: "needle",
      all_agents: true,
      claim: { ...CLAIM },
    };

    await search.search(request);

    expect(invoke.mock.calls[0]?.[1]).toMatchObject({ all_agents: true });
  });

  it("passes a reading back unchanged", async () => {
    const { search } = harnessOf();

    const reply = await search.search({ query: "needle", claim: { ...CLAIM } });

    expect(reply).toEqual({
      ok: true,
      reading: { hits: [HIT], empty: false, hidden: 0, unattributed: 0 },
    });
  });

  it("passes a classified failure and the engine's sentence through unchanged", async () => {
    const { search } = harnessOf({
      ok: false,
      code: "refused",
      detail: "the engine refused the search",
      engineText: "no such conversation",
    });

    const reply = await search.search({ query: "needle", claim: { ...CLAIM } });

    expect(reply).toEqual({
      ok: false,
      code: "refused",
      detail: "the engine refused the search",
      engineText: "no such conversation",
    });
  });

  it("classifies a rejected bridge call as transport-failed", async () => {
    const { search } = harnessOf(new Error("BRIDGE_CHANNEL_DENIED"));

    const reply = await search.search({ query: "needle", claim: { ...CLAIM } });

    expect(reply.ok).toBe(false);
    expect(reply.ok ? null : reply.code).toBe("transport-failed");
    expect(reply.ok ? null : reply.engineText).toBeNull();
  });

  it("classifies a missing preload bridge as transport-failed", async () => {
    const search = createMessageSearchTransport({ bridge: null });

    const reply = await search.search({ query: "needle", claim: { ...CLAIM } });

    expect(reply.ok ? null : reply.code).toBe("transport-failed");
  });

  it("classifies an unreadable answer as unreadable-answer", async () => {
    const { search } = harnessOf({ ok: true, reading: { hits: "not-a-list" } });

    const reply = await search.search({ query: "needle", claim: { ...CLAIM } });

    expect(reply.ok ? null : reply.code).toBe("unreadable-answer");
  });

  it("classifies a failure code the route never answers as unreadable", async () => {
    const { search } = harnessOf({
      ok: false,
      code: "SOMETHING_ELSE",
      detail: "x",
      engineText: null,
    });

    const reply = await search.search({ query: "needle", claim: { ...CLAIM } });

    expect(reply.ok ? null : reply.code).toBe("unreadable-answer");
  });
});
