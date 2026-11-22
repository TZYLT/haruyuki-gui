/**
 * Drawing the reader's own message.
 *
 * The engine streams answers and never repeats the question: its deltas carry
 * `assistant_message` only, and no frame in a turn's sequence carries the user's
 * text. So the page has to draw what was sent, at the moment the send was
 * accepted. These cases pin that -- a conversation that shows answers to
 * invisible questions is not one a reader can follow.
 */

import { describe, expect, it } from "vitest";

import { createLiveFeedStore } from "../live-feed-store.js";

/** A store whose window is showing one conversation. */
function store(conversationId: string | null = "conv-1") {
  return createLiveFeedStore(() => conversationId);
}

describe("a message the reader sent", () => {
  it("is drawn as the reader's own text", () => {
    const live = store();

    live.appendUserMessage("conv-1", "local-1", "写三句话");

    const blocks = live.getSnapshot().blocks;

    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.role).toBe("user");
    expect((blocks[0] as { text: string }).text).toBe("写三句话");
  });

  it("keeps both messages when a second one is sent", () => {
    const live = store();

    live.appendUserMessage("conv-1", "local-1", "第一句");
    live.appendUserMessage("conv-1", "local-2", "第二句");

    // Two sends are two blocks: the second must not replace the first, which is
    // exactly what happened when the ids collided.
    expect(live.getSnapshot().blocks).toHaveLength(2);
  });

  it("stays above the answer that follows it", () => {
    const live = store();

    live.appendUserMessage("conv-1", "local-1", "问");
    live.apply({
      conversationId: "conv-1",
      messageId: "msg-2",
      upserts: [
        {
          id: "msg-2:text:0",
          messageId: "msg-2",
          runId: null,
          role: "assistant",
          type: "text",
          text: "答",
          flavor: "markdown",
          status: "complete",
        },
      ],
      removes: [],
      complete: true,
    });

    // Arrival order is reading order: the question first, then what answered it.
    const roles = live.getSnapshot().blocks.map((block) => block.role);

    expect(roles).toEqual(["user", "assistant"]);
  });

  it("is not drawn on a page showing another conversation", () => {
    const live = store("conv-2");

    live.appendUserMessage("conv-1", "local-1", "别人的话");

    expect(live.getSnapshot().blocks).toHaveLength(0);
  });
});

describe("a second message after history has loaded", () => {
  it("still draws the reader's message", () => {
    const live = store();

    // The first turn is already in history: the page has drawn it from the read.
    live.apply({
      conversationId: "conv-1",
      messageId: "msg-1",
      upserts: [
        {
          id: "msg-1:text:0",
          messageId: "msg-1",
          runId: null,
          role: "user",
          type: "text",
          text: "第一句",
          flavor: "markdown",
          status: "complete",
        },
      ],
      removes: [],
      complete: true,
    });

    // Then the reader sends a second one. This is the state the page is in for
    // every message after the first, and the one where the question vanished.
    live.appendUserMessage("conv-1", "local-user-1", "第二句");

    const texts = live
      .getSnapshot()
      .blocks.filter((block) => block.role === "user")
      .map((block) => (block as { text: string }).text);

    expect(texts).toContain("第二句");
  });
});
