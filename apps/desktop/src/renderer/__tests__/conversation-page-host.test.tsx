// @vitest-environment jsdom
/**
 * The desktop registration of the conversation page.
 *
 * The shared page defaults to `classic`; the desktop's opt-in is a definition of
 * its own in `conversation-page-host.tsx`, and this file checks the two facts a
 * static type cannot: the definition keeps the shared identity and placement, and
 * mounting it really selects the desktop presentation -- no visible title band,
 * and the reading column carries the marker the desktop-only rules select.
 *
 * Why this is not in the shared page's tests
 *   The shared package cannot name the desktop shell. The desktop wrapper is the
 *   host's half of the contract, so its check lives with the host.
 */

import { render, screen } from "@testing-library/react";
import type { Block } from "@haruyuki/protocol";
import { describe, expect, it } from "vitest";

import {
  ConversationFeedProvider,
  ConversationTransportProvider,
  LiveFeedProvider,
  LocaleProvider,
  UNAVAILABLE_TRANSPORT,
  type ConversationFeedValue,
  type LiveFeedValue,
  type PageProps,
} from "@haruyuki/ui";

import { desktopConversationPage } from "../conversation-page-host.js";

/** One answer, so the reading column is drawn and can be inspected. */
const BLOCK: Block = {
  id: "block-1",
  messageId: "message-1",
  runId: "run-1",
  role: "assistant",
  type: "text",
  text: "an answer",
  flavor: "markdown",
  status: "complete",
};

/** A ready feed holding the one answer. */
const FEED: ConversationFeedValue = {
  status: "ready",
  blocks: [BLOCK],
  hasMore: false,
  loadOlder: async () => undefined,
  reload: async () => undefined,
  error: null,
};

/** A live store with nothing arriving. */
const LIVE: LiveFeedValue = {
  blocks: [],
  streaming: false,
  late: 0,
  apply: () => undefined,
  reset: () => undefined,
};

/** The props the frame hands every page instance. */
const PAGE_PROPS: PageProps = {
  instanceId: "conversation-1",
  params: {},
  active: true,
  visible: true,
  setTitle: () => undefined,
  setBadge: () => undefined,
  openPage: () => "next",
  close: () => undefined,
};

/**
 * Mount the registered component as the frame would.
 *
 * @returns the render result
 */
function mount() {
  const Component = desktopConversationPage.component;

  return render(
    <LocaleProvider locale="en">
      <ConversationTransportProvider value={UNAVAILABLE_TRANSPORT}>
        <ConversationFeedProvider value={FEED}>
          <LiveFeedProvider value={LIVE}>
            <Component {...PAGE_PROPS} />
          </LiveFeedProvider>
        </ConversationFeedProvider>
      </ConversationTransportProvider>
    </LocaleProvider>,
  );
}

describe("the desktop conversation page registration", () => {
  it("keeps the shared page's identity and the dock's placement", () => {
    // The definition spreads the shared one, so a desktop copy that restated the
    // identity would drift. These are the fields the frame reads.
    expect(desktopConversationPage.id).toBe("conversation");
    expect(desktopConversationPage.titleKey).toBe("page.conversation.title");
    expect(desktopConversationPage.allowMultiple).toBe(true);
    expect(desktopConversationPage.zone).toBe("main");
    expect(desktopConversationPage.minWidth).toBe(480);
  });

  it("selects the desktop presentation, not the shared default", () => {
    const { container } = mount();

    // The tab already names the page, so the desktop presentation drops the
    // visible band; the hidden heading keeps the page's outline.
    expect(container.querySelector(".hz-surface__title")).toBeNull();
    expect(container.querySelector(".hz-surface__toolbar")).toBeNull();
    expect(screen.getByRole("heading", { level: 1, name: "Conversation" })).toBeDefined();
    // The marker is what the stylesheet's desktop-only rules select on. A
    // component that mounted the shared default would leave it off.
    expect(screen.getByTestId("conversation-reading").getAttribute("data-presentation")).toBe(
      "desktop",
    );
  });
});
