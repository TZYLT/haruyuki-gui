// @vitest-environment jsdom
/**
 * The page as a reader uses it: type, send, watch it arrive.
 *
 * The other page test drives the feed's five states. This one drives the live
 * half, because that is what makes the page a conversation rather than a log:
 * the text the reader types, the message that leaves, the blocks that arrive,
 * and the draft that survives both.
 */

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";

import type { Block } from "@haruyuki/protocol";

import {
  ConversationTransportProvider,
  type ConversationTransport,
} from "../conversation-transport.js";
import { ConversationFeedProvider, type ConversationFeedValue } from "../conversation-feed.js";
import { LiveFeedProvider, type LiveFeedReading, type LiveFeedValue } from "../live-feed.js";
import { LocaleProvider } from "../../i18n/index.js";
import type { SendOutcome } from "../use-composer.js";
import { Composer } from "../composer/index.js";
import { createDraftShare, type DraftShare } from "../drafts/index.js";

import { conversationPage } from "./conversation.js";
import { useConversationLive, type ConversationLiveOptions } from "./conversation-live.js";

/** A text block, which is what an answer is made of. */
function text(id: string, messageId: string, body: string): Block {
  return {
    id,
    messageId,
    runId: "run-1",
    role: "assistant",
    type: "text",
    text: body,
    flavor: "markdown",
    status: "complete",
  };
}

/** A feed with no history: the first thing a new conversation looks like. */
function emptyFeed(): ConversationFeedValue {
  return {
    status: "empty",
    blocks: [],
    error: null,
    hasMore: false,
    loadOlder: () => Promise.resolve(),
    reload: async () => undefined,
  } as unknown as ConversationFeedValue;
}

/**
 * A live store holding whatever the case needs.
 *
 * `streaming` defaults to whether any block is actually growing, because a store
 * that reported a turn in flight with nothing arriving would be a state the real
 * one cannot reach -- and a fixture that can reach it makes the page's own
 * transitions untestable.
 */
function liveWith(blocks: readonly Block[], streaming = blocks.length > 0): LiveFeedValue {
  return {
    blocks,
    streaming,
    late: 0,
    apply: (): void => undefined,
    reset: (): void => undefined,
  };
}

/** The shell's four verbs, recording what the page asked for. */
function transport(overrides: Partial<ConversationTransport> = {}): {
  readonly value: ConversationTransport;
  readonly sent: string[];
  readonly draftsWritten: Array<[string, string]>;
} {
  const sent: string[] = [];
  const draftsWritten: Array<[string, string]> = [];

  const value: ConversationTransport = {
    conversationId: "conv-1",
    send: (text: string) => {
      sent.push(text);

      return Promise.resolve<SendOutcome>({ kind: "accepted" });
    },
    stop: (): void => undefined,
    readDraft: () => Promise.resolve("half a sentence"),
    writeDraft: (conversationId, text) => {
      draftsWritten.push([conversationId, text]);

      return Promise.resolve();
    },
    ...overrides,
  };

  return { value, sent, draftsWritten };
}

/** Mount the page inside the three providers it reads. */
function mount(
  options: {
    readonly feed?: ConversationFeedValue;
    readonly live?: LiveFeedValue;
    readonly transport?: ConversationTransport;
  } = {},
): void {
  const Page = conversationPage.component as unknown as (props: {
    readonly instanceId: string;
    readonly params: Readonly<Record<string, never>>;
    readonly active: boolean;
    readonly visible: boolean;
    readonly setTitle: (title: string) => void;
    readonly setBadge: (count: number) => void;
    readonly openPage: (pageId: string) => string;
    readonly close: () => void;
  }) => ReactElement;

  render(
    <LocaleProvider locale="zh-CN">
      <ConversationFeedProvider value={options.feed ?? emptyFeed()}>
        <LiveFeedProvider value={options.live ?? liveWith([])}>
          <ConversationTransportProvider value={options.transport ?? transport().value}>
            <Page
              instanceId="test"
              params={{}}
              active
              visible
              setTitle={() => undefined}
              setBadge={() => undefined}
              openPage={() => ""}
              close={() => undefined}
            />
          </ConversationTransportProvider>
        </LiveFeedProvider>
      </ConversationFeedProvider>
    </LocaleProvider>,
  );
}

