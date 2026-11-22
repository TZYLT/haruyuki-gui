// @vitest-environment jsdom
/**
 * The desktop shell's half of the conversation-history seam.
 *
 * What is checked here is the renderer's side of the bridge: which channel the
 * host asks, what the request carries, how a reply becomes a page, and what the
 * page shows while a request is in flight or after a refusal. The parse itself
 * lives in the main process now, so the recorded wire page is exercised by
 * `main/runtime/__tests__/conversation-history.test.ts`, not here -- driving it
 * from this side would need the value import of `@haruyuki/core` that this host
 * was changed to remove.
 *
 * The bridge is a fake: what is under test is the channel call and the state
 * transitions, not Electron.
 */

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { conversationPage, LocaleProvider } from "@haruyuki/ui";
import type { Block } from "@haruyuki/protocol";

import {
  CONVERSATION_HISTORY_CHANNEL,
  type ConversationHistoryReply,
} from "../../shared/bridge.js";
import {
  ConversationFeedHost,
  readConversationIdentity,
  readHistoryReply,
  type ConversationFeedBridge,
  type ConversationIdentity,
} from "../conversation-feed-host.js";

/** The identity these cases ask about. */
const IDENTITY: ConversationIdentity = { agentId: "agent-1", conversationId: "conversation-1" };

/** The page props; none of these cases drive a host verb. */
const PAGE_PROPS = {
  instanceId: "instance-1",
  params: {},
  active: true,
  visible: true,
  setTitle: () => undefined,
  setBadge: () => undefined,
  openPage: () => "next",
  close: () => undefined,
};

/** One complete user text block, as the main process's parse emits it. */
function textBlock(id: string, text: string): Block {
  return {
    id,
    messageId: id,
    runId: null,
    role: "user",
    type: "text",
    text,
    flavor: "markdown",
    status: "complete",
  };
}

/** One parsed page in the shape the main process replies with. */
function page(
  blocks: readonly Block[],
  cursor: string | null,
  hasMore: boolean,
): ConversationHistoryReply {
  return { blocks, hasMore, cursor, error: null };
}

/** A fake preload that answers every invoke from a list, in order. */
function bridgeAnswering(...replies: readonly unknown[]): ConversationFeedBridge & {
  invoke: ReturnType<typeof vi.fn>;
} {
  let index = 0;

  return {
    invoke: vi.fn(() => {
      const reply = replies[Math.min(index, replies.length - 1)];
      index += 1;
      return Promise.resolve(reply);
    }),
  };
}

/** Mount the page under the host, which is the composition a user sees. */
function renderFeed(
  bridge: ConversationFeedBridge | null,
  identity: ConversationIdentity | null | undefined = IDENTITY,
) {
  const Component = conversationPage.component;

  return render(
    <LocaleProvider locale="en">
      <ConversationFeedHost bridge={bridge} identity={identity}>
        <Component {...PAGE_PROPS} />
      </ConversationFeedHost>
    </LocaleProvider>,
  );
}

describe("readHistoryReply", () => {
  it("accepts a page and refuses a reply that carries none", () => {
    const reply = readHistoryReply(page([textBlock("b1", "Hello")], "b1", true));

    expect(reply).toMatchObject({ hasMore: true, cursor: "b1", error: null });
    expect(reply.blocks).toHaveLength(1);

    // The old wire page is exactly what must not arrive any more: it would mean the
    // parse is back in this process, which is the bundle failure this change fixes.
    expect(readHistoryReply({ messages: [] }).error).not.toBeNull();
    expect(readHistoryReply({ blocks: "none" }).error).not.toBeNull();
  });
});

describe("readConversationIdentity", () => {
  it("accepts a complete pair and refuses half of one", () => {
    expect(readConversationIdentity("?agentId=a&conversationId=c")).toEqual({
      agentId: "a",
      conversationId: "c",
    });
    expect(readConversationIdentity("?agentId=a")).toBeNull();
    expect(readConversationIdentity("")).toBeNull();
  });
});

