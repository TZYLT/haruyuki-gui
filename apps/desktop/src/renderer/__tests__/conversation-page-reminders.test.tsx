// @vitest-environment jsdom
/**
 * The desktop conversation page's reminder half.
 *
 * The shared body draws one block from one prop; this file checks the desktop
 * wrapper actually hands it the reminders the main process read -- only for the
 * conversation on screen, and only when the reader's stored preference is on.
 *
 * The four facts a plausible-looking page would not prove:
 *
 * - **the preference is consulted before the text exists**: with it off, the
 *   history channel is never asked for the reminders, so no agent context reaches
 *   a window that is not drawing it;
 * - **the block is handed to the page and drawn collapsed**, because the block's
 *   real body is the shared one and the page owns no second copy;
 * - **another conversation's answer does not land here**: the reading is dropped
 *   when the pair moves, so a shifted dock cannot draw the previous reminder;
 * - **no bridge draws nothing**, which is the state a page mounted outside the
 *   shell sees.
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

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

/** A ready feed holding the conversation both shells render. */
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

/** The pair this page instance draws, as the document stamps it. */
const PAIR = { agentId: "agent-a", conversationId: "conversation-a" };

/** One preload call, as the fake bridge recorded it. */
interface BridgeCall {
  readonly channel: string;
  readonly payload?: Record<string, unknown>;
}

/** One value that resolves when a test says so. */
function deferred<T>() {
  let settle: (value: T) => void = () => undefined;
  const promise = new Promise<T>((resolve) => {
    settle = resolve;
  });

  return { promise, settle };
}

/** One history reply carrying one message's reminders. */
function historyReply(conversationId: string, text: string): Record<string, unknown> {
  return {
    blocks: [],
    hasMore: false,
    cursor: null,
    error: null,
    reminders: [{ messageId: `${conversationId}-m1`, text }],
  };
}

/** The props the frame hands every page instance. */
function pageProps(conversationId: string): PageProps {
  return {
    instanceId: `conversation-${conversationId}`,
    params: { agentId: PAIR.agentId, conversationId },
    active: true,
    visible: true,
    setTitle: () => undefined,
    setBadge: () => undefined,
    openPage: () => "next",
    close: () => undefined,
  };
}

/** The reading the workflow hook asks for on every mount; empty is a valid answer. */
function emptyWorkflowReading(): Record<string, unknown> {
  return {
    ok: true,
    reading: {
      agentId: PAIR.agentId,
      conversationId: PAIR.conversationId,
      retentionMs: 300_000,
      empty: true,
      runs: [],
    },
  };
}

/** What the fake bridge does with one channel. */
type Answer = (payload: unknown) => Promise<unknown> | unknown;

/**
 * Install a preload bridge answering every channel these two readings cross.
 *
 * @param options the stored preference and the history answer
 */
function installBridge(options: { readonly show: boolean; readonly history: Answer }): {
  readonly calls: BridgeCall[];
} {
  const calls: BridgeCall[] = [];

  const bridge = {
    invoke: async (channel: string, payload?: unknown): Promise<unknown> => {
      calls.push({
        channel,
        ...(typeof payload === "object" && payload !== null
          ? { payload: payload as Record<string, unknown> }
          : {}),
      });

      if (channel === "bridge:control.prefs.state") {
        return { ok: true, systemReminders: { show: options.show } };
      }

      if (channel === "bridge:control.conversation.history") {
        return options.history(payload);
      }

      if (channel === "bridge:control.conversation.bind") {
        return { ok: true, token: "claim-1" };
      }

      if (channel === "bridge:control.workflow.runs") return emptyWorkflowReading();

      throw new Error(`unexpected channel: ${channel}`);
    },
    on: () => () => undefined,
    channelAllowlist: [] as readonly string[],
  };

  Object.assign(globalThis, { haruyuki: bridge });

  return { calls };
}

/** Clear the preload bridge between tests. */
afterEach(() => {
  Reflect.deleteProperty(globalThis, "haruyuki");
});

/**
 * Mount the registered page as the frame would.
 *
 * @param props the frame's page props
 * @returns the render result
 */
function mount(props: PageProps) {
  const Component = desktopConversationPage.component;

  return render(
    <LocaleProvider locale="en">
      <ConversationTransportProvider value={UNAVAILABLE_TRANSPORT}>
        <ConversationFeedProvider value={FEED}>
          <LiveFeedProvider value={LIVE}>
            <Component {...props} />
          </LiveFeedProvider>
        </ConversationFeedProvider>
      </ConversationTransportProvider>
    </LocaleProvider>,
  );
}