describe("the conversation page's live half", () => {
  it("draws a turn that is arriving before its history exists", async () => {
    // A conversation created by the send itself has no stored history yet, so the
    // feed is `empty` while the answer streams in. Gating the live blocks on the
    // history left the page saying "no conversation yet" over a finished answer.
    mount({ feed: emptyFeed(), live: liveWith([text("b-1", "m-1", "an answer")]) });

    await waitFor(() => {
      expect(screen.getByText("an answer")).toBeTruthy();
    });
  });

  it("still says the conversation is empty when nothing is arriving", async () => {
    mount({ feed: emptyFeed(), live: liveWith([]) });

    await waitFor(() => {
      expect(screen.queryByText("an answer")).toBeNull();
    });
  });

  it("shows the draft the conversation already had", async () => {
    mount();

    await waitFor(() => {
      expect((screen.getByTestId("composer-input") as HTMLTextAreaElement).value).toBe(
        "half a sentence",
      );
    });
  });

  it("writes the cleared draft at once, not on the typing debounce", async () => {
    const shell: ReturnType<typeof transport> & { readonly written: [string, string][] } = (() => {
      const built = transport();

      return { ...built, written: built.draftsWritten };
    })();

    mount({ transport: shell.value });

    await waitFor(() => {
      expect((screen.getByTestId("composer-input") as HTMLTextAreaElement).value).toBe(
        "half a sentence",
      );
    });

    const input = screen.getByTestId("composer-input") as HTMLTextAreaElement;

    act(() => {
      input.dispatchEvent(new Event("focus", { bubbles: true }));
    });

    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;

      setter?.call(input, "写三句话");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });

    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });

    // The clear reaches the store inside the send, without waiting out the typing
    // debounce. A reader who sends and closes the window at once must not be
    // handed the sent sentence back on the next launch.
    expect(shell.written).toContainEqual(["conv-1", ""]);
  });

  it("sends what the reader typed and clears the box", async () => {
    const shell = transport();

    mount({ transport: shell.value });

    await waitFor(() => {
      expect((screen.getByTestId("composer-input") as HTMLTextAreaElement).value).toBe(
        "half a sentence",
      );
    });

    const input = screen.getByTestId("composer-input") as HTMLTextAreaElement;

    // Replace the stored draft with what the test wants to send, the way typing
    // would: the value is controlled, so a plain assignment would not reach it.
    act(() => {
      input.dispatchEvent(new Event("focus", { bubbles: true }));
    });

    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;

      setter?.call(input, "写三句话");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });

    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });

    expect(shell.sent).toEqual(["写三句话"]);

    // Cleared only after the message left: a failure has to keep the text.
    await waitFor(() => {
      expect((screen.getByTestId("composer-input") as HTMLTextAreaElement).value).toBe("");
    });
  });

  it("keeps the composer out of the scrolling body", () => {
    mount();

    const scroller = screen.getByTestId("conversation-scroller");
    const input = screen.getByTestId("composer-input");

    // The composer has to survive a long conversation. Inside the scrolling box it
    // is pushed below the fold by the very content it exists to comment on, which
    // is how this page once shipped a conversation nobody could type into.
    expect(scroller.contains(input)).toBe(false);
  });

  it("draws the arriving answer under the history", () => {
    mount({
      feed: {
        ...emptyFeed(),
        status: "ready",
        blocks: [text("b-1", "m-old", "the earlier turn")],
      } as unknown as ConversationFeedValue,
      live: liveWith([text("b-2", "m-new", "the answer arriving")]),
    });

    const drawn = screen.getAllByTestId("message-block-text").map((node) => node.textContent ?? "");

    expect(drawn).toEqual(["the earlier turn", "the answer arriving"]);
  });

  it("offers stop only while a turn is actually arriving", async () => {
    const Page = conversationPage.component as unknown as () => ReactElement;

    function mountWith(live: LiveFeedValue): void {
      render(
        <LocaleProvider locale="zh-CN">
          <ConversationFeedProvider value={emptyFeed()}>
            <LiveFeedProvider value={live}>
              <ConversationTransportProvider value={transport().value}>
                <Page />
              </ConversationTransportProvider>
            </LiveFeedProvider>
          </ConversationFeedProvider>
        </LocaleProvider>,
      );
    }

    // Nothing arriving: there is no turn to stop, and a stop button over an idle
    // box offers to interrupt nothing.
    mountWith(liveWith([]));

    expect(screen.queryByTestId("composer-stop")).toBeNull();
    expect(screen.getByTestId("composer-send")).toBeTruthy();
  });

  it("turns the send button into a stop button when the answer starts", async () => {
    const Page = conversationPage.component as unknown as () => ReactElement;

    const { rerender } = render(
      <LocaleProvider locale="zh-CN">
        <ConversationFeedProvider value={emptyFeed()}>
          <LiveFeedProvider value={liveWith([])}>
            <ConversationTransportProvider value={transport().value}>
              <Page />
            </ConversationTransportProvider>
          </LiveFeedProvider>
        </ConversationFeedProvider>
      </LocaleProvider>,
    );

    expect(screen.queryByTestId("composer-stop")).toBeNull();

    // The engine started: a block is growing. The page learns that from the frames
    // alone -- no send callback reports it -- which is why this is a rerender with
    // a growing block rather than a call into the composer.
    rerender(
      <LocaleProvider locale="zh-CN">
        <ConversationFeedProvider value={emptyFeed()}>
          <LiveFeedProvider value={liveWith([text("b-1", "m-1", "an answer")])}>
            <ConversationTransportProvider value={transport().value}>
              <Page />
            </ConversationTransportProvider>
          </LiveFeedProvider>
        </ConversationFeedProvider>
      </LocaleProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("composer-stop")).toBeTruthy();
    });
  });

  it("keeps the reader's own text when the send failed", async () => {
    const shell = transport({
      send: () => Promise.resolve<SendOutcome>({ kind: "failed", reason: "the channel closed" }),
    });

    mount({ transport: shell.value });

    // No draft to start from: the box begins empty and the test types into it.
    const input = screen.getByTestId("composer-input") as HTMLTextAreaElement;

    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;

      setter?.call(input, "please retry");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });

    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });

    await waitFor(() => {
      expect(screen.getByTestId("composer-hint").textContent).toContain("the channel closed");
    });

    // The one thing a reader cannot retype from memory.
    expect((screen.getByTestId("composer-input") as HTMLTextAreaElement).value).toBe(
      "please retry",
    );
  });
});

