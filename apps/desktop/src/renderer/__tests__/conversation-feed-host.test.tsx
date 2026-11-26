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

import { conversationPage, LocaleProvider, useConversationFeed } from "@haruyuki/ui";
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

/**
 * Mount the page under the host and hand back the feed's `reload`.
 *
 * A refresh has no control of its own -- nothing in the page asks for one today,
 * because the one caller is the compaction receipt -- so there is no element to
 * click. A probe inside the provider reads the verb off the context instead, which
 * is the same value the page gets, so what this exercises is the verb the page
 * would be handed rather than a test-only copy of it.
 *
 * @param bridge the fake preload
 * @returns the live `reload` of the mounted feed
 */
function renderFeedWithVerbs(bridge: ConversationFeedBridge): {
  readonly reload: () => Promise<void>;
} {
  const Component = conversationPage.component;
  const verbs: { reload: () => Promise<void> } = {
    reload: () => Promise.resolve(),
  };

  /** Copies the two verbs out of the context on every render. */
  function Probe(): null {
    const feed = useConversationFeed();

    verbs.reload = feed.reload;

    return null;
  }

  render(
    <LocaleProvider locale="en">
      <ConversationFeedHost bridge={bridge} identity={IDENTITY}>
        <Probe />
        <Component {...PAGE_PROPS} />
      </ConversationFeedHost>
    </LocaleProvider>,
  );

  return {
    reload: () => verbs.reload(),
  };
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

  it("re-reads the newest page on a reload and replaces the list", async () => {
    const bridge = bridgeAnswering(
      page([textBlock("m1", "Before the fold"), textBlock("m2", "Folded too")], "m2", true),
      page([textBlock("m3", "After the fold")], null, false),
    );

    const { reload } = renderFeedWithVerbs(bridge);

    await waitFor(() =>
      expect(screen.getAllByTestId("message-block-text").map((node) => node.textContent)).toEqual([
        "Before the fold",
        "Folded too",
      ]),
    );

    await act(async () => {
      await reload();
    });

    await waitFor(() =>
      expect(screen.getAllByTestId("message-block-text").map((node) => node.textContent)).toEqual([
        "After the fold",
      ]),
    );

    // A refresh asks for the newest page with no cursor: carrying the oldest id
    // held would ask for history the reader has already read on top of the list
    // that is about to be replaced.
    expect(bridge.invoke.mock.calls[1]?.[1]).toEqual({
      agentId: "agent-1",
      conversationId: "conversation-1",
    });
  });

  it("keeps the loaded page on screen while a reload is in flight", async () => {
    let release: ((reply: unknown) => void) | undefined;
    const invoke = vi
      .fn()
      .mockResolvedValueOnce(page([textBlock("m1", "Still readable")], "m1", true))
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            release = resolve;
          }),
      );

    const { reload } = renderFeedWithVerbs({ invoke });

    await screen.findByText("Still readable");

    let settled: Promise<void> | undefined;

    await act(async () => {
      settled = reload();
    });

    // The reader is mid-conversation: emptying the page for the length of the
    // request would take away the content the refresh exists to keep current.
    expect(screen.getByText("Still readable")).toBeDefined();
    expect(screen.queryByText("Loading")).toBeNull();

    await act(async () => {
      release?.(page([textBlock("m2", "Fresher")], null, false));
      await settled;
    });

    expect(screen.queryByText("Still readable")).toBeNull();
    expect(screen.getByText("Fresher")).toBeDefined();
  });

  it("shows a reload the main process refused without dropping the page", async () => {
    const bridge = bridgeAnswering(page([textBlock("m1", "Already read")], "m1", true), {
      blocks: [],
      hasMore: false,
      cursor: null,
      error: "Agent agent-1 not found",
    });

    const { reload } = renderFeedWithVerbs(bridge);

    await screen.findByText("Already read");

    await act(async () => {
      await reload();
    });

    expect(await screen.findByText("Agent agent-1 not found")).toBeDefined();
    // A failed refresh is not a reason to take the conversation away.
    expect(screen.getByText("Already read")).toBeDefined();
  });
});
