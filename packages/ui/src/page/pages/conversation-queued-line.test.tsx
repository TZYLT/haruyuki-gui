// @vitest-environment jsdom
/**
 * The one line that says how many turns are waiting.
 *
 * Every case mounts the real conversation page and reads the real footer. That is
 * deliberate and it is the point of the file: the component is trivial, and the
 * defect this increment exists to prevent is not in the component -- it is a page
 * that shows nothing at all while the engine holds turns, or one that shows a
 * control it cannot honour.
 *
 * The four facts that cannot be faked by a plausible-looking page:
 *
 * - **an empty queue draws nothing**, not "0 waiting". A line saying zero is
 *   noise the reader has to read to learn there is nothing to read;
 * - **a queue of three draws exactly one line saying three**, so the count is a
 *   count and not a list the page happens to be rendering;
 * - **the line carries no control**. Expanding, reordering and removing are not
 *   built, so anything pressable in this line would be an affordance that lies.
 *   The assertion is structural -- no button, no link, no `role` that makes it
 *   interactive -- because the next reader is as likely to add a chevron as a
 *   button;
 * - **another conversation's queue does not change this number**. The page is
 *   handed its own conversation's count, so this one is really a statement about
 *   the seam: a total across conversations would put one tab's backlog on another
 *   tab's line.
 *
 * The copy is asserted once, in each locale, because the sentence is what the
 * reader gets. Everything else is read off `data-testid` and `data-count`.
 */

import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { LocaleProvider } from "../../i18n/index.js";
import { ConversationFeedProvider, type ConversationFeedValue } from "../conversation-feed.js";
import type { PageProps } from "../types.js";

import { conversationPage, type ConversationPageProps } from "./conversation.js";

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

/** The page as the host mounts it, with the queued count this page now takes. */
const Page = conversationPage.component as unknown as (
  props: ConversationPageProps,
) => React.ReactElement;

/** A feed with nothing in it, as a conversation that just started. */
const FEED: ConversationFeedValue = {
  status: "ready",
  blocks: [],
  hasMore: false,
  loadOlder: async () => undefined,
  reload: async () => undefined,
  error: null,
};

/**
 * Mount the page with the queue figure a host would have read from the store.
 *
 * @param count the queued count, or `undefined` when the host knows of none
 * @param locale the catalogue to read the sentence from
 * @returns the render result
 */
function draw(count: number | undefined, locale = "en") {
  return render(
    <LocaleProvider locale={locale}>
      <ConversationFeedProvider value={FEED}>
        <Page {...PAGE_PROPS} {...(count === undefined ? {} : { queuedCount: count })} />
      </ConversationFeedProvider>
    </LocaleProvider>,
  );
}

/** The queued lines on screen, in document order. */
function lines(): HTMLElement[] {
  return screen.queryAllByTestId("queued-line");
}

describe("a conversation with nothing queued", () => {
  it("draws no line at all", () => {
    draw(0);

    // Not "0 queued": a line that says zero is a line the reader must read to
    // learn there is nothing to read.
    expect(lines()).toHaveLength(0);
  });

  it("draws no line when the host has not said how many", () => {
    // A page mounted without a queue source knows nothing, and nothing is not
    // zero: a guessed zero would be the page inventing an answer.
    draw(undefined);

    expect(lines()).toHaveLength(0);
  });

  it("draws no line for a figure that cannot be a count", () => {
    for (const count of [-1, Number.NaN]) {
      draw(count);

      expect(lines(), `drew a line for ${String(count)}`).toHaveLength(0);
    }
  });
});

describe("a conversation with a queue", () => {
  it("draws one line saying three", () => {
    draw(3);

    const drawn = lines();

    expect(drawn).toHaveLength(1);
    expect(drawn[0]?.getAttribute("data-count")).toBe("3");
    expect(drawn[0]?.textContent).toBe("3 turns waiting");
  });

  it("says one turn rather than one turns", () => {
    draw(1);

    // The plural is the whole reason the key is an ICU message; a count that
    // reads wrong at one is the case a reader notices first.
    expect(lines()[0]?.textContent).toBe("1 turn waiting");
  });

  it("draws the sentence in the locale the page is mounted under", () => {
    draw(3, "zh-CN");

    expect(lines()[0]?.textContent).toBe("3 个回合排队中");
  });
});

describe("the queued line is a line, not a panel", () => {
  it("carries no control that would imply actions nobody built", () => {
    draw(3);

    const line = lines()[0];

    expect(line).toBeDefined();
    if (line === undefined) throw new Error("no queued line was drawn");

    // Expanding, reordering and removing a queued message are not built. A
    // chevron, a "manage" link or a row that handles a click would invite a press
    // that does nothing, which is the defect this project keeps finding.
    expect(line.querySelectorAll("button, a, input, select, textarea")).toHaveLength(0);
    expect(line.querySelector('[role="button"]')).toBeNull();
    expect(line.getAttribute("role")).toBeNull();
    // Nothing to focus means nothing to press: the line is read, not operated.
    expect(line.querySelectorAll("[tabindex]")).toHaveLength(0);
  });

  it("is a paragraph of text, so it joins the reading order as a sentence", () => {
    draw(3);

    const line = lines()[0];

    expect(line?.tagName).toBe("P");
  });
});

describe("whose queue the number describes", () => {
  it("reports the conversation on screen, not a total across conversations", () => {
    // The host hands this page its own conversation's count, and the page draws
    // that figure and only that figure. A total across conversations -- the
    // sum of every tab's backlog -- would put one conversation's queue on
    // another conversation's line, which is a number about something the reader
    // is not looking at. The companion case in the core package proves the
    // selector itself is scoped per conversation; this one proves the page adds
    // nothing to what it was handed.
    draw(2);

    const drawn = lines();

    expect(drawn).toHaveLength(1);
    expect(drawn[0]?.getAttribute("data-count")).toBe("2");
    expect(drawn[0]?.textContent).toBe("2 turns waiting");
    // No second figure anywhere in the footer: one line, one number.
    expect(screen.queryAllByText(/\d+ turns? waiting/)).toHaveLength(1);
  });

  it("follows the figure when the host re-mounts the page with a new one", () => {
    const first = draw(1);

    expect(lines()[0]?.getAttribute("data-count")).toBe("1");

    first.unmount();

    draw(5);

    expect(lines()[0]?.getAttribute("data-count")).toBe("5");
  });
});
