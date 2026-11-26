// @vitest-environment jsdom
/**
 * The mark a compaction leaves in the conversation.
 *
 * A compaction removes history: the engine writes a summary of what it dropped
 * and keeps what follows. The page has to say where that happened, or the jump
 * from an old topic into a summary reads as messages having gone missing.
 *
 * What this file covers is the page's half of that: the mark lands above the
 * summary group, in reading order, once per fold -- and nowhere at all when the
 * page's window holds no summary. The derivation itself is tested next to the
 * grouping that owns it; what is asserted here is that the page draws what it was
 * given, in the place the reader meets it.
 */

import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { Block, TextBlock } from "@haruyuki/protocol";

import { LocaleProvider } from "../../i18n/index.js";
import { ConversationFeedProvider, type ConversationFeedValue } from "../conversation-feed.js";
import type { PageProps } from "../types.js";

import { conversationPage } from "./conversation.js";

/** The props every page needs. */
const PAGE_PROPS: PageProps = {
  instanceId: "instance-1",
  params: {},
  active: true,
  visible: true,
  setTitle: () => undefined,
  setBadge: () => undefined,
  openPage: () => "next",
  close: () => undefined,
};

/** One text block, with the fields the renderer reads. */
function textBlock(id: string, text: string): TextBlock {
  return {
    id,
    messageId: id,
    runId: null,
    role: "user",
    type: "text",
    text,
    flavor: "markdown",
    status: "complete",
  };
}

/** One compaction summary, as the content model degrades it today. */
function summary(messageId: string, text: string): Block {
  return {
    id: `${messageId}:unknown:0`,
    messageId,
    runId: null,
    role: "system",
    type: "unknown",
    rawType: "summary_message",
    raw: { id: messageId, message_type: "summary_message", summary: text },
  };
}

/**
 * Mount the page with one feed value.
 *
 * @param blocks the history to draw
 * @returns the render result
 */
function renderConversation(blocks: readonly Block[]) {
  const value: ConversationFeedValue = {
    status: "ready",
    blocks,
    hasMore: false,
    loadOlder: async () => undefined,
    reload: async () => undefined,
    error: null,
  };

  const Component = conversationPage.component;

  return render(
    <LocaleProvider locale="en">
      <ConversationFeedProvider value={value}>
        <Component {...PAGE_PROPS} />
      </ConversationFeedProvider>
    </LocaleProvider>,
  );
}

/** The mark's own text, as the catalogue words it. */
const KEPT = "Everything below is kept";

describe("the compaction boundary on the page", () => {
  it("draws one mark above the summary and keeps the messages below it", () => {
    renderConversation([
      summary("m-1", "The folded history"),
      textBlock("m-2", "The answer after the fold"),
    ]);

    const marks = screen.getAllByTestId("compaction-boundary");

    expect(marks).toHaveLength(1);
    expect(marks[0]?.textContent).toBe(KEPT);

    // Reading order: the mark comes before every block on the page, because the
    // summary it stands above is the oldest thing the compaction kept.
    const scroller = screen.getByTestId("conversation-scroller");
    const order = Array.from(
      scroller.querySelectorAll(
        "[data-testid='compaction-boundary'], [data-testid^='message-block']",
      ),
    ).map((node) => node.getAttribute("data-testid"));

    expect(order[0]).toBe("compaction-boundary");
    expect(order.length).toBeGreaterThan(1);
  });

  it("draws one mark per compaction when the conversation was folded twice", () => {
    renderConversation([
      summary("m-1", "First fold"),
      textBlock("m-2", "Between the folds"),
      summary("m-3", "Second fold"),
      textBlock("m-4", "After the second fold"),
    ]);

    // Each fold removed its own stretch of history, so each is marked.
    expect(screen.getAllByTestId("compaction-boundary")).toHaveLength(2);
  });

  it("draws no mark for a conversation that was never compacted", () => {
    renderConversation([textBlock("m-1", "Just talking"), textBlock("m-2", "Still talking")]);

    expect(screen.queryByTestId("compaction-boundary")).toBeNull();
  });

  it("draws no mark when the loaded window holds only messages after the fold", () => {
    // The reader scrolled into the tail of the conversation. The summary is above
    // this window, so there is no fold point on screen and the page draws none --
    // pinning a mark to the first row would claim a position it cannot see.
    renderConversation([textBlock("m-7", "Later message"), textBlock("m-8", "Even later")]);

    expect(screen.queryByTestId("compaction-boundary")).toBeNull();
  });

  it("draws no mark for an unknown block that is not a compaction summary", () => {
    // Other types degrade to an unknown block too; only the summary is a fold.
    renderConversation([
      {
        id: "u1:unknown:0",
        messageId: "u1",
        runId: null,
        role: "system",
        type: "unknown",
        rawType: "system_message",
        raw: { id: "u1", message_type: "system_message" },
      },
      textBlock("m-2", "Ordinary message"),
    ]);

    expect(screen.queryByTestId("compaction-boundary")).toBeNull();
  });
});
