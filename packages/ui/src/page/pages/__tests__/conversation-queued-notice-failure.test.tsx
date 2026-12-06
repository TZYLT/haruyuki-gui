// @vitest-environment jsdom
/**
 * The queued notice must be withdrawn by evidence about its own send.
 *
 * The engine acknowledges an accepted message with `queued` even when it starts
 * the turn immediately, so the page says "received, starting this round". That
 * sentence is a claim about one thing: the engine is holding this message in this
 * conversation's queue. So its terminal is the queue's own reading -- the engine
 * reports the entry and then reports the queue empty -- and not any turn-shaped
 * signal, because a failure block cannot be attributed to a turn from here.
 *
 * The cases below are the ones that tell a correlated rule from an uncorrelated
 * one. A late failure from an earlier turn, a failure in a conversation the
 * reader switched to, and a page of older history all arrive as new blocks with
 * no text around them; a rule that cleared on "an error appeared" would withdraw
 * a notice none of them ended, and these cases fail if that rule comes back.
 */

import { act, fireEvent, render, screen } from "@testing-library/react";
import type { Block } from "@haruyuki/protocol";
import { describe, expect, it } from "vitest";

import {
  ConversationTransportProvider,
  type ConversationTransport,
} from "../../conversation-transport.js";
import { ConversationFeedProvider, type ConversationFeedValue } from "../../conversation-feed.js";
import { LiveFeedProvider, type LiveFeedReading, type LiveFeedValue } from "../../live-feed.js";
import { LocaleProvider } from "../../../i18n/index.js";

import { conversationPage, type ConversationPageProps } from "../conversation.js";

/** The page's own root element type. */
type PageComponent = (props: ConversationPageProps) => React.ReactElement;

/** A ready feed with nothing in it. */
const FEED: ConversationFeedValue = {
  status: "ready",
  blocks: [],
  hasMore: false,
  error: null,
  loadOlder: async () => undefined,
  reload: async () => undefined,
};

/** A live store the test can push frames into, as a host's store is written into. */
interface TestLiveFeed extends LiveFeedValue {
  /** Add blocks to the conversation, as one arriving frame would. */
  readonly push: (blocks: readonly Block[]) => void;
}