/**
 * The live half with a real composer: the page's composer wiring, without the
 * page.
 *
 * The page does not inject the two compaction seams yet -- that is a separate
 * wiring change -- so driving them through `conversationPage.component` is
 * impossible without editing the page. This harness calls the same hook and draws
 * the same `Composer` with the same props the page passes, which is what makes the
 * readOnly and Enter assertions below about the real components rather than a
 * mock.
 */
function LiveHarness(props: { readonly options: ConversationLiveOptions }): ReactElement {
  const live = useConversationLive(props.options, []);

  return (
    <Composer
      value={live.draft}
      onChange={live.setDraft}
      onSend={live.submit}
      onStop={live.composer.stop}
      state={live.composer.state}
      locked={live.locked}
    />
  );
}

/**
 * Mount the live half with a seeded draft and the given compaction seams.
 *
 * @param initialText what the box holds before the first keystroke
 * @param settings whether the command is wired, and whether a compaction is busy
 * @returns the send log, the draft writes and the command spy
 */
function mountLive(
  initialText: string,
  settings: {
    readonly compactionBusy?: boolean;
    readonly wired?: boolean;
  } = {},
): {
  readonly sent: string[];
  readonly written: Array<[string, string]>;
  readonly compaction: ReturnType<typeof vi.fn>;
  readonly share: DraftShare;
} {
  const sent: string[] = [];
  const written: Array<[string, string]> = [];
  const compaction = vi.fn();
  const share = createDraftShare();

  share.set("conv-1", initialText);

  const options: ConversationLiveOptions = {
    conversationId: "conv-1",
    send: (text: string) => {
      sent.push(text);

      return Promise.resolve<SendOutcome>({ kind: "accepted" });
    },
    stop: (): void => undefined,
    readDraft: () => Promise.resolve(null),
    writeDraft: (conversationId, text) => {
      written.push([conversationId, text]);

      return Promise.resolve();
    },
    drafts: share,
    ...(settings.wired === false ? {} : { onCompaction: compaction }),
    ...(settings.compactionBusy === true ? { compactionBusy: true } : {}),
  };

  render(
    <LocaleProvider locale="zh-CN">
      <LiveFeedProvider value={liveWith([])}>
        <LiveHarness options={options} />
      </LiveFeedProvider>
    </LocaleProvider>,
  );

  return { sent, written, compaction, share };
}

