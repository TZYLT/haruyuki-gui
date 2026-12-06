// @vitest-environment jsdom
/**
 * The topic a reader has just marked, and the divider every other topic still gets.
 *
 * Why this is its own file
 *   The page's render tests are at the size limit this repository enforces, and the
 *   cases here are about one distinction -- a topic that has begun versus one the
 *   engine has closed -- rather than about the feed's states. Keeping them apart
 *   also lets the fixture mirror the machine's own shape without teaching the
 *   larger file's helpers about it.
 *
 * Why the one-block fixture is the important one
 *   A successful `/topic mark` records an anchor on the newest turn. The engine has
 *   persisted nothing after it, so the index's last block is that topic and has no
 *   following block. That is not an edge case; it is what the state looks like
 *   immediately after every successful mark.
 */

import { render, screen } from "@testing-library/react";
import type { Block, TextBlock } from "@haruyuki/protocol";
import { describe, expect, it } from "vitest";

import { LocaleProvider } from "../../i18n/index.js";
import { ConversationFeedProvider, type ConversationFeedValue } from "../conversation-feed.js";
import { ConversationTransportProvider } from "../conversation-transport.js";
import type { ConversationTransport } from "../conversation-transport.js";
import { LiveFeedProvider, type LiveFeedValue } from "../live-feed.js";
import type { PageProps } from "../types.js";

import { conversationPage, type ConversationPageProps } from "./conversation.js";

const Page = conversationPage.component;

/** The frame's page props, the same shape the page's other tests use. */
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
 * @param body the text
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

/** The live store, quiet: these cases read stored history, not a streaming turn. */
function quiet(blocks: readonly Block[]): LiveFeedValue {
  return {
    blocks,
    streaming: false,
    late: 0,
    apply: () => undefined,
    reset: () => undefined,
  };
}

/** Mount the page over one conversation. */
function mount(options: {
  readonly blocks: readonly Block[];
  readonly topicBoundaries?: readonly {
    readonly boundaryMessageId: string;
    readonly title: string | null;
  }[];
}): void {
  const feed: ConversationFeedValue = {
    status: "ready",
    blocks: options.blocks,
    hasMore: false,
    loadOlder: async () => undefined,
    reload: async () => undefined,
    error: null,
  };

  const transport: ConversationTransport = {
    conversationId: "conv-1",
    send: () => Promise.resolve({ kind: "accepted" }),
    stop: () => undefined,
    readDraft: () => Promise.resolve(null),
    writeDraft: () => Promise.resolve(),
  };

  const props: ConversationPageProps = {
    ...PAGE_PROPS,
    ...(options.topicBoundaries === undefined ? {} : { topicBoundaries: options.topicBoundaries }),
  };

  render(
    <LocaleProvider locale="en">
      <ConversationTransportProvider value={transport}>
        <ConversationFeedProvider value={feed}>
          <LiveFeedProvider value={quiet(options.blocks)}>
            <Page {...props} />
          </LiveFeedProvider>
        </ConversationFeedProvider>
      </ConversationTransportProvider>
    </LocaleProvider>,
  );
}

/** The page's reading column. */
function reading(): HTMLElement {
  return screen.getByTestId("conversation-reading");
}

/** The row one message is drawn in, or `null` when it is not drawn. */
function rowOf(messageId: string): HTMLElement | null {
  return reading().querySelector<HTMLElement>(`[data-block-id="${messageId}"]`);
}

/** The message ids a topic divider sits above, in document order. */
function dividerIds(): readonly string[] {
  return Array.from(reading().querySelectorAll<HTMLElement>('[data-testid="topic-divider"]')).map(
    (node) => node.closest<HTMLElement>("[data-block-id]")?.getAttribute("data-block-id") ?? "",
  );
}

/**
 * The machine's own shape after a successful mark: one named block, anchored on
 * the last user message, with nothing persisted after it.
 *
 * `ui-msg-3` is a real page message id -- the newest user turn -- so the anchor is
 * a message the page can find, not an id it invents.
 */
