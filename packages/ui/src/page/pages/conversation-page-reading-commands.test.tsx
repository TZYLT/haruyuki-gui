// @vitest-environment jsdom
/**
 * The reading commands entered through the page's own box.
 *
 * `/context` and `/usage` are local actions: they put a page in front of the
 * reader instead of sending anything. The hook cases prove the grammar; this file
 * proves the page hands the hook the two seams those actions need -- the host's
 * `openPage` and the command copy the live store already resolves -- so a press
 * from the real page opens the page, says nothing and empties the box.
 */

import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { conversationPage } from "./conversation.js";
import { ConversationFeedProvider, type ConversationFeedValue } from "../conversation-feed.js";
import {
  ConversationTransportProvider,
  type ConversationTransport,
} from "../conversation-transport.js";
import { createDraftShare, DraftShareProvider, type DraftShare } from "../drafts/index.js";
import { LiveFeedProvider, type LiveFeedValue } from "../live-feed.js";
import type { PageProps } from "../types.js";
import type { SendOutcome } from "../use-composer.js";
import { LocaleProvider } from "../../i18n/index.js";

/** The conversation every case acts on. */
const CONVERSATION_ID = "conv-1";

/** A feed in the page's ordinary ready state. */
const READY_FEED: ConversationFeedValue = {
  status: "ready",
  blocks: [],
  hasMore: false,
  loadOlder: async () => undefined,
  reload: async () => undefined,
  error: null,
};

/** A live store with no turn in flight. */
const IDLE_LIVE: LiveFeedValue = {
  blocks: [],
  streaming: false,
  late: 0,
  apply: (): void => undefined,
  reset: (): void => undefined,
};

/** What one mounted page offers the cases below. */
interface Mounted {
  /** The store the box writes through, as the shell would hand it over. */
  readonly share: DraftShare;
  /** Every message the page asked the transport to send, in order. */
  readonly sent: string[];
  /** Every `openPage` the host was asked for. */
  readonly openPage: ReturnType<typeof vi.fn>;
}

/**
 * Mount the real page with the box already holding one line.
 *
 * @param typed what the reader has in the box
 * @returns the store and spies the assertions read
 */
function mountPage(typed: string): Mounted {
  const share = createDraftShare();

  share.set(CONVERSATION_ID, typed);

  const sent: string[] = [];
  const openPage = vi.fn(() => "next-instance");

  const transport: ConversationTransport = {
    conversationId: CONVERSATION_ID,
    send: (text: string) => {
      sent.push(text);

      return Promise.resolve<SendOutcome>({ kind: "accepted" });
    },
    stop: (): void => undefined,
    readDraft: () => Promise.resolve(null),
    writeDraft: () => Promise.resolve(),
  };

  const props: PageProps = {
    instanceId: "instance-1",
    params: {},
    active: true,
    visible: true,
    setTitle: () => undefined,
    setBadge: () => undefined,
    openPage,
    close: () => undefined,
  };

  const Page = conversationPage.component;

  render(
    <LocaleProvider locale="en">
      <DraftShareProvider share={share}>
        <ConversationTransportProvider value={transport}>
          <ConversationFeedProvider value={READY_FEED}>
            <LiveFeedProvider value={IDLE_LIVE}>
              <Page {...props} />
            </LiveFeedProvider>
          </ConversationFeedProvider>
        </ConversationTransportProvider>
      </DraftShareProvider>
    </LocaleProvider>,
  );

  return { share, sent, openPage };
}

/** Press the box's send button the way the reader does. */
async function send(): Promise<void> {
  await act(async () => {
    screen.getByTestId("composer-send").click();
  });
}

/** Type one line into the box the way the reader does. */
function type(text: string): void {
  fireEvent.change(screen.getByTestId("composer-input"), { target: { value: text } });
}

describe("the reading commands from the page's box", () => {
  it("opens the context page from /context and leaves no message behind", async () => {
    const harness = mountPage("/context");

    await send();

    // The host's verb is called once, with the destination the command table
    // names for this conversation. A page that never handed the hook its
    // `openPage` would call nothing and keep the word in the box.
    expect(harness.openPage).toHaveBeenCalledTimes(1);
    expect(harness.openPage).toHaveBeenCalledWith("context", { conversationId: CONVERSATION_ID });

    // Nothing was sent, nothing drew, and the command consumed the line it was
    // written on.
    expect(harness.sent).toEqual([]);
    expect(screen.queryAllByTestId("message-block-text")).toHaveLength(0);
    expect(harness.share.get(CONVERSATION_ID)).toBe("");
  });

  it("puts the usage section in view for /usage", async () => {
    const harness = mountPage("/usage");

    await send();

    expect(harness.openPage).toHaveBeenCalledTimes(1);
    expect(harness.openPage).toHaveBeenCalledWith("context", {
      conversationId: CONVERSATION_ID,
      section: "usage",
    });
    expect(harness.sent).toEqual([]);
    expect(screen.queryAllByTestId("message-block-text")).toHaveLength(0);
    expect(harness.share.get(CONVERSATION_ID)).toBe("");
  });

  it("describes every row the menu offers", () => {
    mountPage("");

    // The copy belongs to the command table, not to the page: a row the table
    // added arrives with its sentence, and a page holding its own map would draw
    // `/context` and `/usage` with no subtitle at all.
    type("/c");

    expect(screen.getByText("Open the context and cost page")).toBeDefined();

    type("/u");

    expect(screen.getByText("Open the context and cost page at its usage section")).toBeDefined();
  });
});