/** One live store per test, empty until the test pushes a frame. */
function liveStore(): TestLiveFeed {
  let reading: LiveFeedReading = { blocks: [], streaming: false, late: 0 };

  const listeners = new Set<() => void>();

  return {
    get blocks() {
      return reading.blocks;
    },
    get streaming() {
      return reading.streaming;
    },
    get late() {
      return reading.late;
    },
    read: () => reading,
    subscribe(listener) {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    apply: () => undefined,
    reset: () => undefined,
    push(blocks) {
      reading = { blocks, streaming: false, late: 0 };

      for (const listener of [...listeners]) listener();
    },
  };
}

/** The block a failed turn leaves: the engine's own error, with no text before it. */
function errorBlock(id: string, runId: string): Block {
  return {
    id: `${id}:error:0`,
    messageId: id,
    runId,
    role: "assistant",
    type: "error",
    message: "the provider rejected the request",
    errorType: "llm_error",
    detail: null,
  };
}

/**
 * The single block the production content model emits for one `loop_error`.
 *
 * A trace with the real shape, not a hand-built fixture: every field here is what
 * `packages/core/src/content/model.ts` produces for a terminal frame, and the
 * core test beside it ("draws a terminal loop error as the engine's own
 * sentence") pins that this is the value -- `id` `<message>:error:0`, the engine's
 * sentence verbatim, `errorType` from `stop_reason`, and the `system` role the
 * adapter gives a message type it does not attribute to the reader or the agent.
 *
 * The block is written out rather than produced by calling the model because this
 * package may only type-import from `@haruyuki/core`; a value import here would
 * break the boundary gate. So the model half is proven in core and the drawing
 * half below, and neither half stands on a hand-invented shape.
 *
 * @param message the engine's own sentence
 * @param isTerminal whether the turn ended
 * @returns the blocks that model emits: one error block, or none
 */
function loopErrorBlocks(message: string, isTerminal: boolean, id = "m-loop"): readonly Block[] {
  // A non-terminal frame is the engine still trying, and the model makes no block
  // of it at all -- so there is nothing to draw.
  if (!isTerminal) return [];

  return [
    {
      id: `${id}:error:0`,
      messageId: id,
      // The real failing frame names no run: the engine writes `run_id` only when
      // the id is already established, and this one died before it was.
      runId: null,
      role: "system",
      type: "error",
      message,
      errorType: "error",
      detail: null,
      source: "terminal-loop-error",
    },
  ];
}

/** A finished line of prose, for the round that failed after writing. */
function textBlock(id: string, runId: string, text: string): Block {
  return {
    id: `${id}:text:0`,
    messageId: id,
    runId,
    role: "assistant",
    type: "text",
    text,
    flavor: "markdown",
    status: "complete",
  };
}

/** A transport whose send is acknowledged but not yet started. */
function queuedTransport(conversationId: string): ConversationTransport {
  return {
    conversationId,
    send: () => Promise.resolve({ kind: "queued" }),
    stop: () => undefined,
    readDraft: () => Promise.resolve(null),
    writeDraft: () => Promise.resolve(),
  };
}

/** The props every page needs; only `queuedCount` varies across these cases. */
function pageProps(queuedCount: number | undefined): ConversationPageProps {
  return {
    instanceId: "instance-1",
    params: {},
    active: true,
    visible: true,
    setTitle: () => undefined,
    setBadge: () => undefined,
    openPage: () => "next",
    close: () => undefined,
    ...(queuedCount === undefined ? {} : { queuedCount }),
  };
}

/** Render the page against one transport and one live store. */
function draw(
  live: LiveFeedValue,
  conversationId = "conv-1",
  queuedCount: number | undefined = undefined,
): React.ReactElement {
  const Page = conversationPage.component as PageComponent;

  return (
    <LocaleProvider locale="zh-CN">
      <ConversationTransportProvider value={queuedTransport(conversationId)}>
        <ConversationFeedProvider value={FEED}>
          <LiveFeedProvider value={live}>
            <Page {...pageProps(queuedCount)} />
          </LiveFeedProvider>
        </ConversationFeedProvider>
      </ConversationTransportProvider>
    </LocaleProvider>
  );
}

/** Re-render the same tree, as a host pushes a new count to a mounted page. */
function rerender(
  view: ReturnType<typeof render>,
  live: LiveFeedValue,
  conversationId: string,
  queuedCount: number | undefined,
): void {
  const Page = conversationPage.component as PageComponent;

  view.rerender(
    <LocaleProvider locale="zh-CN">
      <ConversationTransportProvider value={queuedTransport(conversationId)}>
        <ConversationFeedProvider value={FEED}>
          <LiveFeedProvider value={live}>
            <Page {...pageProps(queuedCount)} />
          </LiveFeedProvider>
        </ConversationFeedProvider>
      </ConversationTransportProvider>
    </LocaleProvider>,
  );
}

/** Type a message and press send. */
async function sendOneLine(): Promise<void> {
  const box = screen.getByRole("textbox");

  fireEvent.change(box, { target: { value: "你好" } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
  });
}

const SENTENCE = "已收到，正在开始这一轮…";

describe("a terminal loop error reaching the page", () => {
  it("is drawn as the engine's own sentence and withdraws the notice", async () => {
    const live = liveStore();
    const view = render(draw(live, "conv-1", 0));

    await sendOneLine();

    expect(screen.getByText(SENTENCE)).toBeTruthy();

    // The real failing shape: a local environment fault, which the engine
    // reports as a terminal `loop_error` and nothing else.
    const message = "env: failed to run command '.git/hooks/pre-commit': Permission denied";

    act(() => {
      live.push(loopErrorBlocks(message, true));
    });

    // The reader can see why the turn ended, in the engine's own words.
    expect(screen.getByTestId("message-block-error").textContent).toContain(message);
    // And the sentence promising a round is gone: that round has ended.
    expect(screen.queryByText(SENTENCE)).toBeNull();
  });

  it("does not withdraw a notice for a terminal loop error already on the page", async () => {
    const live = liveStore();

    // The page opens on a conversation that already carries an old failure: that
    // error is history, and a notice raised afterwards is not its ending.
    act(() => {
      live.push(loopErrorBlocks("env: failed to run command './old.sh': Permission denied", true));
    });

    const view = render(draw(live, "conv-1", 0));

    await sendOneLine();

    expect(screen.getByText(SENTENCE)).toBeTruthy();

    rerender(view, live, "conv-1", 0);

    // Still there: the old block was seeded as reported before the send happened,
    // so it is never news to this notice.
    expect(screen.getByText(SENTENCE)).toBeTruthy();
  });

  it("does not withdraw a notice for a terminal loop error in another conversation", async () => {
    const live = liveStore();
    const view = render(draw(live, "conv-1", 0));

    await sendOneLine();

    // The reader leaves the conversation the notice is about, and that other
    // conversation's turn ends. This send is still waiting for its own ending.
    rerender(view, live, "conv-2", 0);

    act(() => {
      live.push(
        loopErrorBlocks(
          "env: failed to run command './theirs.sh': Permission denied",
          true,
          "m-theirs",
        ),
      );
    });

    expect(screen.getByText(SENTENCE)).toBeTruthy();
  });

  it("withdraws nothing for an unmarked error block with no run id", async () => {
    const live = liveStore();
    render(draw(live, "conv-1", 0));

    await sendOneLine();

    // An ordinary error that names no run: the marker is the only thing that may
    // make such a block attributable, so an unmarked one is still left alone.
    act(() => {
      live.push([
        {
          id: "m-plain:error:0",
          messageId: "m-plain",
          runId: null,
          role: "system",
          type: "error",
          message: "the provider rejected the request",
          errorType: "error",
          detail: null,
        },
      ]);
    });

    expect(screen.getByTestId("message-block-error")).toBeTruthy();
    expect(screen.getByText(SENTENCE)).toBeTruthy();
  });

  it("is harmless when no notice is showing", async () => {
    const live = liveStore();
    render(draw(live, "conv-1", 0));

    // Nothing was sent, so nothing promised a round. The ending is drawn and
    // there is no notice for it to withdraw; nothing else may change.
    act(() => {
      live.push(loopErrorBlocks("env: failed to run command './x.sh': Permission denied", true));
    });

    expect(screen.getByTestId("message-block-error")).toBeTruthy();
    expect(screen.queryByText(SENTENCE)).toBeNull();
  });

  it("draws no error card for a non-terminal loop error, and clears nothing", async () => {
    const live = liveStore();
    render(draw(live, "conv-1", 0));

    await sendOneLine();

    act(() => {
      live.push(loopErrorBlocks("Provider is not configured: deepseek", false));
    });

    // A recoverable notice is not a card, so it is not evidence that this send's
    // round ended either.
    expect(screen.queryByTestId("message-block-error")).toBeNull();
    expect(screen.getByText(SENTENCE)).toBeTruthy();
  });
});

describe("a queued notice when its turn ends without text", () => {
  it("is shown first, so these cases are not passing for the wrong reason", async () => {
    const view = render(draw(liveStore()));

    await sendOneLine();

    expect(screen.getByText(SENTENCE)).toBeTruthy();

    rerender(view, liveStore(), "conv-1", undefined);
  });

  it("is gone once the engine reports the queue it was about has emptied", async () => {
    const live = liveStore();
    const view = render(draw(live));

    await sendOneLine();

    expect(screen.getByText(SENTENCE)).toBeTruthy();

    // The engine holds the message: the queue reads one. This is the reading
    // that makes the next one evidence rather than an absence.
    rerender(view, live, "conv-1", 1);

    expect(screen.getByText(SENTENCE)).toBeTruthy();

    // The engine is holding nothing for this conversation any more. That is the
    // ending the notice was waiting for, whatever became of the turn.
    rerender(view, live, "conv-1", 0);

    expect(screen.queryByText(SENTENCE)).toBeNull();
  });

  it("survives an error block while the engine reports holding the message", async () => {
    const live = liveStore();
    const view = render(draw(live));

    await sendOneLine();

    // A turn that failed before its first token leaves an error block and no
    // text. The engine says it is still holding this message, so whatever that
    // block belongs to, it is not the turn this send is waiting for.
    rerender(view, live, "conv-1", 1);

    act(() => {
      live.push([errorBlock("letta-msg-1", "local-run-1")]);
    });

    expect(screen.getByText(SENTENCE)).toBeTruthy();
  });

  it("is withdrawn when its own round fails on the provider before any text", async () => {
    const live = liveStore();
    const view = render(draw(live, "conv-1", 0));

    await sendOneLine();

    expect(screen.getByText(SENTENCE)).toBeTruthy();

    // The engine acknowledged this message as queued and never reported holding
    // it: the round started at once. Then the provider refused it, so the turn
    // ended with one error block and no text. The sentence promised a round that
    // is not coming, and the failure is the only thing that says so.
    rerender(view, live, "conv-1", 0);

    act(() => {
      live.push([errorBlock("letta-msg-1", "local-run-1")]);
    });

    expect(screen.queryByText(SENTENCE)).toBeNull();
  });

  it("is not withdrawn by a round that wrote before it failed", async () => {
    const live = liveStore();
    const view = render(draw(live, "conv-1", 0));

    await sendOneLine();

    // The round wrote a line and only then failed. That is not a round that died
    // before its first token, and its ending is not this notice's evidence.
    act(() => {
      live.push([textBlock("letta-msg-1", "local-run-1", "thinking out loud")]);
    });

    act(() => {
      live.push([
        textBlock("letta-msg-1", "local-run-1", "thinking out loud"),
        errorBlock("letta-msg-1", "local-run-1"),
      ]);
    });

    expect(screen.getByText(SENTENCE)).toBeTruthy();
  });

  it("is not withdrawn by a failure in a conversation the reader switched to", async () => {
    const live = liveStore();
    const view = render(draw(live, "conv-1", 0));

    await sendOneLine();

    // The reader leaves the conversation the notice is about. The failure that
    // arrives belongs to the page now on screen, not to this notice's send.
    rerender(view, live, "conv-2", 0);

    act(() => {
      live.push([errorBlock("letta-msg-2", "run-2")]);
    });

    expect(screen.getByText(SENTENCE)).toBeTruthy();
  });

  it("survives an earlier turn's failure arriving late", async () => {
    const live = liveStore();
    const view = render(draw(live));

    await sendOneLine();

    // Turn A was already drawing when this send was made, so its failure is a
    // late frame about a turn that ended before this notice existed. The queue
    // still holds this send's message.
    rerender(view, live, "conv-1", 1);

    act(() => {
      live.push([errorBlock("letta-msg-A", "run-A")]);
    });

    expect(screen.getByText(SENTENCE)).toBeTruthy();

    // The queue emptying afterwards is this send's ending, and it still works.
    rerender(view, live, "conv-1", 0);

    expect(screen.queryByText(SENTENCE)).toBeNull();
  });

  it("is not withdrawn by a count for a conversation the reader switched to", async () => {
    const live = liveStore();
    const view = render(draw(live));

    await sendOneLine();

    expect(screen.getByText(SENTENCE)).toBeTruthy();

    // The queue this notice is about reports holding the message, which is the
    // reading that makes a later zero evidence at all.
    rerender(view, live, "conv-1", 1);

    expect(screen.getByText(SENTENCE)).toBeTruthy();

    // The reader now leaves the conversation the notice is about. The host
    // reports the *other* conversation's queue, and it is empty there. That is
    // an answer about a different page, not this notice's ending.
    rerender(view, live, "conv-2", 0);

    expect(screen.getByText(SENTENCE)).toBeTruthy();
  });

  it("is not withdrawn by a page of older history arriving", async () => {
    const live = liveStore();
    const view = render(draw(live));

    await sendOneLine();

    rerender(view, live, "conv-1", 1);

    // Loading older messages appends blocks from turns that ended long ago. Those
    // include failures, and none of them is this notice's turn.
    act(() => {
      live.push([
        errorBlock("letta-msg-old-1", "run-old-1"),
        errorBlock("letta-msg-old-2", "run-old-2"),
      ]);
    });

    expect(screen.getByText(SENTENCE)).toBeTruthy();
  });

  it("is not withdrawn by a zero that arrives before the queue reports holding it", async () => {
    const live = liveStore();
    const view = render(draw(live, "conv-1", 0));

    await sendOneLine();

    // The host's first answer is the empty queue it read before the engine
    // published this send's entry. That is not a departure, and reading it as one
    // would clear an ordinary notice in the frame it was raised.
    rerender(view, live, "conv-1", 0);

    expect(screen.getByText(SENTENCE)).toBeTruthy();

    rerender(view, live, "conv-1", 1);
    rerender(view, live, "conv-1", 0);

    expect(screen.queryByText(SENTENCE)).toBeNull();
  });
});
