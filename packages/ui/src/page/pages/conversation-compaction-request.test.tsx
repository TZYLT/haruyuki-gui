// @vitest-environment jsdom
/**
 * The compaction panel a host opens by asking the conversation page for it.
 *
 * Another page cannot reach this page's compaction store, so it asks through the
 * page params. What this file proves is the seam: the request in the params
 * becomes one engine preview, a re-render does not ask again, and a page whose
 * params carry no request asks for nothing.
 */

import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { CompactionPhase } from "@haruyuki/core/compaction";

import { LocaleProvider } from "../../i18n/index.js";
import { ConversationFeedProvider, UNAVAILABLE_CONVERSATION_FEED } from "../conversation-feed.js";
import {
  ConversationTransportProvider,
  type ConversationTransport,
} from "../conversation-transport.js";
import { conversationPage, type ConversationPageParams } from "./conversation.js";
import type { PageProps } from "../types.js";

/** What one prepare answered. */
const IDLE: CompactionPhase = { kind: "idle" };

/** A transport whose compaction step records what the page asked it. */
function transportWith(
  prepare: (target: { conversationId: string; agentId: string }) => Promise<CompactionPhase>,
): ConversationTransport {
  return {
    conversationId: "conv-1",
    send: () => Promise.resolve({ kind: "accepted" }),
    stop: () => undefined,
    readDraft: () => Promise.resolve(null),
    writeDraft: () => Promise.resolve(),
    compact: {
      prepare,
      commit: () => Promise.resolve(IDLE),
      cancel: () => Promise.resolve(IDLE),
    },
  };
}

/** The page's own props, as the frame hands them over. */
function pageProps(params: Partial<ConversationPageParams>): PageProps<ConversationPageParams> {
  return {
    instanceId: "conversation-1",
    params,
    active: true,
    visible: true,
    setTitle: vi.fn(),
    setBadge: vi.fn(),
    openPage: vi.fn(() => "opened"),
    close: vi.fn(),
  };
}

/** Mount the page the registry draws, over a host that can compact. */
function mount(
  params: Partial<ConversationPageParams>,
  transport: ConversationTransport,
): ReturnType<typeof render> {
  const Page = conversationPage.component;

  return render(
    <LocaleProvider locale="en">
      <ConversationTransportProvider value={transport}>
        <ConversationFeedProvider value={UNAVAILABLE_CONVERSATION_FEED}>
          <Page {...pageProps(params)} />
        </ConversationFeedProvider>
      </ConversationTransportProvider>
    </LocaleProvider>,
  );
}

describe("the compaction request in the page params", () => {
  it("asks the transport for one preview", async () => {
    const prepare = vi.fn(() => Promise.resolve(IDLE));

    mount({ conversationId: "conv-1", compaction: "preview" }, transportWith(prepare));

    await vi.waitFor(() => expect(prepare).toHaveBeenCalledTimes(1));

    // The conversation this page draws, and the empty owner that tells the
    // transport to answer with the window's pair.
    expect(prepare).toHaveBeenCalledWith({ conversationId: "conv-1", agentId: "" });
  });

  it("does not ask again when the page re-renders", async () => {
    const prepare = vi.fn(() => Promise.resolve(IDLE));
    const transport = transportWith(prepare);
    const params: Partial<ConversationPageParams> = {
      conversationId: "conv-1",
      compaction: "preview",
    };

    const { rerender } = mount(params, transport);

    await vi.waitFor(() => expect(prepare).toHaveBeenCalledTimes(1));

    const Page = conversationPage.component;

    rerender(
      <LocaleProvider locale="en">
        <ConversationTransportProvider value={transport}>
          <ConversationFeedProvider value={UNAVAILABLE_CONVERSATION_FEED}>
            <Page {...pageProps(params)} />
          </ConversationFeedProvider>
        </ConversationTransportProvider>
      </LocaleProvider>,
    );

    expect(prepare).toHaveBeenCalledTimes(1);
  });

  it("asks for nothing without the request", async () => {
    const prepare = vi.fn(() => Promise.resolve(IDLE));

    mount({ conversationId: "conv-1" }, transportWith(prepare));

    // A tick, so a request that was going to be made has been.
    await Promise.resolve();

    expect(prepare).not.toHaveBeenCalled();
  });
});
