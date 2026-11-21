/**
 * A first send on a fresh home creates the agent the listing could not find.
 *
 * The pair therefore exists only after that send, and the page has to learn it:
 * without the hand-back the window keeps showing its "no conversation" state, so
 * the message just sent and the answer to it are both invisible. That reads as a
 * broken panel rather than as a starting one, which is why the rule is pinned
 * here rather than left to the integration.
 */

import { describe, expect, it } from "vitest";

import { createConversationFeed, type ConversationIdentity } from "../conversation-feed.js";

/** A pair the chat half could have bound. */
const PAIR: ConversationIdentity = { agentId: "agent-1", conversationId: "default" };

describe("adopting a pair the chat half created", () => {
  it("gives a page the identity a listing could not", async () => {
    const invoker = () =>
      Promise.resolve({ ok: true as const, completion: "answered" as const, data: { agents: [] } });
    const feed = createConversationFeed({ invoke: invoker, log: () => undefined });

    await feed.resolve();

    // No agent to list: this is the state a fresh home starts in.
    expect(feed.identity).toBeNull();

    feed.adopt(PAIR);

    expect(feed.identity).toEqual(PAIR);
    expect(feed.settled).toBe(true);
  });

  it("tells every listener, so a page re-reads instead of staying empty", async () => {
    const feed = createConversationFeed({
      invoke: () =>
        Promise.resolve({
          ok: true as const,
          completion: "answered" as const,
          data: { agents: [] },
        }),
      log: () => undefined,
    });
    let heard = 0;

    await feed.resolve();
    feed.subscribe(() => {
      heard += 1;
    });
    feed.adopt(PAIR);

    expect(heard).toBe(1);
  });

  it("announces nothing when the pair is the one already settled on", async () => {
    const feed = createConversationFeed({
      invoke: () =>
        Promise.resolve({
          ok: true as const,
          completion: "answered" as const,
          data: { agents: [] },
        }),
      log: () => undefined,
    });
    let heard = 0;

    feed.adopt(PAIR);
    feed.subscribe(() => {
      heard += 1;
    });

    // The chat half reports its bind after every adopt; re-rendering the page for
    // a pair it already has would be work nobody sees.
    feed.adopt(PAIR);

    expect(heard).toBe(0);
  });
});
