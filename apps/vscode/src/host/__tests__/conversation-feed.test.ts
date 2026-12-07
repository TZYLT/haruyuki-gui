/**
 * Which conversation the panel shows, and one page of its history.
 *
 * Four claims, each about a step that can be wrong without anything failing:
 *
 * - the pair is the desktop shell's rule: the first agent the engine lists, and
 *   that agent's `default` conversation, with the listing still asked and still
 *   read for whether it answered at all;
 * - "no agent", "no conversation listing" and a thrown call are all values -- the
 *   feed settles with no identity instead of rejecting, and a page is told so;
 * - one page is reversed into reading order and carries `hasMore` and the cursor
 *   the next request needs;
 * - a request made before anything is known is refused without a command.
 *
 * The engine is a fake invoker, because what is under test is how this module
 * reads an answer, not how the answer is produced.
 */

import { describe, expect, it } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import {
  createConversationFeed,
  type ConversationFeed,
  type ConversationHistoryReply,
} from "../conversation-feed.js";

/** A reply that answered with a payload. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** One recorded call. */
type RecordedCall = { readonly capability: string; readonly body: Record<string, unknown> };

/** A feed plus what its invoker saw. */
interface Rig {
  readonly feed: ConversationFeed;
  readonly calls: RecordedCall[];
  /** How many times the feed told its listeners a resolution settled. */
  readonly settlements: () => number;
}

/**
 * Build a feed over a fake engine.
 *
 * @param handlers one answer per capability; a capability with no handler is a
 *   wiring bug in the case, so it throws
 * @returns the feed and the calls it made
 */
function createRig(
  handlers: Record<string, (call: CommandCall) => CommandReply | Promise<never>>,
): Rig {
  const calls: RecordedCall[] = [];
  let settlements = 0;

  const feed = createConversationFeed({
    async invoke(call: CommandCall): Promise<CommandReply> {
      calls.push(call as RecordedCall);

      const handler = handlers[call.capability];

      if (handler === undefined) throw new Error(`unexpected capability ${call.capability}`);

      return handler(call);
    },
  });

  feed.subscribe(() => {
    settlements += 1;
  });

  return {
    feed,
    calls,
    settlements: () => settlements,
  };
}

/**
 * The two answers a resolved engine gives.
 *
 * @param agentId the id the first agent row carries
 * @returns handlers for the two listing questions
 */
function listings(agentId: string): Record<string, () => CommandReply> {
  return {
    "agent.list": () => answered({ agents: [{ id: agentId }, { id: "a-second" }] }),
    "conversation.list": () => answered({ conversations: [] }),
  };
}

/** The page one `message.list` answer carries; newest first, the way the wire pages. */
const PAGE = {
  messages: [
    { id: "m-2", message_type: "assistant_message", content: "the second turn" },
    { id: "m-1", message_type: "user_message", content: "the first turn" },
  ],
  has_more: true,
  next_before: "m-1",
};

