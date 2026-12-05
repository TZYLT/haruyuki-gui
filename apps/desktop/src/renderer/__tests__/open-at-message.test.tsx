// @vitest-environment jsdom
/**
 * Opening a search result at the message it names.
 *
 * Two halves are pinned here, because the behaviour spans two surfaces:
 *
 * 1. **The opener.** Given a triple, it reads the conversation's existing
 *    message pages before it opens anything. A message in the newest page opens
 *    after one read; a message further back opens after the walk reaches it; the
 *    engine's real end reports the message as gone instead of opening a pane
 *    that cannot show it; and an answer that arrives after the pane moved is
 *    dropped rather than moving the reader.
 * 2. **The reveal.** Inside the conversation page it asks the pane's own feed for
 *    older pages until the anchor is drawn, then marks and focuses that message's
 *    turn. A feed that ends without the anchor, or fails, says so. A request
 *    addressed to another pane is never claimed.
 *
 * The focus assertion is deliberate: deleting the mark or the focus call turns
 * the first reveal case red, which is what makes this file evidence for "the
 * message is focused" rather than for "the message was looked up".
 */

import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useCallback, useState, type ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Block, TextBlock } from "@haruyuki/protocol";
import {
  ConversationFeedProvider,
  type ConversationFeedStatus,
  type ConversationFeedValue,
} from "@haruyuki/ui";

import {
  ConversationMessageReveal,
  dropMessageAnchor,
  holdMessageAnchor,
  messageAnchorSnapshot,
  openAtMessage,
  type MessageAnchor,
  type OpenAtMessagePorts,
} from "../open-at-message.js";
import { workspaceAgentLayoutFence } from "../stores.js";

/* ------------------------------------------------------------------------- */
/* Fixtures                                                                  */
/* ------------------------------------------------------------------------- */

/** The pair every case opens. */
const TARGET = { agentId: "agent-a", conversationId: "conversation-1" } as const;

/** One message the search engine found. */
const ANCHOR: MessageAnchor = { ...TARGET, messageId: "message-anchor" };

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

/** One page of blocks, oldest first. */
function pageOf(messageIds: readonly string[]): readonly Block[] {
  return messageIds.map(textBlock);
}

/* ------------------------------------------------------------------------- */
/* 1. The opener                                                             */
/* ------------------------------------------------------------------------- */

/** A page the fake reader answers. */
interface FakePage {
  readonly messageIds: readonly string[];
  readonly hasMore: boolean;
  readonly cursor: string | null;
  readonly error?: string | null;
}

/**
 * Build the opener's ports over a scripted reader.
 *
 * @param pages the pages the reader answers, in the order it is asked
 * @param overrides the facts a case varies
 * @returns the ports and the spies they were built from
 */
function portsOf(pages: readonly FakePage[], overrides: Partial<OpenAtMessagePorts> = {}) {
  const asked: (string | null)[] = [];
  let at = 0;

  const readPage = vi.fn(
    async (
      _target: { readonly agentId: string; readonly conversationId: string },
      before: string | null,
    ) => {
      asked.push(before);
      const page = pages[Math.min(at, pages.length - 1)];

      at += 1;

      return {
        blocks: pageOf(page?.messageIds ?? []),
        hasMore: page?.hasMore ?? false,
        cursor: page?.cursor ?? null,
        error: page?.error ?? null,
      };
    },
  );

  const openConversation = vi.fn(() => "conversation-page-2");
  const holdAnchor = vi.fn();

  return {
    asked,
    readPage,
    openConversation,
    holdAnchor,
    ports: {
      readPage,
      openConversation,
      holdAnchor,
      generation: () => 1,
      isCurrent: () => true,
      ...overrides,
    } satisfies OpenAtMessagePorts,
  };
}

