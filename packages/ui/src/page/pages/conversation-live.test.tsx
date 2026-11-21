// @vitest-environment jsdom
/**
 * The page as a reader uses it: type, send, watch it arrive.
 *
 * The other page test drives the feed's five states. This one drives the live
 * half, because that is what makes the page a conversation rather than a log:
 * the text the reader types, the message that leaves, the blocks that arrive,
 * and the draft that survives both.
 */

import { act, render, screen, waitFor } from "@testing-library/react";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";

import type { Block } from "@haruyuki/protocol";

import {
  ConversationTransportProvider,
  type ConversationTransport,
} from "../conversation-transport.js";
import { ConversationFeedProvider, type ConversationFeedValue } from "../conversation-feed.js";
import { LiveFeedProvider, type LiveFeedValue } from "../live-feed.js";
import { LocaleProvider } from "../../i18n/index.js";
import type { SendOutcome } from "../use-composer.js";

import { conversationPage } from "./conversation.js";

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
  } as unknown as ConversationFeedValue;
}

/** A live store holding one arriving answer. */
function liveWith(blocks: readonly Block[], streaming = true): LiveFeedValue {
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
  it("shows the draft the conversation already had", async () => {
    mount();

    await waitFor(() => {
      expect((screen.getByTestId("composer-input") as HTMLTextAreaElement).value).toBe(
        "half a sentence",
      );
    });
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
