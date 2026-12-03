// @vitest-environment jsdom
/**
 * The conversation's classic presentation, frozen.
 *
 * Two shells mount the shared page: the editor webview mounts it with no
 * presentation named, and the desktop shell opts in to its own reading column.
 * The desktop work added that column, and the page must not hand it to a host
 * that did not ask: the editor's reading container, its DOM and its scroll
 * behaviour are the ones it has always had.
 *
 * What this file protects, and therefore what turns red when it is broken:
 *
 * - the classic markup -- no reading column, no per-turn wrapper, one message
 *   list as the ready body's child when nothing marks the timeline, and a mark
 *   plus one list per message when a topic divider is placed;
 * - the reading container -- one `section` scroller inside the page's positioned
 *   box, which is what the follower and a reader's scroll position are attached
 *   to;
 * - the classic scroller's behaviour -- the 24px bottom threshold and the
 *   return-to-newest control still read the one scroller;
 * - the desktop column's opt-in -- a host that names `desktop` still gets the
 *   marked 46rem reading column, and a host that names nothing never sees it.
 *
 * The structures asserted here are the ones frozen at the baseline commit: the
 * page drew them before the desktop presentation existed, so they are the
 * contract an editor user's reading pane is held to.
 */

import { act, fireEvent, render, screen } from "@testing-library/react";
import type { Block, TextBlock } from "@haruyuki/protocol";
import { describe, expect, it } from "vitest";

import { LocaleProvider } from "../../i18n/index.js";
import { ConversationFeedProvider, type ConversationFeedValue } from "../conversation-feed.js";
import type { PageProps } from "../types.js";

import { conversationPage, type ConversationPageProps } from "./conversation.js";

/** The page as a host mounts it. */
const Page = conversationPage.component as unknown as (
  props: ConversationPageProps,
) => React.ReactElement;

/** The props every page needs; no case here drives a host verb. */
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

/**
 * Build one prose block.
 *
 * @param messageId the message the block belongs to
 * @param body the rendered text
 * @param role who said it
 * @returns the block
 */
function text(messageId: string, body: string, role: TextBlock["role"] = "assistant"): TextBlock {
  return {
    id: `block-${messageId}`,
    messageId,
    runId: role === "user" ? null : "run-1",
    role,
    type: "text",
    text: body,
    flavor: "markdown",
    status: "complete",
  };
}

/** What one case may hand the mounted page. */
interface MountOptions {
  /** The history the feed holds. */
  readonly blocks?: readonly Block[];
  /** Page props beyond the defaults. */
  readonly props?: Partial<ConversationPageProps>;
  /** Feed fields beyond "ready with these blocks". */
  readonly feed?: Partial<ConversationFeedValue>;
}

/**
 * Mount the page with one feed value.
 *
 * @param options what this case wants instead of the defaults
 * @returns the render result
 */
function mount(options: MountOptions = {}) {
  const value: ConversationFeedValue = {
    status: "ready",
    blocks: options.blocks ?? [],
    hasMore: false,
    loadOlder: async () => undefined,
    reload: async () => undefined,
    error: null,
    ...options.feed,
  };
  const props: ConversationPageProps = { ...PAGE_PROPS, ...options.props };

  return render(
    <LocaleProvider locale="en">
      <ConversationFeedProvider value={value}>
        <Page {...props} />
      </ConversationFeedProvider>
    </LocaleProvider>,
  );
}

/** The one scroller the page draws. */
function scroller(): HTMLElement {
  return screen.getByTestId("conversation-scroller");
}

/**
 * Give the scroller the geometry a browser would publish.
 *
 * jsdom reports every height as zero and clamps every `scrollTop`, so a case
 * that used its values would be asserting on a box that can never scroll. The
 * follower reads only these four members.
 *
 * @param node the scroll container
 * @param height the content height
 * @param client the visible height
 * @returns the mutable box the case drives
 */
function makeScrollable(node: HTMLElement, height: number, client = 400) {
  const box = { height, client, top: 0 };

  Object.defineProperty(node, "scrollHeight", { configurable: true, get: () => box.height });
  Object.defineProperty(node, "clientHeight", { configurable: true, get: () => box.client });
  Object.defineProperty(node, "scrollTop", {
    configurable: true,
    get: () => box.top,
    set: (next: number) => {
      box.top = Math.min(Math.max(next, 0), Math.max(box.height - box.client, 0));
    },
  });
  Object.defineProperty(node, "scrollTo", { configurable: true, value: undefined });

  return box;
}

/** Tell the page the reader scrolled, the way a browser does. */
async function reportScroll(): Promise<void> {
  await act(async () => {
    scroller().dispatchEvent(new Event("scroll"));
  });
}

/** The ready body's one stack, which is the scroller's only child. */
function readyStack(): HTMLElement {
  const stack = scroller().firstElementChild;

  expect(stack).not.toBeNull();

  return stack as HTMLElement;
}