describe("openAtMessage", () => {
  it("opens the conversation when the newest page already holds the message", async () => {
    const rig = portsOf([
      { messageIds: ["message-new", ANCHOR.messageId], hasMore: true, cursor: "message-new" },
    ]);

    const outcome = await openAtMessage(ANCHOR, rig.ports);

    expect(outcome).toEqual({ status: "opened" });

    // One read from the newest end; the walk stops as soon as the message is found.
    expect(rig.asked).toEqual([null]);
    expect(rig.readPage).toHaveBeenCalledTimes(1);
    expect(rig.readPage).toHaveBeenCalledWith(TARGET, null);

    // The hit's own agent and conversation are what opens, pinned to that pair.
    expect(rig.openConversation).toHaveBeenCalledExactlyOnceWith(TARGET);
    expect(rig.holdAnchor).toHaveBeenCalledExactlyOnceWith({
      ...ANCHOR,
      instanceId: "conversation-page-2",
      generation: 1,
    });
  });

  it("walks the engine's cursor until an old message is found", async () => {
    const rig = portsOf([
      { messageIds: ["message-9", "message-8"], hasMore: true, cursor: "message-9" },
      { messageIds: ["message-7", "message-6"], hasMore: true, cursor: "message-7" },
      { messageIds: [ANCHOR.messageId, "message-2"], hasMore: true, cursor: "message-2" },
    ]);

    const outcome = await openAtMessage(ANCHOR, rig.ports);

    expect(outcome).toEqual({ status: "opened" });
    expect(rig.asked).toEqual([null, "message-9", "message-7"]);
    expect(rig.openConversation).toHaveBeenCalledTimes(1);
  });

  it("reports the message as gone when the conversation ends first", async () => {
    const rig = portsOf([
      { messageIds: ["message-9", "message-8"], hasMore: true, cursor: "message-9" },
      { messageIds: ["message-7"], hasMore: false, cursor: null },
    ]);

    const outcome = await openAtMessage(ANCHOR, rig.ports);

    expect(outcome).toEqual({ status: "missing" });
    expect(rig.openConversation).not.toHaveBeenCalled();
    expect(rig.holdAnchor).not.toHaveBeenCalled();
  });

  it("reports the reader's own reason when a page cannot be read", async () => {
    const rig = portsOf([
      { messageIds: [], hasMore: true, cursor: "message-9", error: "the engine is busy" },
    ]);

    const outcome = await openAtMessage(ANCHOR, rig.ports);

    expect(outcome).toEqual({ status: "unreadable", detail: "the engine is busy" });
    expect(rig.openConversation).not.toHaveBeenCalled();
  });

  it("stops a cursor that does not advance instead of reading forever", async () => {
    const rig = portsOf([
      { messageIds: ["message-9"], hasMore: true, cursor: "message-9" },
      { messageIds: ["message-9"], hasMore: true, cursor: "message-9" },
    ]);

    const outcome = await openAtMessage(ANCHOR, rig.ports);

    expect(outcome).toEqual({ status: "unreadable", detail: null });
    expect(rig.openConversation).not.toHaveBeenCalled();
  });

  it("does not open anything for a pane that moved while the pages were read", async () => {
    let current = true;
    const rig = portsOf(
      [
        { messageIds: ["message-9"], hasMore: true, cursor: "message-9" },
        { messageIds: [ANCHOR.messageId], hasMore: false, cursor: null },
      ],
      {
        isCurrent: () => current,
      },
    );

    current = false;

    const outcome = await openAtMessage(ANCHOR, rig.ports);

    expect(outcome).toEqual({ status: "stale" });
    expect(rig.openConversation).not.toHaveBeenCalled();
    expect(rig.holdAnchor).not.toHaveBeenCalled();
  });
});

/* ------------------------------------------------------------------------- */
/* 2. The reveal                                                             */
/* ------------------------------------------------------------------------- */

/** One frame of the fake pane's feed. */
interface FeedFrame {
  readonly messageIds: readonly string[];
  readonly status?: ConversationFeedStatus;
  readonly hasMore?: boolean;
  readonly error?: string | null;
}

