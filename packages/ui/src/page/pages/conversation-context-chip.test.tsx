/**
 * The conversation page's context chip.
 *
 * The chip has two homes and these cases pin both: the shared `classic`
 * presentation keeps it in the title band's toolbar exactly where it has always
 * been, and the desktop presentation moves it under the composer it describes.
 * The editor panel mounts the shared page without naming a presentation, so the
 * classic cases are also the proof that the editor's path is unchanged.
 *
 * The absent case is the one worth pinning in each home -- a footer row around
 * nothing is why the page skips the row instead of drawing an empty one, and the
 * classic title band must not grow an empty toolbar.
 */

// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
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

import { conversationPage, type ConversationPageProps } from "./conversation.js";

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
 * `presentation` is omitted by default on purpose: the tests that call it that
 * way are asserting the default the editor panel gets.
 *
 * @param contextView the reading the host pushed, when it has one
 * @param openPage the host's page verb, when a test needs to record it
 * @param presentation the presentation to mount, or `undefined` for the default
 * @param params the instance's own params, when a case pins a conversation or an agent
 * @returns the page props
 */
function pageProps(
  contextView?: ContextPageView | null,
  openPage: PageProps["openPage"] = () => "next",
  presentation?: "classic" | "desktop",
  params: Record<string, unknown> = {},
): ConversationPageProps {
  return {
    instanceId: "conversation-1",
    params,
    active: true,
    visible: true,
    setTitle: () => undefined,
    setBadge: () => undefined,
    openPage,
    close: () => undefined,
    ...(contextView === undefined ? {} : { contextView }),
    ...(presentation === undefined ? {} : { presentation }),
  };
}

/**
 * Mount the page under the providers it reads.
 *
 * @param props the page props, including the presentation to mount
 * @param windowAgentId the agent the window's transport names, when a case needs one
 * @returns the render result
 */
function renderPage(props: ConversationPageProps, windowAgentId?: string) {
  const transport: ConversationTransport = {
    ...UNAVAILABLE_TRANSPORT,
    conversationId: "conv-1",
    ...(windowAgentId === undefined ? {} : { agentId: windowAgentId }),
  };
  // The registry's component type is the open page contract; the page's own
  // props include the presentation these cases drive.
  const Component = conversationPage.component as unknown as (
    pageProps: ConversationPageProps,
  ) => ReactElement;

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

describe("the context chip in the shared classic presentation", () => {
  it("draws the reading in the title band and nowhere else", () => {
    const { container } = renderPage(pageProps(reading()));
    const toolbar = container.querySelector(".hz-surface__toolbar");

    expect(toolbar).not.toBeNull();
    expect(toolbar?.querySelector(".ui-context-chip")?.textContent).toBe("84k/128k(65.6%)");
    // Classic has no second carrier: the footer row the desktop presentation
    // grows must not appear, and the title band itself stays.
    expect(container.querySelector("[data-testid='conversation-context']")).toBeNull();
    expect(container.querySelector(".hz-surface__title")?.textContent).toBe("Conversation");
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

    expect(
      screen.queryByRole("button", { name: new RegExp(en["a11y.contextChip.open"]) }),
    ).toBeNull();
    expect(container.querySelector(".ui-context-chip")?.textContent).toBe("84k/128k(65.6%)");
  });
});

describe("the context chip in the desktop presentation", () => {
  it("draws the reading under the composer it describes", () => {
    const { container } = renderPage(pageProps(reading(), undefined, "desktop"));
    const footer = container.querySelector("footer.hz-surface__footer");
    const chip = screen.getByTestId("context-chip");
    const input = screen.getByTestId("composer-input");

    expect(footer).not.toBeNull();
    expect(footer?.contains(chip) ?? false).toBe(true);
    expect(chip.textContent).toBe("84k/128k(65.6%)");
    // The figure describes the window the box is about to spend, so it comes
    // after the box in document order rather than in a title band above the
    // history -- and the desktop presentation has no title band left.
    expect(input.compareDocumentPosition(chip) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(container.querySelector(".hz-surface__title")).toBeNull();
    expect(container.querySelector(".hz-surface__toolbar")).toBeNull();
  });

  it("draws no context row when the host has no reading", () => {
    const { container } = renderPage(pageProps(undefined, undefined, "desktop"));

    expect(container.querySelector(".ui-context-chip")).toBeNull();
    expect(container.querySelector("[data-testid='conversation-context']")).toBeNull();
  });

  it("draws no context row for a reading with nothing reported", () => {
    const { container } = renderPage(
      pageProps({ ...reading(), tokens: null }, undefined, "desktop"),
    );

    expect(container.querySelector(".ui-context-chip")).toBeNull();
    expect(container.querySelector("[data-testid='conversation-context']")).toBeNull();
    expect(screen.queryByTestId("conversation-scroller")).toBeTruthy();
  });

  it("opens the context page for this conversation when the chip is pressed", async () => {
    const user = userEvent.setup();
    const openPage = vi.fn(pageProps().openPage);

    renderPage(pageProps(reading(), openPage, "desktop"));

    const chip = screen.getByRole("button", { name: new RegExp(en["a11y.contextChip.open"]) });

    await user.click(chip);

    expect(openPage).toHaveBeenCalledWith("context", { conversationId: "conv-1" });
  });
});

describe("the pair the chip hands the context page", () => {
  /**
   * The window shows agent A's `default`. A pane pinned to either agent's
   * `default` asks for that pane's pair: the two share the id `default`, so the
   * owner is the half that tells the two context pages apart.
   *
   * @param agentId the agent the pane is pinned to
   * @returns the params the chip opened the page with
   */
  async function openedForPanePinnedTo(agentId: string): Promise<unknown> {
    const user = userEvent.setup();
    const openPage = vi.fn(pageProps().openPage);

    renderPage(
      pageProps(reading(), openPage, "desktop", { agentId, conversationId: "default" }),
      "agent-a",
    );

    await user.click(screen.getByRole("button", { name: new RegExp(en["a11y.contextChip.open"]) }));

    return openPage.mock.calls[0];
  }

  it("opens agent A's default with agent A's pair", async () => {
    expect(await openedForPanePinnedTo("agent-a")).toEqual([
      "context",
      { agentId: "agent-a", conversationId: "default" },
    ]);
  });

  it("opens agent B's default with agent B's pair, not the window agent's", async () => {
    expect(await openedForPanePinnedTo("agent-b")).toEqual([
      "context",
      { agentId: "agent-b", conversationId: "default" },
    ]);
  });

  it("names no agent for a pinned conversation whose agent the page does not know", async () => {
    const user = userEvent.setup();
    const openPage = vi.fn(pageProps().openPage);

    // A tab written before the pair existed carries only the id. The window's
    // agent is not this tab's answer: attributing it would be a guess.
    renderPage(pageProps(reading(), openPage, "desktop", { conversationId: "conv-7" }), "agent-a");

    await user.click(screen.getByRole("button", { name: new RegExp(en["a11y.contextChip.open"]) }));

    expect(openPage).toHaveBeenCalledWith("context", { conversationId: "conv-7" });
  });

  it("carries the window's pair when the pane follows the window", async () => {
    const user = userEvent.setup();
    const openPage = vi.fn(pageProps().openPage);

    renderPage(pageProps(reading(), openPage, "desktop"), "agent-a");

    await user.click(screen.getByRole("button", { name: new RegExp(en["a11y.contextChip.open"]) }));

    expect(openPage).toHaveBeenCalledWith("context", {
      agentId: "agent-a",
      conversationId: "conv-1",
    });
  });
});