const JUST_MARKED = [{ boundaryMessageId: "ui-msg-3", title: "Review boundary" }];

/**
 * The same mark, as the engine really answers it: the named block the reader
 * created, followed by an unnamed block that stands for the conversation's open
 * edge.
 *
 * This is the shape every fixture here was missing before. A trailing block with
 * `title: null` is valid decoded data -- the decoder rejects only a title that is
 * neither null nor a string -- and the engine appends it, so a fixture whose last
 * block is named is cleaner than the wire and cannot catch a defect that reads the
 * last block instead of the newest named one.
 */
const MARKED_WITH_TRAILING_EDGE = [
  { boundaryMessageId: "ui-msg-3", title: "Review boundary" },
  { boundaryMessageId: "ui-msg-4", title: null },
];

/** That conversation, as the page draws it. */
const ONLY_THAT_TURN = [
  text("ui-msg-1", "first question", "user"),
  text("ui-msg-2", "an answer"),
  text("ui-msg-3", "second question", "user"),
];

describe("a topic marked at the end of the conversation", () => {
  it("shows the marked topic when the engine trails an unnamed edge block", () => {
    // The machine's own answer. The newest block is unnamed -- it is the
    // conversation's open edge -- and the topic the reader just marked is the
    // newest *named* block before it.
    mount({ blocks: ONLY_THAT_TURN, topicBoundaries: MARKED_WITH_TRAILING_EDGE });

    expect(rowOf("ui-msg-3")?.textContent).toContain("Review boundary");
    expect(rowOf("ui-msg-3")?.querySelector('[data-testid="topic-current"]')).not.toBeNull();
  });

  it("shows the marked topic when the last block is itself named", () => {
    mount({ blocks: ONLY_THAT_TURN, topicBoundaries: JUST_MARKED });

    expect(rowOf("ui-msg-3")?.textContent).toContain("Review boundary");
  });

  it("names the topic as current and never as one that ended", () => {
    mount({ blocks: ONLY_THAT_TURN, topicBoundaries: MARKED_WITH_TRAILING_EDGE });

    const current = rowOf("ui-msg-3")?.querySelector<HTMLElement>('[data-testid="topic-current"]');

    expect(current).not.toBeNull();
    expect(current?.getAttribute("data-topic-state")).toBe("open");

    const words = (current?.textContent ?? "").toLowerCase();

    // The engine has placed no boundary after this anchor, so any wording about
    // the topic being over would be a claim about an act that has not happened.
    for (const claim of ["ended", "finished", "closed", "complete", "past"]) {
      expect(words).not.toContain(claim);
    }
  });

  it("draws no divider for the topic that is still open", () => {
    mount({ blocks: ONLY_THAT_TURN, topicBoundaries: MARKED_WITH_TRAILING_EDGE });

    // A divider means a topic ended and the next one begins. Nothing follows this
    // anchor, so no divider belongs on the page at all.
    expect(dividerIds()).toEqual([]);
    expect(rowOf("ui-msg-3")?.querySelector('[data-testid="topic-divider"]')).toBeNull();
  });

  it("is told apart from a divider by class as well as by label", () => {
    mount({ blocks: ONLY_THAT_TURN, topicBoundaries: MARKED_WITH_TRAILING_EDGE });

    const row = rowOf("ui-msg-3");

    expect(row?.querySelector(".hz-topic-current")).not.toBeNull();
    expect(row?.querySelector(".hz-topic-divider")).toBeNull();
  });

  it("says nothing at all about a topic whose anchor is not on this page", () => {
    // The topic begins somewhere the reader cannot see: an honest reason to draw
    // no mark, and not a reason to draw one clamped to an edge.
    mount({
      blocks: [text("ui-msg-1", "only turn", "user")],
      topicBoundaries: [{ boundaryMessageId: "ui-msg-9", title: "Elsewhere" }],
    });

    expect(screen.queryByTestId("topic-current")).toBeNull();
    expect(dividerIds()).toEqual([]);
  });
});