/**
 * A pane feed that answers the next frame every time it is asked for older pages.
 *
 * @param props the frames, the starting frame and the subtree the anchor lives in
 * @returns the provider and the subtree the reveal queries
 */
function RevealHarness(props: {
  readonly frames: readonly FeedFrame[];
  readonly start?: number;
  readonly seenBy: { agentId: string; conversationId: string; instanceId: string };
}): ReactElement {
  const [at, setAt] = useState(props.start ?? 0);
  const frame = props.frames[Math.min(at, props.frames.length - 1)] as FeedFrame;
  const advance = useCallback(() => {
    setAt((current) => current + 1);
  }, []);
  const loadOlder = useCallback(async (): Promise<void> => {
    advance();
  }, [advance]);
  const value: ConversationFeedValue = {
    status: frame.status ?? "ready",
    blocks: pageOf(frame.messageIds),
    hasMore: frame.hasMore ?? false,
    loadOlder,
    reload: async () => undefined,
    error: frame.error ?? null,
  };
  const root = { current: null as HTMLElement | null };

  return (
    <ConversationFeedProvider value={value}>
      <div
        ref={(node) => {
          root.current = node;
        }}
      >
        <div className="hz-reading">
          {value.blocks.map((block) => (
            <div key={block.id} className="hz-reading__turn" data-block-id={block.messageId}>
              {block.type === "text" ? block.text : null}
            </div>
          ))}
        </div>
      </div>
      <ConversationMessageReveal
        instanceId={props.seenBy.instanceId}
        agentId={props.seenBy.agentId}
        conversationId={props.seenBy.conversationId}
        root={root}
      />
    </ConversationFeedProvider>
  );
}

/** The sentence the catalogue owns for an anchor message that left the context. */
const EVICTED_SENTENCE = "The anchor message is no longer in the context.";

/** The activation the reveal is mounted under. */
function liveGeneration(): number {
  return workspaceAgentLayoutFence().generation;
}

/** Drop whatever request a previous case left waiting, so cases cannot leak. */
function clearRequest(): void {
  const pending = messageAnchorSnapshot();

  if (pending !== null) dropMessageAnchor(pending.requestId);
}

