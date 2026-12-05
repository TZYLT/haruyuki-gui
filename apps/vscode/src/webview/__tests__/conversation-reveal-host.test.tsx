// @vitest-environment jsdom
/**
 * The conversation panel's half: a host pointer becomes the reader's position.
 *
 * The body under test is a stand-in for the shared conversation page, because what
 * these cases are about is the wrapper's seam and not the page's markup: the real
 * body draws its own turns with `data-block-id`, and the wrapper is only allowed to
 * find, mark and focus one of them.
 *
 * What is pinned:
 *
 * - one pointer pages the feed until the message is drawn, marks that turn and takes
 *   the focus;
 * - the same pointer delivered twice moves the reader once, because a pointer is a
 *   request and not a state;
 * - a pointer addressed to another agent or conversation is ignored, so a tab cannot
 *   scroll to a message from a conversation it does not show;
 * - a feed that ends without the message, or fails, says so instead of leaving a
 *   blank page where the message should be.
 *
 * The focus assertion is deliberate: deleting the mark or the focus call turns the
 * first case red, which is what makes this file evidence for "the reader landed on
 * the message" rather than for "the wrapper found the id".
 */

import { render, screen } from "@testing-library/react";
import { useCallback, useMemo, useState, type ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Block, TextBlock } from "@haruyuki/protocol";
import {
  ConversationFeedProvider,
  conversationPage,
  useConversationFeed,
  type ConversationFeedStatus,
  type ConversationFeedValue,
  type PageDefinition,
  type PageProps,
} from "@haruyuki/ui";

import { conversationRevealMessage } from "../../shared/conversation-reveal-messages.js";
import { revealPairOf, withConversationRevealHost } from "../conversation-reveal-host.js";

/** The pair the document under test draws. */
const PAIR = { agentId: "agent-a", conversationId: "conversation-1" } as const;

/** The message the host proved and pointed at. */
const MESSAGE_ID = "message-anchor";

/** Another conversation's message, for the case that checks the pair filter. */
const FOREIGN_POINTER = conversationRevealMessage({
  requestId: "reveal-2",
  agentId: "agent-b",
  conversationId: "conversation-9",
  messageId: MESSAGE_ID,
});

/** One text block, with the fields the content model declares. */
function textBlock(messageId: string): TextBlock {
  return {
    id: `${messageId}:text`,
    messageId,
    runId: null,
    role: "user",
    type: "text",
    text: `body of ${messageId}`,
    flavor: "markdown",
    status: "complete",
  };
}

/** One feed frame a case scripts. */
interface FeedFrame {
  readonly messageIds: readonly string[];
  readonly hasMore?: boolean;
  readonly status?: ConversationFeedStatus;
  readonly error?: string;
}

/** Props the wrapper receives from the panel host. */
function pageProps(params: Readonly<Record<string, unknown>>): PageProps {
  return {
    instanceId: "conversation-page-1",
    params,
    active: true,
    visible: true,
    setTitle: () => undefined,
    setBadge: () => undefined,
    openPage: () => "next-instance",
    close: () => undefined,
  };
}

/**
 * The stand-in body: the shared page's markup, read from the feed it draws.
 *
 * A module-level component rather than one built per render, for the same reason the
 * panel's own wrapper is: a component identity that changed on each render would
 * remount the document and every piece of state inside it.
 *
 * @returns the conversation's turns, each with the id the reveal looks for
 */
function FakeConversationBody(): ReactElement {
  const feed = useConversationFeed();

  return (
    <div data-testid="conversation-scroller">
      {feed.blocks.map((block) => (
        <div key={block.id} data-block-id={block.messageId}>
          {block.type === "text" ? block.text : null}
        </div>
      ))}
    </div>
  );
}

/**
 * The panel's wrapped conversation definition, built once as the registry builds it.
 *
 * The shared definition supplies the id, title and icon; only the body changes, which
 * is the same seam the panel's other page wrappers state.
 */
const RevealPage = withConversationRevealHost({
  ...(conversationPage as PageDefinition),
  component: FakeConversationBody,
}).component;

/**
 * One document under a scripted feed.
 *
 * @param props the frames to serve and the params the document was opened with
 * @returns the wrapped page inside its feed provider
 */