describe("the desktop conversation feed host", () => {
  it("asks the history channel for the fixed pair", async () => {
    const bridge = bridgeAnswering(page([textBlock("b1", "Hello")], null, false));

    renderFeed(bridge);

    await screen.findByTestId("message-block-list");

    // The page size is not sent: it belongs to the module that reads the engine's
    // answer, so a second copy of it here would be a second page size to keep.
    expect(bridge.invoke.mock.calls[0]?.[0]).toBe(CONVERSATION_HISTORY_CHANNEL);
    expect(bridge.invoke.mock.calls[0]?.[1]).toEqual({
      agentId: "agent-1",
      conversationId: "conversation-1",
    });
  });

  it("offers no history control when the page says hasMore is false", async () => {
    const bridge = bridgeAnswering(page([textBlock("b1", "Hello")], null, false));

    renderFeed(bridge);

    await screen.findByTestId("message-block-list");

    expect(screen.queryByRole("button", { name: "Load older messages" })).toBeNull();
  });

  it("loads the older page with the returned cursor and puts it first", async () => {
    const bridge = bridgeAnswering(
      page([textBlock("m2", "Newer")], "m2", true),
      page([textBlock("m1", "Older")], null, false),
    );

    renderFeed(bridge);

    await waitFor(() =>
      expect(screen.getAllByTestId("message-block-text").map((node) => node.textContent)).toEqual([
        "Newer",
      ]),
    );

    fireEvent.click(screen.getByRole("button", { name: "Load older messages" }));

    await waitFor(() =>
      expect(screen.getAllByTestId("message-block-text").map((node) => node.textContent)).toEqual([
        "Older",
        "Newer",
      ]),
    );

    expect(bridge.invoke.mock.calls[1]?.[1]).toEqual({
      agentId: "agent-1",
      conversationId: "conversation-1",
      before: "m2",
    });
    expect(screen.queryByRole("button", { name: "Load older messages" })).toBeNull();
  });

  it("keeps the loaded page on screen while an older page is in flight", async () => {
    let release: ((reply: unknown) => void) | undefined;
    const invoke = vi
      .fn()
      .mockResolvedValueOnce(page([textBlock("m2", "Newer")], "m2", true))
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            release = resolve;
          }),
      );

    renderFeed({ invoke });

    await screen.findByText("Newer");

    const button = screen.getByRole("button", { name: "Load older messages" });

    fireEvent.click(button);

    await waitFor(() => expect(button.hasAttribute("disabled")).toBe(true));

    // The host must not swap the conversation for skeletons: the control the
    // user pressed would disappear with the content it was loading next to.
    expect(screen.getByText("Newer")).toBeDefined();
    expect(screen.getByTestId("message-block-list")).toBeDefined();

    await act(async () => {
      release?.(page([textBlock("m1", "Older")], null, false));
    });

    expect(await screen.findByText("Older")).toBeDefined();
  });

  it("shows the refusal the main process returns", async () => {
    const bridge = bridgeAnswering({
      blocks: [],
      hasMore: false,
      cursor: null,
      error: "Agent agent-1 not found",
    });

    renderFeed(bridge);

    expect(await screen.findByText("Agent agent-1 not found")).toBeDefined();
    expect(screen.getByRole("alert")).toBeDefined();
  });

  it("reports unavailable without asking when the shell has no identity", async () => {
    const bridge = bridgeAnswering(page([textBlock("b1", "Hello")], null, false));

    renderFeed(bridge, null);

    expect(await screen.findByText("Conversation history is not available")).toBeDefined();
    expect(bridge.invoke).not.toHaveBeenCalled();
  });

  it("waits instead of refusing while the engine is still starting", async () => {
    const bridge = bridgeAnswering(page([textBlock("b1", "Hello")], null, false));
    const Component = conversationPage.component;

    // `undefined` is "the shell has not been told yet", which is what every
    // launch looks like for the seconds before the engine answers. Drawing the
    // refusal here told the reader their conversation was gone. Rendered
    // directly rather than through `renderFeed`, whose fixture default would
    // swallow the very value under test.
    render(
      <LocaleProvider locale="en">
        <ConversationFeedHost bridge={bridge} identity={undefined}>
          <Component {...PAGE_PROPS} />
        </ConversationFeedHost>
      </LocaleProvider>,
    );

    expect(screen.queryByText("Conversation history is not available")).toBeNull();
    expect(bridge.invoke).not.toHaveBeenCalled();
  });
});
