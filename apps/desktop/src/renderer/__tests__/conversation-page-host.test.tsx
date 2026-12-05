// @vitest-environment jsdom
/**
 * The desktop registration of the conversation page.
 *
 * The shared page is the one conversation body now; the desktop's registration
 * in `conversation-page-host.tsx` adds the dock's placement, the scroll memory
 * and the one-shot reveal of a message a search result named. This file checks
 * the facts a static type cannot: the definition keeps the shared identity and
 * placement, mounting it draws the shared body without a visible title band, and
 * that mount is the production call site of the reveal.
 *
 * Why this is not in the shared page's tests
 *   The shared package cannot name the desktop shell. The desktop wrapper is the
 *   host's half of the contract, so its check lives with the host.
 */

import { render, screen } from "@testing-library/react";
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
import { CONVERSATION_FIXTURE } from "@haruyuki/ui/testing";

import { desktopConversationPage } from "../conversation-page-host.js";
import { holdMessageAnchor, messageAnchorSnapshot } from "../open-at-message.js";
import { workspaceAgentLayoutFence } from "../stores.js";

/**
 * A ready feed holding the conversation both shells render.
 *
 * The same fixture drives the shared page's own test and the panel's case, so a
 * desktop assertion and a panel assertion grade one conversation rather than two
 * hand-written descriptions of one.
 */
const FEED: ConversationFeedValue = {
  status: "ready",
  blocks: CONVERSATION_FIXTURE.blocks,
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

  it("mounts the shared body without a visible title band", () => {
    const { container } = mount();

    // The tab already names the page, so the body draws no band; the hidden
    // heading keeps the page's outline.
    expect(container.querySelector(".hz-surface__title")).toBeNull();
    expect(container.querySelector(".hz-surface__toolbar")).toBeNull();
    expect(screen.getByRole("heading", { level: 1, name: "Conversation" })).toBeDefined();

    // The shared reading column is the body the desktop host mounts directly:
    // the page the panel gets is the same DOM, not a desktop copy of it.
    const reading = screen.getByTestId("conversation-reading");

    expect(reading.className).toBe("hz-reading");
    expect(screen.getByTestId("conversation-scroller").tagName).toBe("SECTION");

    // The fixture's turns sit where the shared body puts them, which is what the
    // panel's own case asserts against the same blocks.
    expect(
      document.querySelector('[data-block-id="message-question"]')?.getAttribute("data-align"),
    ).toBe("end");
    expect(
      document.querySelector('[data-block-id="message-answer"]')?.getAttribute("data-align"),
    ).toBe("start");
    expect(
      screen.getByText("One reading column, shared by the desktop dock and the editor panel."),
    ).toBeDefined();

    const card = screen.getByTestId("message-block-tool_call");

    expect(card.getAttribute("data-collapsible")).toBe("true");
    expect(card.querySelector("pre")).toBeNull();
  });

  it("reveals the message a search result handed this pane, and only this pane", () => {
    const COMPONENT = desktopConversationPage.component;
    const request = holdMessageAnchor({
      agentId: "agent-fixture",
      conversationId: "conversation-fixture",
      messageId: "message-question",
      instanceId: "conversation-page-reveal",
      generation: workspaceAgentLayoutFence().generation,
    });

    const view = render(
      <LocaleProvider locale="en">
        <ConversationTransportProvider value={UNAVAILABLE_TRANSPORT}>
          <ConversationFeedProvider value={FEED}>
            <LiveFeedProvider value={LIVE}>
              <COMPONENT
                {...PAGE_PROPS}
                instanceId="conversation-page-reveal"
                params={{ agentId: "agent-fixture", conversationId: "conversation-fixture" }}
              />
            </LiveFeedProvider>
          </ConversationFeedProvider>
        </ConversationTransportProvider>
      </LocaleProvider>,
    );

    const turn = document.querySelector('[data-block-id="message-question"]');

    // The mount is the production call site: a wrapper that stopped mounting the
    // reveal would leave the message unmarked and the request unclaimed.
    expect(turn?.getAttribute("data-message-reveal")).toBe("true");
    expect(document.activeElement).toBe(turn);
    expect(messageAnchorSnapshot()).toBeNull();

    view.unmount();

    // The mark is the pane's, not the document's: closing the pane takes it away.
    expect(turn?.hasAttribute("data-message-reveal")).toBe(false);
    expect(request.requestId).toBeGreaterThan(0);
  });
});