function WrappedPage(props: {
  readonly frames: readonly FeedFrame[];
  readonly params?: Readonly<Record<string, unknown>>;
}): ReactElement {
  const [at, setAt] = useState(0);
  const frame = props.frames[Math.min(at, props.frames.length - 1)] as FeedFrame;
  const loadOlder = useCallback(async (): Promise<void> => {
    setAt((current) => current + 1);
  }, []);

  const value = useMemo<ConversationFeedValue>(
    () => ({
      status: frame.status ?? "ready",
      blocks: frame.messageIds.map(textBlock) as readonly Block[],
      hasMore: frame.hasMore ?? false,
      loadOlder,
      reload: async () => undefined,
      error: frame.error ?? null,
    }),
    [frame, loadOlder],
  );

  return (
    <ConversationFeedProvider value={value}>
      <RevealPage {...pageProps(props.params ?? { ...PAIR })} />
    </ConversationFeedProvider>
  );
}

/** Deliver one host frame into the document, as the panel channel would. */
function deliver(message: unknown): void {
  globalThis.dispatchEvent(new MessageEvent("message", { data: message }));
}

/** The pointer every case starts from, unless it says otherwise. */
function pointer(messageId = MESSAGE_ID, requestId = "reveal-1") {
  return conversationRevealMessage({ requestId, ...PAIR, messageId });
}

/** The sentence the catalogue owns for an anchor message that left the context. */
const EVICTED_SENTENCE = "The anchor message is no longer in the context.";

describe("the conversation document's reveal", () => {
  beforeEach(() => {
    // jsdom has no scrolling; the reveal probes the member, and the case asserts
    // through this stub that the pane was actually moved to the turn.
    Element.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("pages the feed to the pointer, marks the turn and takes the focus, once", async () => {
    render(
      <WrappedPage
        frames={[
          { messageIds: ["message-9"], hasMore: true },
          { messageIds: ["message-9", MESSAGE_ID], hasMore: true },
        ]}
      />,
    );

    deliver(pointer());

    const turn = await screen
      .findByText(`body of ${MESSAGE_ID}`)
      .then((node) => node.closest("[data-block-id]"));

    expect(turn).not.toBeNull();
    expect(turn?.getAttribute("data-message-reveal")).toBe("true");
    expect(document.activeElement).toBe(turn);
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledTimes(1);

    // The same pointer delivered again is spent: the reader was already moved, and a
    // redelivery must not move them a second time.
    deliver(pointer());

    expect(Element.prototype.scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it("ignores a pointer addressed to another conversation", async () => {
    render(<WrappedPage frames={[{ messageIds: [MESSAGE_ID] }]} />);

    deliver(FOREIGN_POINTER);

    await Promise.resolve();

    const turn = await screen.findByText(`body of ${MESSAGE_ID}`);

    expect(turn.getAttribute("data-message-reveal")).toBeNull();
    expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled();
  });

  it("says the message is gone when the feed reaches the real end", async () => {
    render(<WrappedPage frames={[{ messageIds: ["message-9"] }]} />);

    deliver(pointer());

    expect(await screen.findByText(EVICTED_SENTENCE)).toBeTruthy();
    expect(screen.queryByText(`body of ${MESSAGE_ID}`)).toBeNull();
  });

  it("draws the read's own reason when the feed failed", async () => {
    render(
      <WrappedPage frames={[{ messageIds: [], status: "error", error: "the engine is busy" }]} />,
    );

    deliver(pointer());

    expect(await screen.findByText("the engine is busy")).toBeTruthy();
  });

  it("does not claim a pointer for a document that names no pair", async () => {
    render(<WrappedPage frames={[{ messageIds: ["message-9"], hasMore: true }]} params={{}} />);

    deliver(pointer());

    await Promise.resolve();

    // A tab that follows the window names no pair, so it cannot tell another
    // conversation's pointer from its own and accepts none.
    expect(screen.queryByText(EVICTED_SENTENCE)).toBeNull();
    expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled();
  });
});

describe("reading the pair a document was opened for", () => {
  it("takes both ids when the params name them", () => {
    expect(revealPairOf({ ...PAIR })).toEqual(PAIR);
  });

  it("answers no pair when either id is missing or blank", () => {
    expect(revealPairOf({ agentId: PAIR.agentId })).toBeNull();
    expect(revealPairOf({ conversationId: PAIR.conversationId })).toBeNull();
    expect(revealPairOf({ agentId: "", conversationId: PAIR.conversationId })).toBeNull();
  });
});
