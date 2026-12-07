// @vitest-environment jsdom

/**
 * Scroll-to-top auto-loading of older conversation history.
 *
 * The explicit "Load older messages" button remains as a fallback, while
 * scrolling near the top of a scrollable reading pane triggers `loadOlder`
 * automatically so the reader can scroll continuously back to the first turn.
 */

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Block } from "@haruyuki/protocol";

import { LocaleProvider } from "../../i18n/index.js";
import { ConversationFeedProvider, type ConversationFeedValue } from "../conversation-feed.js";
import type { PageProps } from "../types.js";
import { conversationPage, type ConversationPageProps } from "./conversation.js";

afterEach(cleanup);

const Page = conversationPage.component as unknown as (
  props: ConversationPageProps,
) => React.ReactElement;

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

function text(id: string, body: string): Block {
  return {
    id: `${id}:text:0`,
    messageId: id,
    runId: null,
    role: "assistant",
    type: "text",
    flavor: "markdown",
    text: body,
    status: "complete",
  };
}

function setGeometry(
  el: HTMLElement,
  geometry: { scrollHeight: number; clientHeight: number; scrollTop: number },
): void {
  Object.defineProperty(el, "scrollHeight", { configurable: true, value: geometry.scrollHeight });
  Object.defineProperty(el, "clientHeight", { configurable: true, value: geometry.clientHeight });
  Object.defineProperty(el, "scrollTop", {
    configurable: true,
    writable: true,
    value: geometry.scrollTop,
  });
}

describe("scroll-to-top auto-load of older messages", () => {
  it("automatically requests older messages when scrolled near the top", () => {
    const loadOlder = vi.fn(() => Promise.resolve());
    const feed: ConversationFeedValue = {
      status: "ready",
      blocks: [text("m-1", "older"), text("m-2", "newer")],
      hasMore: true,
      error: null,
      loadOlder,
      reload: async () => undefined,
    };

    render(
      <LocaleProvider locale="en">
        <ConversationFeedProvider value={feed}>
          <Page {...PAGE_PROPS} />
        </ConversationFeedProvider>
      </LocaleProvider>,
    );

    const scroller = screen.getByTestId("conversation-scroller");
    setGeometry(scroller, { scrollHeight: 1000, clientHeight: 400, scrollTop: 300 });
    fireEvent.scroll(scroller);
    expect(loadOlder).not.toHaveBeenCalled();

    setGeometry(scroller, { scrollHeight: 1000, clientHeight: 400, scrollTop: 40 });
    fireEvent.scroll(scroller);
    expect(loadOlder).toHaveBeenCalledTimes(1);
  });

  it("does not trigger when hasMore is false", () => {
    const loadOlder = vi.fn(() => Promise.resolve());
    const feed: ConversationFeedValue = {
      status: "ready",
      blocks: [text("m-1", "only")],
      hasMore: false,
      error: null,
      loadOlder,
      reload: async () => undefined,
    };

    render(
      <LocaleProvider locale="en">
        <ConversationFeedProvider value={feed}>
          <Page {...PAGE_PROPS} />
        </ConversationFeedProvider>
      </LocaleProvider>,
    );

    const scroller = screen.getByTestId("conversation-scroller");
    setGeometry(scroller, { scrollHeight: 1000, clientHeight: 400, scrollTop: 0 });
    fireEvent.scroll(scroller);
    expect(loadOlder).not.toHaveBeenCalled();
  });
});
