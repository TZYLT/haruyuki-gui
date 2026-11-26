// @vitest-environment jsdom
/**
 * When the "back to newest" control appears, and how it is placed.
 *
 * The signal is position, not novelty: the control is offered whenever the reader
 * is not at the bottom. Asking whether there is anything *new* below was the
 * earlier rule, and it left the control hidden in the ordinary case — a page that
 * re-rendered without growth never recomputed it.
 */

import { act, render, screen } from "@testing-library/react";
import type { Block } from "@haruyuki/protocol";
import { describe, expect, it } from "vitest";

import { ConversationFeedProvider, type ConversationFeedValue } from "../conversation-feed.js";
import {
  ConversationTransportProvider,
  type ConversationTransport,
} from "../conversation-transport.js";
import { LiveFeedProvider, type LiveFeedValue } from "../live-feed.js";
import { LocaleProvider } from "../../i18n/index.js";

import { conversationPage } from "./conversation.js";

/** The page's own root element type. */
type PageComponent = () => React.ReactElement;

/** One answer block, so the list is not empty. */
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

/** A ready feed holding one message. */
const FEED: ConversationFeedValue = {
  status: "ready",
  blocks: [BLOCK],
  hasMore: false,
  error: null,
  loadOlder: async () => undefined,
  reload: async () => undefined,
};

/** A live store with no blocks of its own. */
function live(): LiveFeedValue {
  return {
    blocks: [],
    streaming: false,
    late: 0,
    apply: () => undefined,
    reset: () => undefined,
  };
}

/** A transport with an engine, so the composer is live. */
const TRANSPORT: ConversationTransport = {
  conversationId: "conv-1",
  send: () => Promise.resolve({ kind: "accepted" }),
  stop: () => undefined,
  readDraft: () => Promise.resolve(null),
  writeDraft: () => Promise.resolve(),
};

/** Render the page. */
function draw(value: LiveFeedValue = live()): void {
  const Page = conversationPage.component as PageComponent;

  render(
    <LocaleProvider locale="zh-CN">
      <ConversationTransportProvider value={TRANSPORT}>
        <ConversationFeedProvider value={FEED}>
          <LiveFeedProvider value={value}>
            <Page />
          </LiveFeedProvider>
        </ConversationFeedProvider>
      </ConversationTransportProvider>
    </LocaleProvider>,
  );
}

describe("the back-to-newest control", () => {
  it("is absent while the reader is at the bottom", () => {
    // The page opens at the newest message, so there is nowhere to go back to.
    // The earlier rule could not even reach this state honestly: it started
    // hidden and only ever recomputed on growth.
    draw();

    expect(screen.queryByTestId("jump-latest")).toBeNull();
  });

  it("appears as soon as the reader scrolls away from the bottom", async () => {
    // jsdom has no layout, so the container reports no scrollable height. The
    // follower is told the reader scrolled away instead, which is the same report
    // a real scroll makes and the only input the decision has.
    draw();

    const scroller = screen.getByTestId("conversation-scroller");

    Object.defineProperty(scroller, "scrollHeight", { value: 1000, configurable: true });
    Object.defineProperty(scroller, "clientHeight", { value: 200, configurable: true });
    scroller.scrollTop = 0;

    await act(async () => {
      scroller.dispatchEvent(new Event("scroll"));
    });

    expect(screen.getByTestId("jump-latest")).toBeTruthy();
  });

  it("sits outside the scrolling box", async () => {
    // Inside the scroller the control scrolls away with the content, which is the
    // opposite of what an affordance for "there is more below" has to do. It also
    // has to stay inside the page rather than being anchored to the window: a page
    // is drawn in a host panel, and a viewport-anchored control lands over the
    // neighbouring pane.
    draw();

    const scroller = screen.getByTestId("conversation-scroller");

    Object.defineProperty(scroller, "scrollHeight", { value: 1000, configurable: true });
    Object.defineProperty(scroller, "clientHeight", { value: 200, configurable: true });
    scroller.scrollTop = 0;

    await act(async () => {
      scroller.dispatchEvent(new Event("scroll"));
    });

    const control = screen.getByTestId("jump-latest");
    const layer = screen.getByTestId("jump-layer");

    expect(scroller.contains(control)).toBe(false);
    expect(layer.style.position).toBe("absolute");
    // The layer is placed by the page's own box, so that box must be positioned.
    expect(layer.parentElement?.style.position).toBe("relative");
  });
});
