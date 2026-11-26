// @vitest-environment jsdom
/**
 * What a reader is told after pressing send.
 *
 * The engine acknowledges a message it has accepted but not begun yet with
 * `queued`. That is not a failure, so the page must not answer it with "try again
 * later" — the sentence a reader would understand as "your message did not go
 * through". This case presses send on a transport that reports `queued` and reads
 * what the page actually shows.
 */

import { act, fireEvent, render, screen } from "@testing-library/react";
import type { Block } from "@haruyuki/protocol";
import { describe, expect, it } from "vitest";

import {
  ConversationTransportProvider,
  type ConversationTransport,
} from "../conversation-transport.js";
import { ConversationFeedProvider, type ConversationFeedValue } from "../conversation-feed.js";
import { LiveFeedProvider, type LiveFeedValue } from "../live-feed.js";
import { LocaleProvider } from "../../i18n/index.js";

import { conversationPage } from "./conversation.js";

/** The page's own root element type. */
type PageComponent = () => React.ReactElement;

/** A ready feed with nothing in it. */
const FEED: ConversationFeedValue = {
  status: "ready",
  blocks: [],
  hasMore: false,
  error: null,
  loadOlder: async () => undefined,
  reload: async () => undefined,
};

/** A live store with nothing unseen below the fold. */
const LIVE: LiveFeedValue = {
  blocks: [],
  streaming: false,
  late: 0,
  apply: () => undefined,
  reset: () => undefined,
};

/** A transport whose send is acknowledged but not yet started. */
function queuedTransport(): ConversationTransport {
  return {
    conversationId: "conv-1",
    send: () => Promise.resolve({ kind: "queued" }),
    stop: () => undefined,
    readDraft: () => Promise.resolve(null),
    writeDraft: () => Promise.resolve(),
  };
}

/** Render the page against the queued transport. */
function draw(): void {
  const Page = conversationPage.component as PageComponent;

  render(
    <LocaleProvider locale="zh-CN">
      <ConversationTransportProvider value={queuedTransport()}>
        <ConversationFeedProvider value={FEED}>
          <LiveFeedProvider value={LIVE}>
            <Page />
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

describe("a send the engine queued", () => {
  it("does not tell the reader to try again", async () => {
    draw();
    await sendOneLine();

    // "请稍后重试" reads as a failure; nothing failed.
    expect(screen.queryByText("请稍后重试")).toBeNull();
  });

  it("says the message was received and is starting", async () => {
    draw();
    await sendOneLine();

    expect(screen.getByText("已收到，正在开始这一轮…")).toBeTruthy();
  });
});