describe("the compaction entry", () => {
  it("runs the command instead of sending it, and clears the box once", async () => {
    const harness = mountLive("/compact");

    act(() => {
      screen.getByTestId("composer-send").click();
    });

    expect(harness.compaction).toHaveBeenCalledTimes(1);
    expect(harness.sent).toEqual([]);
    expect(harness.written).toContainEqual(["conv-1", ""]);

    await waitFor(() => {
      expect((screen.getByTestId("composer-input") as HTMLTextAreaElement).value).toBe("");
    });

    // An empty box cannot fire the command again: the clear is what makes a second
    // Enter a no-op instead of a second prepare.
    act(() => {
      screen.getByTestId("composer-send").click();
    });

    expect(harness.compaction).toHaveBeenCalledTimes(1);
  });

  it.each(["/compact 3", "/compact --force", "/COMPACT", "/compactx", "/help"])(
    "sends %s as an ordinary message",
    (text) => {
      const harness = mountLive(text);

      act(() => {
        screen.getByTestId("composer-send").click();
      });

      expect(harness.sent).toEqual([text]);
      expect(harness.compaction).not.toHaveBeenCalled();
    },
  );

  it("sends nothing when the entry is not wired, and keeps the draft", () => {
    const harness = mountLive("/compact", { wired: false });

    act(() => {
      screen.getByTestId("composer-send").click();
    });

    expect(harness.compaction).not.toHaveBeenCalled();
    expect(harness.sent).toEqual([]);
    expect((screen.getByTestId("composer-input") as HTMLTextAreaElement).value).toBe("/compact");
  });

  it("is read-only while a compaction is in flight, and Enter sends nothing", () => {
    const harness = mountLive("/compact", { compactionBusy: true });
    const input = screen.getByTestId("composer-input") as HTMLTextAreaElement;

    expect(input.readOnly).toBe(true);

    act(() => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });

    expect(harness.compaction).not.toHaveBeenCalled();
    expect(harness.sent).toEqual([]);
    expect(input.value).toBe("/compact");
  });
});

/**
 * A live value that keeps one reading per conversation.
 *
 * The shape a shell with buckets supplies: the flat fields answer for whichever
 * conversation the window shows, and `read` answers for the one a page names.
 *
 * @param perConversation the blocks of each conversation
 * @param windowConversation the conversation the flat fields answer for
 * @returns the value a page reads
 */
function bucketed(
  perConversation: Readonly<Record<string, readonly Block[]>>,
  windowConversation: string,
): LiveFeedValue {
  // Cached per conversation, because `useSyncExternalStore` compares by identity:
  // a reading rebuilt on every read would re-render forever. A real store caches
  // for the same reason.
  const readings = new Map<string, LiveFeedReading>();

  const reading = (id: string | null): LiveFeedReading => {
    const key = id ?? "";

    const cached = readings.get(key);

    if (cached !== undefined) return cached;

    const blocks = id === null ? [] : (perConversation[id] ?? []);
    const next: LiveFeedReading = { blocks, streaming: false, late: 0 };

    readings.set(key, next);

    return next;
  };

  return {
    ...reading(windowConversation),
    read: reading,
    subscribe: () => () => undefined,
    apply: (): void => undefined,
    reset: (): void => undefined,
  };
}

