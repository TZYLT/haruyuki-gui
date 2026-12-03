// @vitest-environment jsdom
/**
 * The conversation page's states.
 *
 * The page is a view over the feed context, so each case mounts it with one feed
 * value and checks the one thing that state exists to show: a skeleton for a
 * wait, the empty component for no history, the error component with the
 * engine's text and a retry, and the block list in reading order. The pending
 * case is here rather than in the host test because the disabled control is the
 * page's own promise -- "one request at a time" -- not the host's.
 */

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import type { Block, TextBlock } from "@haruyuki/protocol";

import { LocaleProvider } from "../../i18n/index.js";
import {
  ConversationTransportProvider,
  UNAVAILABLE_TRANSPORT,
  type ConversationTransport,
} from "../conversation-transport.js";
import { ConversationFeedProvider, type ConversationFeedValue } from "../conversation-feed.js";
import { createDraftShare, DraftShareProvider } from "../drafts/index.js";
import type { PageProps } from "../types.js";

import { conversationPage, type ConversationPageProps } from "./conversation.js";

/** The props every page needs; none of these cases drive a host verb. */
const PAGE_PROPS: PageProps = {
  instanceId: "instance-1",
  params: {},
  active: true,
  visible: true,
  setTitle: () => undefined,
  setBadge: () => undefined,
  openPage: () => "next",
  close: () => undefined,
};

/** One text block, with the fields the renderer reads. */
function textBlock(id: string, text: string, role: "user" | "assistant"): TextBlock {
  return {
    id,
    messageId: `message-${id}`,
    runId: null,
    role,
    type: "text",
    text,
    flavor: "markdown",
    status: "complete",
  };
}

/**
 * Mount the page with one feed value.
 *
 * @param feed the fields this case overrides; the rest are a ready feed
 * @returns the render result
 */
function renderConversation(feed: Partial<ConversationFeedValue> = {}) {
  const value: ConversationFeedValue = {
    status: "ready",
    blocks: [],
    hasMore: false,
    loadOlder: async () => undefined,
    reload: async () => undefined,
    error: null,
    ...feed,
  };

  const Component = conversationPage.component;

  return render(
    <LocaleProvider locale="en">
      <ConversationFeedProvider value={value}>
        <Component {...PAGE_PROPS} />
      </ConversationFeedProvider>
    </LocaleProvider>,
  );
}

describe("the conversation page", () => {
  it("draws skeletons while the first page is loading", () => {
    renderConversation({ status: "loading" });

    // The skeleton's own live region is the announcement; the page must not add
    // a second "loading" sentence beside it.
    expect(screen.getByText("Loading")).toBeDefined();
    expect(screen.queryByTestId("message-block-list")).toBeNull();
  });

  it("draws the empty state when the engine has no history", () => {
    renderConversation({ status: "empty" });

    expect(screen.getByText("No conversation yet")).toBeDefined();
    expect(screen.getByText("Start typing to begin")).toBeDefined();
  });

  it("draws the error state with the engine's text and a retry", () => {
    const loadOlder = vi.fn(async () => undefined);

    renderConversation({ status: "error", error: "Agent agent-x not found", loadOlder });

    expect(screen.getByRole("alert")).toBeDefined();
    expect(screen.getByText("Agent agent-x not found")).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(loadOlder).toHaveBeenCalledTimes(1);
  });

  it("draws the block list in reading order", () => {
    const blocks: readonly Block[] = [
      textBlock("first", "First turn", "user"),
      textBlock("second", "Second turn", "assistant"),
    ];

    renderConversation({ blocks });

    expect(screen.getAllByTestId("message-block-text").map((node) => node.textContent)).toEqual([
      "First turn",
      "Second turn",
    ]);
  });

  it("offers the older page and refuses a second request while it runs", async () => {
    let release: (() => void) | undefined;
    const loadOlder = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );

    renderConversation({
      blocks: [textBlock("first", "First turn", "user")],
      hasMore: true,
      loadOlder,
    });

    const button = screen.getByRole("button", { name: "Load older messages" });

    fireEvent.click(button);
    // The second click lands before React commits the disabled attribute; the
    // page's ref guard is what has to refuse it.
    fireEvent.click(button);

    expect(loadOlder).toHaveBeenCalledTimes(1);
    expect(button.hasAttribute("disabled")).toBe(true);

    await act(async () => {
      release?.();
    });

    await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
  });

  it("keeps the conversation on screen when loading older messages fails", () => {
    // A failure while paging must not take away what the reader was reading; the
    // failure belongs beside the control that asked for more.
    renderConversation({
      status: "error",
      error: "the engine went away",
      blocks: [textBlock("block-1", "Show me the open tasks.", "user")],
      hasMore: true,
    });

    expect(screen.getByText("Show me the open tasks.")).toBeDefined();
    expect(screen.getByText("the engine went away")).toBeDefined();
    expect(screen.getAllByRole("button").length).toBeGreaterThan(0);
  });

  it("shows an unavailable state without a feed rather than crashing", () => {
    const Component = conversationPage.component;

    render(
      <LocaleProvider locale="en">
        <Component {...PAGE_PROPS} />
      </LocaleProvider>,
    );

    expect(screen.getByText("Conversation history is not available")).toBeDefined();
    expect(screen.queryByTestId("message-block-list")).toBeNull();
  });

  it("shows a draft the editor host publishes under the bare conversation id", async () => {
    // The editor's panel opens a conversation from its tree with the agent on
    // the params, but the host keeps one draft file per conversation id and
    // publishes its snapshots by that id alone. The page must read the slot the
    // host writes, or every snapshot is silently ignored and the two panes
    // disagree about what the box holds.
    const share = createDraftShare();
    const transport: ConversationTransport = {
      ...UNAVAILABLE_TRANSPORT,
      conversationId: "conv-1",
      readDraft: () => Promise.resolve<string | null>(null),
    };
    const Component = conversationPage.component as unknown as (
      pageProps: ConversationPageProps,
    ) => ReactElement;
    const feed: ConversationFeedValue = {
      status: "empty",
      blocks: [],
      hasMore: false,
      loadOlder: async () => undefined,
      reload: async () => undefined,
      error: null,
    };

    render(
      <LocaleProvider locale="en">
        <DraftShareProvider share={share}>
          <ConversationTransportProvider value={transport}>
            <ConversationFeedProvider value={feed}>
              <Component
                {...PAGE_PROPS}
                params={{ conversationId: "conv-1", agentId: "agent-ana" }}
              />
            </ConversationFeedProvider>
          </ConversationTransportProvider>
        </DraftShareProvider>
      </LocaleProvider>,
    );

    const box = screen.getByTestId("composer-input") as HTMLTextAreaElement;

    await waitFor(() => expect(box.getAttribute("data-draft-state")).toBe("absent"));

    act(() => {
      share.set("conv-1", "a draft the host restored");
    });

    await waitFor(() => expect(box.value).toBe("a draft the host restored"));
  });
});
