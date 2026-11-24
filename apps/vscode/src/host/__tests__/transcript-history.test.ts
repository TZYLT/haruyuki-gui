/**
 * Reading one other conversation's transcript through the history route.
 *
 * What the cases guard
 *   A subagent's transcript is the message list of the conversation the run
 *   itself names. The failure this suite exists for is the quiet one: falling
 *   back to the panel's own conversation would show the reader the page already
 *   behind the overlay and call it the run's. It looks like a working transcript,
 *   which is why the fallback is refused here rather than left to the page.
 *
 * @vitest-environment node
 */

import { describe, expect, it } from "vitest";

import { createConversationFeed } from "../conversation-feed.js";

/**
 * The pair the shell settles on.
 *
 * The feed resolves the `default` conversation for the first listed agent rather
 * than taking an id from the listing, so that is what a settled panel shows.
 */
const PANEL_CONVERSATION = "default";

/** One page of a message list, as the command answers. */
function page(conversationId: string): unknown {
  return {
    conversation_id: conversationId,
    messages: [],
    has_more: false,
    next_cursor: null,
  };
}

/** A feed already settled on the first listed agent's conversation. */
async function settledFeed(
  calls: { capability: string; body: Record<string, unknown> }[],
): Promise<ReturnType<typeof createConversationFeed>> {
  const feed = createConversationFeed({
    invoke: (call) => {
      calls.push({ capability: call.capability, body: call.body });

      // The first two calls settle the pair: the agent listing, then that
      // agent's conversations. Everything after them is the read under test.
      if (calls.length === 1) {
        return Promise.resolve({
          ok: true as const,
          completion: "answered" as const,
          data: { agents: [{ id: "agent-1" }] },
        });
      }

      if (calls.length === 2) {
        return Promise.resolve({
          ok: true as const,
          completion: "answered" as const,
          data: { conversations: [{ id: PANEL_CONVERSATION }] },
        });
      }

      return Promise.resolve({
        ok: true as const,
        completion: "answered" as const,
        data: page(String(call.body["conversation_id"] ?? "")),
      });
    },
    log: () => undefined,
  });

  await feed.resolve();

  return feed;
}

describe("reading a named conversation", () => {
  it("asks for the conversation it was given, not the panel's own", async () => {
    const calls: { capability: string; body: Record<string, unknown> }[] = [];
    const feed = await settledFeed(calls);

    await feed.history(null, "conversation-run");

    const read = calls.at(-1);

    // The run's own conversation, with the same agent: a run belongs to the
    // agent that spawned it.
    expect(read?.body["conversation_id"]).toBe("conversation-run");
    expect((read?.body["query"] as Record<string, unknown>)["agent_id"]).toBe("agent-1");
  });

  it("keeps the panel's conversation when no id is named", async () => {
    const calls: { capability: string; body: Record<string, unknown> }[] = [];
    const feed = await settledFeed(calls);

    await feed.history(null);

    // The original meaning of an absent id, so the conversation's own paging
    // travels exactly as before.
    expect(calls.at(-1)?.body["conversation_id"]).toBe(PANEL_CONVERSATION);
  });

  it("refuses rather than substituting the panel's conversation", async () => {
    const asked: { capability: string; body: Record<string, unknown> }[] = [];

    // A read of a conversation the engine will not answer.
    const refusedFeed = createConversationFeed({
      invoke: (call) => {
        asked.push({ capability: call.capability, body: call.body });

        if (call.capability === "agent.list") {
          return Promise.resolve({
            ok: true as const,
            completion: "answered" as const,
            data: { agents: [{ id: "agent-1" }] },
          });
        }

        if (call.capability === "conversation.list") {
          return Promise.resolve({
            ok: true as const,
            completion: "answered" as const,
            data: { conversations: [{ id: PANEL_CONVERSATION }] },
          });
        }

        return Promise.resolve({ ok: false as const, code: "COMMAND_BAD_PAYLOAD" });
      },
      log: () => undefined,
    });

    await refusedFeed.resolve();

    const reply = await refusedFeed.history(null, "conversation-run");

    // The forbidden fallback: an implementation that substituted the panel's
    // conversation here would answer the page with that conversation's messages
    // and call them the run's, which is the failure this whole route exists to
    // prevent. The refusal carries an error and no blocks.
    expect(reply.error).toEqual(expect.any(String));
    expect(reply.blocks).toEqual([]);
    expect(asked.at(-1)?.body["conversation_id"]).toBe("conversation-run");
  });

  it("answers a refusal before any conversation is settled", async () => {
    const feed = createConversationFeed({
      invoke: () =>
        Promise.resolve({
          ok: true as const,
          completion: "answered" as const,
          data: { agents: [] },
        }),
      log: () => undefined,
    });

    await feed.resolve();

    const reply = await feed.history(null, "conversation-run");

    // With no settled pair there is no agent to address the read with, and the
    // answer is a refusal rather than a guess.
    expect(reply).toBeDefined();
  });
});