describe("the conversation the panel shows", () => {
  it("is the first listed agent's default conversation", async () => {
    const rig = createRig(listings("a-first"));

    await rig.feed.resolve();

    expect(rig.calls).toEqual([
      { capability: "agent.list", body: {} },
      { capability: "conversation.list", body: { query: { agent_id: "a-first" } } },
    ]);
    expect(rig.feed.identity).toEqual({ agentId: "a-first", conversationId: "default" });
    expect(rig.feed.settled).toBe(true);
    expect(rig.settlements()).toBe(1);
  });

  it("is nothing when the engine lists no agent", async () => {
    const rig = createRig({ "agent.list": () => answered({ agents: [] }) });

    await rig.feed.resolve();

    // The second question is not asked: there is no agent to ask it about.
    expect(rig.calls).toHaveLength(1);
    expect(rig.feed.identity).toBeNull();
    expect(rig.feed.settled).toBe(true);
  });

  it("is nothing when the agent's conversations cannot be listed", async () => {
    const rig = createRig({
      "agent.list": () => answered({ agents: [{ id: "a-first" }] }),
      "conversation.list": () => ({ ok: false, code: "COMMAND_CHANNEL_UNAVAILABLE" }),
    });

    await rig.feed.resolve();

    expect(rig.feed.identity).toBeNull();
    expect(rig.feed.settled).toBe(true);
  });

  it("is nothing when the command client throws, without rejecting the caller", async () => {
    const rig = createRig({
      "agent.list": () => {
        throw new Error("the pipe is closed");
      },
    });

    await expect(rig.feed.resolve()).resolves.toBeUndefined();

    expect(rig.feed.identity).toBeNull();
    expect(rig.feed.settled).toBe(true);
  });

  it("replaces the last answer rather than layering a second one on it", async () => {
    const rig = createRig(listings("a-first"));

    await rig.feed.resolve();
    expect(rig.settlements()).toBe(1);

    await rig.feed.resolve();

    // A new child may serve a home with different agents; the pair is the one the
    // latest answer named, and the channel hears about it again so it can publish.
    expect(rig.feed.identity).toEqual({ agentId: "a-first", conversationId: "default" });
    expect(rig.settlements()).toBe(2);
  });
});

describe("one page of the conversation's history", () => {
  it("is read oldest first, with the paging facts the next request needs", async () => {
    const rig = createRig({
      ...listings("a-first"),
      "message.list": (call) => {
        // The body names the agent in the query and the conversation at the top,
        // which is how the engine scopes a history read.
        expect(call.body).toEqual({
          conversation_id: "default",
          query: {
            agent_id: "a-first",
            limit: 50,
            order: "desc",
            include_out_of_context: true,
          },
        });

        return answered(PAGE);
      },
    });

    await rig.feed.resolve();

    const page = await rig.feed.history(null);

    expect(page.error).toBeNull();
    expect(page.hasMore).toBe(true);
    expect(page.cursor).toBe("m-1");
    expect(page.blocks.map((block) => (block.type === "text" ? block.text : block.type))).toEqual([
      "the first turn",
      "the second turn",
    ]);
  });

  it("asks for what precedes the cursor it was given", async () => {
    const rig = createRig({
      ...listings("a-first"),
      "message.list": () => answered({ messages: [], has_more: false, next_before: null }),
    });

    await rig.feed.resolve();
    await rig.feed.history("m-7");

    const call = rig.calls.at(-1);

    expect(call?.body).toEqual({
      conversation_id: "default",
      query: {
        agent_id: "a-first",
        limit: 50,
        order: "desc",
        include_out_of_context: true,
        before: "m-7",
      },
    });
  });

  it("carries the engine's own sentence when the page is refused", async () => {
    const rig = createRig({
      ...listings("a-first"),
      "message.list": () => ({
        ok: false,
        code: "COMMAND_CHANNEL_UNAVAILABLE",
        detail: "the engine refused it",
        engineText: "model not available",
      }),
    });

    await rig.feed.resolve();

    const refusal: ConversationHistoryReply = await rig.feed.history(null);

    expect(refusal).toEqual({
      blocks: [],
      hasMore: false,
      cursor: null,
      error: "model not available",
    });
  });

  it("refuses a page whose shape is not a page", async () => {
    const rig = createRig({
      ...listings("a-first"),
      "message.list": () =>
        answered({ messages: "not an array", has_more: false, next_before: null }),
    });

    await rig.feed.resolve();

    const page = await rig.feed.history(null);

    expect(page.blocks).toEqual([]);
    expect(page.error).toBe("the history answer carried no message array");
  });

  it("refuses a request made before anything is known, without a command", async () => {
    const rig = createRig({});

    const page = await rig.feed.history(null);

    expect(page.error).toBe("the conversation is not known yet");
    expect(rig.calls).toEqual([]);
  });
});