describe("the divider every closed topic still gets", () => {
  /** Two blocks: the first closes where the second begins, the shape the rules were written for. */
  const CLOSED = [
    { boundaryMessageId: "m-1", title: "Setting up" },
    { boundaryMessageId: "m-5", title: null },
  ];

  const WHOLE = [text("m-1", "first"), text("m-3", "second"), text("m-5", "third")];

  it("keeps the divider where it was on a conversation with a following block", () => {
    mount({ blocks: WHOLE, topicBoundaries: CLOSED });

    expect(dividerIds()).toEqual(["m-5"]);
    expect(screen.queryByTestId("topic-current")).toBeNull();
  });

  it("draws no current mark when the newest block names no topic", () => {
    // The trailing block is the conversation's own edge, not a topic somebody
    // marked, so there is nothing open to name.
    mount({
      blocks: WHOLE,
      topicBoundaries: [
        { boundaryMessageId: "m-1", title: "Setting up" },
        { boundaryMessageId: "m-5", title: null },
      ],
    });

    expect(screen.queryByTestId("topic-current")).toBeNull();
    expect(dividerIds()).toEqual(["m-5"]);
  });
});

describe("the topic the maintainer marked after an earlier one", () => {
  /**
   * The second marker, on the anchor the first one already used.
   *
   * What the engine does with two markers on one anchor is NOT known: it may merge
   * them into one block or return both. Nothing here assumes either. The only
   * promise made is that the page does not draw the current-topic mark twice.
   */
  const SAME_ANCHOR = [
    { boundaryMessageId: "ui-msg-3", title: "Review boundary" },
    { boundaryMessageId: "ui-msg-3", title: "Delta visible" },
    { boundaryMessageId: "ui-msg-4", title: null },
  ];

  it("draws one current-topic row when two named blocks share an anchor", () => {
    mount({ blocks: ONLY_THAT_TURN, topicBoundaries: SAME_ANCHOR });

    // One row belongs to one message, so a single row is the whole guarantee.
    expect(screen.getAllByTestId("topic-current")).toHaveLength(1);
  });
});

/** A conversation with a turn after the first block's boundary. */
const WHOLE_FOR_CONTRAST = [text("m-1", "first"), text("m-3", "second"), text("m-5", "third")];

describe("a named topic that later content has already closed", () => {
  /**
   * Both sides of the same question, in one place.
   *
   * `dividersFor` closes a topic when a block follows it on the page, and the
   * current-topic rule is the mirror of that: a topic with a follower drawn on the
   * page is a past topic, and one with nothing after it is the current one.
   */
  const NAMED_THEN_CLOSED = [
    { boundaryMessageId: "m-1", title: "Setting up" },
    { boundaryMessageId: "m-5", title: null },
  ];

  it("presents a finished topic as a past topic, with its divider and no current mark", () => {
    mount({ blocks: WHOLE_FOR_CONTRAST, topicBoundaries: NAMED_THEN_CLOSED });

    // A following block exists on the page, so this topic ended: it is drawn the
    // historical way, above the turn that begins the next block.
    expect(dividerIds()).toEqual(["m-5"]);
    expect(screen.queryByTestId("topic-current")).toBeNull();
  });

  it("presents a topic with nothing after it as current, with no divider", () => {
    // The same named block, but the conversation ends there: nothing closed it.
    mount({
      blocks: WHOLE_FOR_CONTRAST,
      topicBoundaries: [{ boundaryMessageId: "m-1", title: "Setting up" }],
    });

    expect(screen.getByTestId("topic-current").textContent).toContain("Setting up");
    // No follower, so no divider can sit above anything this title names.
    expect(dividerIds()).toEqual([]);
  });
});