/** Render one page's live half over a bucketed store, showing what it read. */
function ReadProbe(props: { readonly conversationId: string | null }): ReactElement {
  const live = useConversationLive(
    {
      conversationId: props.conversationId,
      send: () => Promise.resolve<SendOutcome>({ kind: "accepted" }),
      stop: (): void => undefined,
      readDraft: () => Promise.resolve(null),
      writeDraft: () => Promise.resolve(),
    },
    [],
  );

  return <span data-testid="probe">{live.blocks.map((block) => block.id).join(",")}</span>;
}

describe("the live turn a page reads", () => {
  it("reads the conversation the page draws, not the one the window shows", () => {
    // Two panes: the window shows `conv-a`, this page draws `conv-b`. Reading the
    // flat fields would draw `conv-a`'s streaming turn in the pane that sends to
    // `conv-b` -- the exact mixing a per-conversation model exists to remove.
    render(
      <LocaleProvider locale="zh-CN">
        <LiveFeedProvider
          value={bucketed(
            {
              "conv-a": [text("a-1", "m-a", "A's turn")],
              "conv-b": [text("b-1", "m-b", "B's turn")],
            },
            "conv-a",
          )}
        >
          <ReadProbe conversationId="conv-b" />
        </LiveFeedProvider>
      </LocaleProvider>,
    );

    expect(screen.getByTestId("probe").textContent).toBe("b-1");
  });

  it("still draws the window's turn for a page that names the same conversation", () => {
    // The fallback is the ordinary case, not a degraded one: in a single-pane
    // shell this page's conversation *is* the window's, so the flat fields are
    // the right answer and a page must not go blank for want of a `read`.
    const flat: LiveFeedValue = liveWith([text("a-1", "m-a", "A's turn")]);

    render(
      <LocaleProvider locale="zh-CN">
        <LiveFeedProvider value={flat}>
          <ReadProbe conversationId="conv-a" />
        </LiveFeedProvider>
      </LocaleProvider>,
    );

    expect(screen.getByTestId("probe").textContent).toBe("a-1");
  });
});

describe("the compaction entry on an unbound page", () => {
  it("keeps the word in the box instead of clearing a request it never made", () => {
    // A page with no conversation has nothing to compact: `prepare` returns
    // before it asks the host. Consuming the word anyway destroyed the reader's
    // text and looked like a command that ran.
    const share = createDraftShare();

    share.set("unbound", "/compact");

    function Probe(): ReactElement {
      const live = useConversationLive(
        {
          conversationId: null,
          send: () => Promise.resolve<SendOutcome>({ kind: "accepted" }),
          stop: (): void => undefined,
          readDraft: () => Promise.resolve(null),
          writeDraft: () => Promise.resolve(),
          drafts: share,
          onCompaction: () => undefined,
        },
        [],
      );

      return (
        <Composer
          value={live.draft}
          onChange={live.setDraft}
          onSend={live.submit}
          onStop={live.composer.stop}
          state={live.composer.state}
          locked={live.locked}
        />
      );
    }

    render(
      <LocaleProvider locale="zh-CN">
        <LiveFeedProvider value={liveWith([])}>
          <Probe />
        </LiveFeedProvider>
      </LocaleProvider>,
    );

    // The page keys an unbound draft under its own placeholder, so seed it there
    // through the box the way a reader would.
    const box = screen.getByTestId("composer-input") as HTMLTextAreaElement;

    act(() => {
      fireEvent.change(box, { target: { value: "/compact" } });
    });

    act(() => {
      screen.getByTestId("composer-send").click();
    });

    expect(box.value).toBe("/compact");
  });
});
