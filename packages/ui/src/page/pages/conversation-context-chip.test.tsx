/**
 * The conversation page's context chip.
 *
 * The chip only counts as delivered if the title band actually grows one, so
 * these cases mount the page and read the surface's toolbar slot: present and
 * carrying the figure when the host supplied a reading, a button that opens the
 * context page when the host can open one, and absent entirely when it did not.
 * The absent case is the one worth pinning -- an empty toolbar strip is a bordered
 * row around nothing, which is why the slot takes `undefined` rather than a
 * component that renders `null`.
 */

// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { LocaleProvider } from "../../i18n/index.js";
import { en } from "../../i18n/locales/en.js";
import { ConversationFeedProvider, type ConversationFeedValue } from "../conversation-feed.js";
import {
  ConversationTransportProvider,
  UNAVAILABLE_TRANSPORT,
  type ConversationTransport,
} from "../conversation-transport.js";
import type { ContextPageView } from "../context/contract.js";
import type { PageProps } from "../types.js";

import { conversationPage, type ConversationPageParams } from "./conversation.js";

/** A feed with no history, so nothing but the page's own chrome draws. */
const EMPTY_FEED: ConversationFeedValue = {
  status: "empty",
  blocks: [],
  hasMore: false,
  loadOlder: async () => undefined,
  reload: async () => undefined,
  error: null,
};

/**
 * The props a host hands one conversation tab.
 *
 * @param contextView the reading the host pushed, when it has one
 * @param openPage the host's page verb, when a test needs to record it
 * @returns the page props
 */
function pageProps(
  contextView?: ContextPageView | null,
  openPage: PageProps["openPage"] = () => "next",
): PageProps<ConversationPageParams> {
  return {
    instanceId: "conversation-1",
    params: {},
    active: true,
    visible: true,
    setTitle: () => undefined,
    setBadge: () => undefined,
    openPage,
    close: () => undefined,
    ...(contextView === undefined ? {} : { contextView }),
  };
}

/**
 * Mount the page under the providers it reads.
 *
 * @param props the page props, including whether a reading was supplied
 * @returns the render result
 */
function renderPage(props: PageProps<ConversationPageParams>) {
  const transport: ConversationTransport = {
    ...UNAVAILABLE_TRANSPORT,
    conversationId: "conv-1",
  };
  const Component = conversationPage.component;

  return render(
    <LocaleProvider locale="en">
      <ConversationTransportProvider value={transport}>
        <ConversationFeedProvider value={EMPTY_FEED}>
          <Component {...props} />
        </ConversationFeedProvider>
      </ConversationTransportProvider>
    </LocaleProvider>,
  );
}

/** @returns a reading the engine could have reported */
function reading(): ContextPageView {
  return {
    tokens: 84_000,
    limit: 128_000,
    source: "agent-config",
    percentage: 65.625,
    parts: null,
    estimated: false,
  };
}

describe("the conversation page's context chip", () => {
  it("draws the reading in the title band", () => {
    const { container } = renderPage(pageProps(reading()));
    const toolbar = container.querySelector(".hz-surface__toolbar");

    expect(toolbar).not.toBeNull();
    expect(toolbar?.querySelector(".ui-context-chip")?.textContent).toBe("84k/128k(65.6%)");
  });

  it("draws no toolbar row when the host has no reading", () => {
    const { container } = renderPage(pageProps());

    expect(container.querySelector(".hz-surface__toolbar")).toBeNull();
  });

  it("draws no toolbar row for a reading with nothing reported", () => {
    const { container } = renderPage(pageProps({ ...reading(), tokens: null }));

    expect(container.querySelector(".hz-surface__toolbar")).toBeNull();
    expect(screen.queryByTestId("conversation-scroller")).toBeTruthy();
  });

  it("opens the context page for this conversation when the chip is pressed", async () => {
    const user = userEvent.setup();
    const openPage = vi.fn(pageProps().openPage);

    renderPage(pageProps(reading(), openPage));

    // The one control in the title band: a tab stop whose name is the action.
    const chip = screen.getByRole("button", { name: new RegExp(en["a11y.contextChip.open"]) });

    await user.click(chip);

    // The same params shape the `/context` command builds: the conversation, so
    // two panes request two tabs rather than one.
    expect(openPage).toHaveBeenCalledWith("context", { conversationId: "conv-1" });
  });

  it("leaves the chip a figure when the host has no page verb", () => {
    const props = pageProps(reading());

    // A host that cannot open a page must not be given a button that does
    // nothing; the page's guard is what keeps the chip text in that case.
    delete (props as { openPage?: PageProps["openPage"] }).openPage;

    const { container } = renderPage(props);

    expect(screen.queryByRole("button", { name: new RegExp(en["a11y.contextChip.open"]) })).toBeNull();
    expect(container.querySelector(".ui-context-chip")?.textContent).toBe("84k/128k(65.6%)");
  });
});
