// @vitest-environment jsdom
/**
 * Whether the page reports growth it can see without a layout engine.
 *
 * jsdom has no layout and no `ResizeObserver`, so a page whose only growth signal
 * is an observer reports nothing here -- and that is also what happens in a host
 * that lacks the observer. The block list is available as data on every render,
 * which is a signal no environment can take away.
 *
 * The interesting shape is a *single* block whose text grows: that is what a
 * streaming answer is. It leaves the array length unchanged, so a page that
 * watches the number of blocks never learns that anything happened.
 */

import { render } from "@testing-library/react";
import type { Block } from "@haruyuki/protocol";
import { describe, expect, it } from "vitest";

import { ConversationFeedProvider, type ConversationFeedValue } from "../conversation-feed.js";
import { ConversationTransportProvider, UNAVAILABLE_TRANSPORT } from "../conversation-transport.js";
import { LiveFeedProvider, type LiveFeedValue } from "../live-feed.js";
import { LocaleProvider } from "../../i18n/index.js";

import { conversationPage } from "./conversation.js";

/** The page's own root element type. */
type PageComponent = () => React.ReactElement;

/** A feed with no history, so the scroller is the only thing drawn. */
const FEED: ConversationFeedValue = {
  status: "ready",
  blocks: [],
  hasMore: false,
  error: null,
  loadOlder: async () => undefined,
  reload: async () => undefined,
};

/** One answer block whose text the case can grow. */
function answer(body: string): Block {
  return {
    id: "b-1",
    messageId: "m-1",
    runId: "run-1",
    role: "assistant",
    type: "text",
    text: body,
    flavor: "markdown",
    status: "streaming",
  };
}

/** A live store holding one growing answer. */
function live(body: string): LiveFeedValue {
  return {
    blocks: [answer(body)],
    streaming: true,
    late: 0,
    apply: (): void => undefined,
    reset: (): void => undefined,
  };
}

/**
 * Give the scroller the numbers a browser would have.
 *
 * jsdom reports every height as zero and clamps every `scrollTop` to zero, so a
 * test that used its values would be asserting on a container that can never
 * scroll. The page only ever reads these four members, so standing them in is
 * enough to exercise the real decision.
 */
function makeScrollable(node: HTMLElement, height: number): { scrollTop: number } {
  const box = { scrollTop: 0 };

  Object.defineProperty(node, "scrollHeight", { configurable: true, get: () => height });
  Object.defineProperty(node, "clientHeight", { configurable: true, get: () => 400 });
  Object.defineProperty(node, "scrollTop", {
    configurable: true,
    get: () => box.scrollTop,
    set: (next: number) => {
      box.scrollTop = Math.min(next, height - 400);
    },
  });

  // jsdom implements neither, and the follower falls back to `scrollTop` when
  // `scrollTo` is absent -- which is the path a real element without it takes too.
  Object.defineProperty(node, "scrollTo", { configurable: true, value: undefined });

  return box;
}

/** Mount the page at one answer length. */
function mountAt(body: string) {
  const Page = conversationPage.component as unknown as PageComponent;

  return render(
    <LocaleProvider locale="en">
      <ConversationFeedProvider value={FEED}>
        <LiveFeedProvider value={live(body)}>
          <ConversationTransportProvider value={UNAVAILABLE_TRANSPORT}>
            <Page />
          </ConversationTransportProvider>
        </LiveFeedProvider>
      </ConversationFeedProvider>
    </LocaleProvider>,
  );
}

/** The scroller the page draws. */
function scroller(): HTMLElement {
  const node = document.querySelector<HTMLElement>("[data-testid='conversation-scroller']");

  if (node === null) throw new Error("the page drew no scroller");

  return node;
}

describe("the page's own growth report", () => {
  it("follows text that grows inside one block, with no observer to tell it", () => {
    // Nothing here is observable by a ResizeObserver: jsdom has none, and the
    // block count never changes. The only thing that changes is the text, which
    // the page already holds as data.
    const { rerender: rerenderRoot } = mountAt("first line");

    const box = makeScrollable(scroller(), 2000);

    // Rerender with the same single block, longer: a delta arrived.
    rerenderRoot(
      <LocaleProvider locale="en">
        <ConversationFeedProvider value={FEED}>
          <LiveFeedProvider value={live(`${"first line\n\n".repeat(40)}last line`)}>
            <ConversationTransportProvider value={UNAVAILABLE_TRANSPORT}>
              {(() => {
                const Page = conversationPage.component as unknown as PageComponent;

                return <Page />;
              })()}
            </ConversationTransportProvider>
          </LiveFeedProvider>
        </ConversationFeedProvider>
      </LocaleProvider>,
    );

    // The answer is now far taller than the box, and the page is following: the
    // viewport has to be at the end of it.
    expect(box.scrollTop).toBe(1600);
  });

  it("reports DOM growth the block list cannot describe", async () => {
    // Not every growth is a block change: a decoded image, an expanding details
    // element, a highlight pass that rewrites the markup in place. None of them
    // alters the block list, so the effect that watches it stays quiet, and the
    // page has to notice the change through the DOM instead.
    mountAt("first line");

    const box = makeScrollable(scroller(), 2000);

    // Something inside the scroller grew, with no re-render and no observer of
    // its own size to say so.
    const added = document.createElement("div");

    added.style.height = "3000px";
    scroller().append(added);

    // MutationObserver callbacks are delivered on a microtask.
    await Promise.resolve();
    await Promise.resolve();

    expect(box.scrollTop).toBe(1600);
  });

  it("leaves the viewport alone when the reader has scrolled away", () => {
    // The pair: the same growth, but the reader gave an instruction first. A page
    // that scrolled on every change would drag them out of what they were reading.
    const { rerender: rerenderRoot } = mountAt("first line");

    const box = makeScrollable(scroller(), 2000);

    // The reader scrolled up, and the page was told by the browser.
    box.scrollTop = 100;
    scroller().dispatchEvent(new Event("scroll"));

    rerenderRoot(
      <LocaleProvider locale="en">
        <ConversationFeedProvider value={FEED}>
          <LiveFeedProvider value={live(`${"first line\n\n".repeat(40)}last line`)}>
            <ConversationTransportProvider value={UNAVAILABLE_TRANSPORT}>
              {(() => {
                const Page = conversationPage.component as unknown as PageComponent;

                return <Page />;
              })()}
            </ConversationTransportProvider>
          </LiveFeedProvider>
        </ConversationFeedProvider>
      </LocaleProvider>,
    );

    expect(box.scrollTop).toBe(100);
  });
});