/** Whether any channel asked for a page with the reminders opt-in. */
function askedForReminders(calls: readonly BridgeCall[]): boolean {
  return calls.some(
    (call) =>
      call.channel === "bridge:control.conversation.history" &&
      call.payload?.["includeReminders"] === true,
  );
}

describe("the desktop conversation page's reminder block", () => {
  it("draws the latest turn's reminders collapsed, and opens them on demand", async () => {
    const { calls } = installBridge({
      show: true,
      history: (payload) => {
        const conversationId = String(
          (payload as { readonly conversationId?: unknown }).conversationId,
        );

        return historyReply(conversationId, "Environment: linux");
      },
    });

    mount(pageProps(PAIR.conversationId));

    const list = await screen.findByTestId("conversation-system-reminders");

    expect(list).toBeDefined();
    // Collapsed: the body is not in the document until the disclosure is used.
    expect(screen.queryByTestId("conversation-system-reminder-text")).toBeNull();

    fireEvent.click(screen.getByTestId("conversation-system-reminder-disclosure"));

    expect(screen.getByTestId("conversation-system-reminder-text").textContent).toBe(
      "Environment: linux",
    );

    // The read that produced it named this pane's conversation and asked for the
    // reminders; the preference read happened first.
    expect(askedForReminders(calls)).toBe(true);
    expect(
      calls
        .filter((call) => call.channel === "bridge:control.conversation.history")
        .map((call) => call.payload?.["conversationId"]),
    ).toEqual([PAIR.conversationId]);
  });

  it("draws nothing and asks for no reminder text while the preference is off", async () => {
    const { calls } = installBridge({
      show: false,
      history: () => historyReply(PAIR.conversationId, "Environment: linux"),
    });

    mount(pageProps(PAIR.conversationId));

    // Wait for the preference answer to have been consumed.
    await waitFor(() =>
      expect(calls.some((call) => call.channel === "bridge:control.prefs.state")).toBe(true),
    );
    await Promise.resolve();

    expect(screen.queryByTestId("conversation-system-reminders")).toBeNull();
    expect(askedForReminders(calls)).toBe(false);
  });

  it("drops an answer for the conversation the pane left", async () => {
    const pending = new Map<string, ReturnType<typeof deferred<unknown>>>();

    installBridge({
      show: true,
      history: (payload) => {
        const conversationId = String(
          (payload as { readonly conversationId?: unknown }).conversationId,
        );
        const answer = deferred<unknown>();

        pending.set(conversationId, answer);

        return answer.promise;
      },
    });

    const { rerender } = mount(pageProps(PAIR.conversationId));

    await waitFor(() => expect(pending.has(PAIR.conversationId)).toBe(true));

    // The pane moves before the first read lands.
    rerender(
      <LocaleProvider locale="en">
        <ConversationTransportProvider value={UNAVAILABLE_TRANSPORT}>
          <ConversationFeedProvider value={FEED}>
            <LiveFeedProvider value={LIVE}>
              <desktopConversationPage.component {...pageProps("conversation-elsewhere")} />
            </LiveFeedProvider>
          </ConversationFeedProvider>
        </ConversationTransportProvider>
      </LocaleProvider>,
    );

    await waitFor(() => expect(pending.has("conversation-elsewhere")).toBe(true));

    pending
      .get("conversation-elsewhere")
      ?.settle(historyReply("conversation-elsewhere", "Environment: the new conversation"));

    const list = await screen.findByTestId("conversation-system-reminders");

    expect(list).toBeDefined();

    // The first answer lands after the move and must change nothing.
    pending
      .get(PAIR.conversationId)
      ?.settle(historyReply(PAIR.conversationId, "Environment: the old conversation"));
    await Promise.resolve();

    fireEvent.click(screen.getByTestId("conversation-system-reminder-disclosure"));

    expect(screen.getByTestId("conversation-system-reminder-text").textContent).toBe(
      "Environment: the new conversation",
    );
  });

  it("draws nothing when no preload bridge is present", () => {
    mount(pageProps(PAIR.conversationId));

    expect(screen.queryByTestId("conversation-system-reminders")).toBeNull();
  });
});