describe("the classic reading container", () => {
  it("draws the frozen structure when the host names no presentation", () => {
    mount({ blocks: [text("m-1", "an answer")] });

    // The desktop column is the opt-in, and this host did not opt in: neither the
    // column nor its per-turn wrapper may appear in the editor's markup.
    expect(document.querySelector(".hz-reading")).toBeNull();
    expect(document.querySelector(".hz-reading__turn")).toBeNull();
    expect(screen.queryByTestId("conversation-reading")).toBeNull();

    // One scroller, as a section, inside the page's positioned box -- exactly the
    // container the baseline page handed its follower and its reader.
    const box = scroller();

    expect(box.tagName).toBe("SECTION");
    expect(box.getAttribute("aria-label")).toBe("Conversation");
    expect(box.style.height).toBe("100%");
    expect(box.style.overflowY).toBe("auto");
    expect(box.parentElement?.style.position).toBe("relative");
    expect(box.parentElement?.style.height).toBe("100%");
    expect(box.parentElement?.style.minHeight).toBe("0px");

    // The ready body is the frozen stack: one flex column whose single child is
    // the whole message list. The baseline did not wrap a turn, and the editor's
    // reading DOM therefore has one list to scroll.
    const stack = readyStack();

    expect(stack.tagName).toBe("DIV");
    expect(stack.style.display).toBe("flex");
    expect(stack.style.flexDirection).toBe("column");
    expect(stack.children).toHaveLength(1);
    expect(stack.firstElementChild?.getAttribute("data-testid")).toBe("message-block-list");
    expect(stack.firstElementChild?.className).toBe("hz-message-list");

    // No per-message region: that attribute is the desktop column's selection
    // anchor, and the frozen reading DOM does not carry it for any message.
    expect(document.querySelector("[data-block-id]")).toBeNull();
  });

  it("draws the same structure when the host names classic explicitly", () => {
    mount({ blocks: [text("m-1", "an answer")], props: { presentation: "classic" } });

    expect(document.querySelector(".hz-reading")).toBeNull();
    expect(screen.queryByTestId("conversation-reading")).toBeNull();
    expect(readyStack().children).toHaveLength(1);
    expect(document.querySelector("[data-block-id]")).toBeNull();
  });

  it("keeps the frozen timeline grouping when a topic divider is placed", () => {
    // The divider before the second message is the one a named first topic ends
    // at: the engine's title belongs to the region that starts after it.
    mount({
      blocks: [text("m-1", "first"), text("m-2", "second")],
      props: {
        topicBoundaries: [
          { boundaryMessageId: "m-1", title: "Next topic" },
          { boundaryMessageId: "m-2", title: null },
        ],
      },
    });

    expect(document.querySelector(".hz-reading")).toBeNull();

    const stack = readyStack();

    // A mark and one list per message, all direct children: the baseline drew the
    // divider between groups rather than wrapping each group in an element.
    expect(stack.children).toHaveLength(3);
    expect(stack.children[0]?.className).toBe("hz-message-list");
    expect(stack.children[1]?.className).toBe("hz-topic-divider");
    expect(stack.children[2]?.className).toBe("hz-message-list");
    expect(document.querySelector("[data-block-id]")).toBeNull();
  });

  it("draws skeletons and the empty state inside the same scroller", () => {
    const loading = mount({ feed: { status: "loading" } });

    expect(scroller().contains(screen.getByText("Loading"))).toBe(true);
    expect(document.querySelector(".hz-reading")).toBeNull();

    loading.unmount();

    mount({ feed: { status: "empty" } });

    expect(document.querySelectorAll(".hz-reading")).toHaveLength(0);
    expect(screen.getByText("No conversation yet")).toBeDefined();
  });

  it("leaves the reading column to the desktop opt-in", () => {
    const desktopView = mount({
      blocks: [text("m-1", "an answer")],
      props: { presentation: "desktop" },
    });

    const reading = screen.getByTestId("conversation-reading");

    // The one marker the desktop stylesheet selects on, and the column it draws.
    expect(reading.className).toBe("hz-reading");
    expect(reading.getAttribute("data-presentation")).toBe("desktop");
    expect(reading.children).toHaveLength(1);
    expect(reading.firstElementChild?.className).toBe("hz-reading__turn");

    // The same page, mounted classically, still has none of it.
    desktopView.unmount();

    mount({ blocks: [text("m-1", "an answer")] });

    expect(document.querySelector(".hz-reading")).toBeNull();
  });
});

describe("the classic scroller's behaviour", () => {
  it("treats 24px from the bottom as the bottom and 25px as having left it", async () => {
    mount({ blocks: [text("m-1", "an answer")] });

    const box = makeScrollable(scroller(), 2000, 400);

    // The reachable bottom is 1600, so this sits exactly on the threshold.
    box.top = 1576;
    await reportScroll();

    expect(screen.queryByTestId("jump-latest")).toBeNull();

    box.top = 1575;
    await reportScroll();

    expect(screen.getByTestId("jump-latest")).toBeDefined();
  });

  it("returns to the newest message and follows again", async () => {
    mount({ blocks: [text("m-1", "an answer")] });

    const box = makeScrollable(scroller(), 2000, 400);

    box.top = 100;
    await reportScroll();

    fireEvent.click(screen.getByTestId("jump-latest"));

    expect(box.top).toBe(1600);
    expect(screen.queryByTestId("jump-latest")).toBeNull();
  });
});