describe("ConversationMessageReveal", () => {
  beforeEach(() => {
    clearRequest();
    // jsdom has no scrolling; the reveal probes the member, and the case asserts
    // through this stub that the pane was actually moved to the turn.
    Element.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    clearRequest();
    vi.restoreAllMocks();
  });

  it("pages the pane's feed to the anchor, marks the turn and takes the focus", async () => {
    const request = holdMessageAnchor({
      ...ANCHOR,
      instanceId: "conversation-page-2",
      generation: liveGeneration(),
    });

    expect(messageAnchorSnapshot()).toEqual(request);

    render(
      <RevealHarness
        frames={[
          { messageIds: ["message-9", "message-8"], hasMore: true },
          { messageIds: ["message-9", "message-8", ANCHOR.messageId], hasMore: true },
        ]}
        seenBy={{ ...TARGET, instanceId: "conversation-page-2" }}
      />,
    );

    const turn = await screen
      .findByText("body of message-anchor")
      .then((node) => node.closest(".hz-reading__turn"));

    expect(turn).not.toBeNull();
    expect(turn?.getAttribute("data-message-reveal")).toBe("true");
    expect(document.activeElement).toBe(turn);
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();

    // The request was claimed: a later mount cannot replay it.
    expect(messageAnchorSnapshot()).toBeNull();
  });

  it("says the message is gone when the feed reaches the real end", async () => {
    holdMessageAnchor({
      ...ANCHOR,
      instanceId: "conversation-page-2",
      generation: liveGeneration(),
    });

    render(
      <RevealHarness
        frames={[{ messageIds: ["message-9"], hasMore: false }]}
        seenBy={{ ...TARGET, instanceId: "conversation-page-2" }}
      />,
    );

    expect(await screen.findByText(EVICTED_SENTENCE)).toBeTruthy();
    expect(screen.queryByText("body of message-anchor")).toBeNull();
  });

  it("draws the read's own reason when the feed failed", async () => {
    holdMessageAnchor({
      ...ANCHOR,
      instanceId: "conversation-page-2",
      generation: liveGeneration(),
    });

    render(
      <RevealHarness
        frames={[{ messageIds: [], status: "error", error: "the engine is busy" }]}
        seenBy={{ ...TARGET, instanceId: "conversation-page-2" }}
      />,
    );

    expect(await screen.findByText("the engine is busy")).toBeTruthy();
  });

  it("reports a page read that did not advance instead of paging forever", async () => {
    holdMessageAnchor({
      ...ANCHOR,
      instanceId: "conversation-page-2",
      generation: liveGeneration(),
    });

    render(
      <RevealHarness
        frames={[
          { messageIds: ["message-9"], hasMore: true },
          { messageIds: ["message-9"], hasMore: true },
        ]}
        seenBy={{ ...TARGET, instanceId: "conversation-page-2" }}
      />,
    );

    // The feed still claims an older page after a load that added nothing; that
    // is a failed read, not the end of the conversation, so it is stated as one.
    expect(await screen.findByText("Something went wrong")).toBeTruthy();
    expect(screen.queryByText(EVICTED_SENTENCE)).toBeNull();
  });

  it("asks again when the reader dismisses a read that had not advanced", async () => {
    holdMessageAnchor({
      ...ANCHOR,
      instanceId: "conversation-page-2",
      generation: liveGeneration(),
    });

    render(
      <RevealHarness
        frames={[
          { messageIds: ["message-9"], hasMore: true },
          { messageIds: ["message-9"], hasMore: true },
          { messageIds: ["message-9", ANCHOR.messageId], hasMore: true },
        ]}
        seenBy={{ ...TARGET, instanceId: "conversation-page-2" }}
      />,
    );

    // The stalled read is stated once; dismissing it asks the page again, which
    // is how a read that was still in flight can still land.
    expect(await screen.findByText("Something went wrong")).toBeTruthy();

    await userEvent.setup().click(screen.getByRole("button", { name: "Dismiss alert" }));

    const turn = await screen
      .findByText("body of message-anchor")
      .then((node) => node.closest(".hz-reading__turn"));

    expect(turn?.getAttribute("data-message-reveal")).toBe("true");
  });

  it("does not claim a request addressed to another pane instance", async () => {
    const request = holdMessageAnchor({
      ...ANCHOR,
      instanceId: "conversation-page-9",
      generation: liveGeneration(),
    });

    render(
      <RevealHarness
        frames={[{ messageIds: ["message-9"], hasMore: false }]}
        seenBy={{ ...TARGET, instanceId: "conversation-page-2" }}
      />,
    );

    // Nothing was paged, nothing was said, and the request is still waiting for
    // the pane it named.
    await act(async () => Promise.resolve());
    expect(messageAnchorSnapshot()).toEqual(request);
    expect(screen.queryByText(EVICTED_SENTENCE)).toBeNull();
  });

  it("drops a request left over from a workspace activation the reader left", async () => {
    holdMessageAnchor({
      ...ANCHOR,
      instanceId: "conversation-page-2",
      generation: liveGeneration() + 1,
    });

    render(
      <RevealHarness
        frames={[{ messageIds: ["message-9"], hasMore: false }]}
        seenBy={{ ...TARGET, instanceId: "conversation-page-2" }}
      />,
    );

    // The request is spent rather than claimed: a pane of the current activation
    // must not scroll to a message the previous activation asked for.
    await act(async () => Promise.resolve());
    expect(messageAnchorSnapshot()).toBeNull();
    expect(screen.queryByText(EVICTED_SENTENCE)).toBeNull();
  });
});
