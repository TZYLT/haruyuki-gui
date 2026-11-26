// @vitest-environment jsdom
/**
 * The folded long answer, through the conversation page.
 *
 * The renderer cases next door prove the stub and its toggle; these prove the
 * page is the thing that owns the choice. That is not a detail: the page is
 * mounted more than once for one conversation (a split view, a second tab), and
 * the expansion has to follow the pane rather than the conversation. So one
 * case drives a single page end to end, and one mounts two pages over the same
 * feed and shows that opening an answer in the first leaves the second folded.
 */

import type { Block, TextBlock } from "@haruyuki/protocol";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { LocaleProvider } from "../../i18n/index.js";
import { COLLAPSE_LINE_THRESHOLD } from "../message/index.js";
import { ConversationFeedProvider, type ConversationFeedValue } from "../conversation-feed.js";
import type { PageProps } from "../types.js";

import { conversationPage } from "./conversation.js";

/** The props every page needs; none of these cases drive a host verb. */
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

/** The label of the first line a folded answer hides. */
const FIRST_HIDDEN_LINE = `Answer line ${COLLAPSE_LINE_THRESHOLD + 1}`;

/**
 * Build one prose block whose answer is long enough to fold.
 *
 * @param id the block id
 * @param messageId the message the block belongs to
 * @returns the text block
 */
function longAnswer(id: string, messageId: string): TextBlock {
  return {
    id,
    messageId,
    runId: null,
    role: "assistant",
    type: "text",
    text: Array.from(
      { length: COLLAPSE_LINE_THRESHOLD + 1 },
      (_, index) => `Answer line ${index + 1}`,
    ).join("\n"),
    flavor: "markdown",
    status: "complete",
  };
}

/**
 * Build a ready feed over the given blocks.
 *
 * @param blocks the page's blocks, oldest first
 * @returns the feed value
 */
function feedOf(blocks: readonly Block[]): ConversationFeedValue {
  return {
    status: "ready",
    blocks,
    hasMore: false,
    loadOlder: async () => undefined,
    reload: async () => undefined,
    error: null,
  };
}

describe("the conversation page's folded answers", () => {
  it("folds a long answer and opens it from the page", () => {
    const Component = conversationPage.component;

    render(
      <LocaleProvider locale="en">
        <ConversationFeedProvider value={feedOf([longAnswer("block-1", "message-1")])}>
          <Component {...PAGE_PROPS} />
        </ConversationFeedProvider>
      </LocaleProvider>,
    );

    expect(screen.getByTestId("message-block-text").textContent).not.toContain(FIRST_HIDDEN_LINE);

    fireEvent.click(screen.getByRole("button", { name: /Show the rest/ }));

    expect(screen.getByTestId("message-block-text").textContent).toContain(FIRST_HIDDEN_LINE);
  });

  it("keeps expansion per pane when two pages read one conversation", () => {
    const Component = conversationPage.component;
    const feed = feedOf([longAnswer("block-1", "message-1")]);

    render(
      <LocaleProvider locale="en">
        <ConversationFeedProvider value={feed}>
          <div data-testid="pane-a">
            <Component {...PAGE_PROPS} instanceId="pane-a" />
          </div>
          <div data-testid="pane-b">
            <Component {...PAGE_PROPS} instanceId="pane-b" />
          </div>
        </ConversationFeedProvider>
      </LocaleProvider>,
    );

    const paneA = screen.getByTestId("pane-a");
    const paneB = screen.getByTestId("pane-b");

    fireEvent.click(within(paneA).getByRole("button", { name: /Show the rest/ }));

    expect(within(paneA).getByRole("button", { name: "Show less" })).toBeDefined();
    expect(within(paneA).getByTestId("message-block-text").textContent).toContain(
      FIRST_HIDDEN_LINE,
    );

    // The second pane reads the same feed, but it is a different reader.
    expect(within(paneB).getByRole("button", { name: /Show the rest/ })).toBeDefined();
    expect(within(paneB).getByTestId("message-block-text").textContent).not.toContain(
      FIRST_HIDDEN_LINE,
    );
  });
});
