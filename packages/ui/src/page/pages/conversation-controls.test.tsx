// @vitest-environment jsdom
/**
 * Where the history control sits, and what each control says.
 *
 * A reader scrolls down to the newest message, so a "load older" control below the
 * list is behind them: it must sit above the reading column, where the older
 * messages it brings in will appear. The control that returns to the bottom is a
 * different sentence — using one label for both told the reader to load history
 * when it would have taken them to the end.
 */

import { render, screen } from "@testing-library/react";
import type { Block } from "@haruyuki/protocol";
import { describe, expect, it } from "vitest";

import { ConversationFeedProvider, type ConversationFeedValue } from "../conversation-feed.js";
import { ConversationTransportProvider, UNAVAILABLE_TRANSPORT } from "../conversation-transport.js";
import { LiveFeedProvider, type LiveFeedValue } from "../live-feed.js";
import { LocaleProvider, en, zhCN } from "../../i18n/index.js";

import { conversationPage } from "./conversation.js";

/** The page's own root element type. */
type PageComponent = () => React.ReactElement;

/** One answer block, so the list has something in it. */
const BLOCK: Block = {
  id: "b-1",
  messageId: "m-1",
  runId: "run-1",
  role: "assistant",
  type: "text",
  text: "answer",
  flavor: "markdown",
  status: "complete",
};

/** A feed with more history behind it. */
function feed(overrides: Partial<ConversationFeedValue> = {}): ConversationFeedValue {
  return {
    status: "ready",
    blocks: [BLOCK],
    hasMore: true,
    error: null,
    loadOlder: async () => undefined,
    reload: async () => undefined,
    ...overrides,
  };
}

/** A live store with nothing unseen below the fold. */
const LIVE: LiveFeedValue = {
  blocks: [],
  streaming: false,
  late: 0,
  apply: () => undefined,
  reset: () => undefined,
};

/** Render the page with the given feed. */
function draw(value: ConversationFeedValue): void {
  const Page = conversationPage.component as PageComponent;

  render(
    <LocaleProvider locale="zh-CN">
      <ConversationTransportProvider value={UNAVAILABLE_TRANSPORT}>
        <ConversationFeedProvider value={value}>
          <LiveFeedProvider value={LIVE}>
            <Page />
          </LiveFeedProvider>
        </ConversationFeedProvider>
      </ConversationTransportProvider>
    </LocaleProvider>,
  );
}

describe("the load-older control", () => {
  it("sits above the messages it brings in", () => {
    draw(feed());

    const button = screen.getByRole("button", { name: "加载更早的消息" });
    const list = screen.getByText("answer");

    // Older messages arrive above what is already read, so the control belongs
    // before the list in reading order rather than after it.
    expect(button.compareDocumentPosition(list)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("is absent when the history is complete", () => {
    draw(feed({ hasMore: false }));

    expect(screen.queryByRole("button", { name: "加载更早的消息" })).toBeNull();
  });
});

describe("the two history sentences", () => {
  it("are different words for different actions", () => {
    // The control that returns to the end of the conversation was labelled with
    // the sentence for loading history, so a reader who wanted the newest message
    // was offered older ones. Both can be on screen at once.
    for (const strings of [zhCN, en]) {
      expect(strings["page.conversation.loadOlder"]).not.toBe(
        strings["page.conversation.jumpLatest"],
      );
    }
  });
});
