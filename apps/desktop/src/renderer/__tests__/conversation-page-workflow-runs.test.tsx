// @vitest-environment jsdom
/**
 * The desktop conversation page's workflow half.
 *
 * The shared body draws the strip from one prop; this file checks the desktop
 * wrapper actually hands it a reading -- and that a reading for another
 * conversation, or no reading at all, draws nothing. The reading itself is
 * exercised beside its loader; here the question is only whether it reaches the
 * page.
 */

import { render, screen, waitFor } from "@testing-library/react";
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

/** One run the engine reports for that pair. */
const RUN = {
  taskId: "task-1",
  name: "review the change",
  description: "three reviewers over one diff",
  status: "running",
  startedAtMs: 1_700_000_000_000,
  finishedAtMs: null,
  durationMs: 4200,
  agentsTotal: 3,
  agentsDone: 1,
  agentsFailed: 0,
  agentsRunning: 2,
  totalTokens: 1200,
  error: null,
};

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

/**
 * Install a preload bridge answering the two channels a workflow read crosses.
 *
 * @param answer the workflow channel's reply, so a case can drive a reading,
 *   an empty reading or a refusal
 */
function installBridge(answer: unknown): void {
  const bridge = {
    invoke: async (channel: string, payload?: unknown): Promise<unknown> => {
      if (channel === "bridge:control.conversation.bind") {
        const kind =
          typeof payload === "object" && payload !== null
            ? (payload as { readonly kind?: unknown })["kind"]
            : undefined;

        return kind === "release" ? { ok: true } : { ok: true, token: "claim-1" };
      }

      if (channel === "bridge:control.workflow.runs") return answer;

      throw new Error(`unexpected channel: ${channel}`);
    },
    on: () => () => undefined,
    channelAllowlist: [] as readonly string[],
  };

  Object.assign(globalThis, { haruyuki: bridge });
}

/**
 * One successful answer carrying a reading.
 *
 * @param reading the reading member
 * @returns the answer
 */
function answer(reading: Record<string, unknown>): unknown {
  return { ok: true, reading };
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

describe("the desktop conversation page's workflow strip", () => {
  it("draws the runs the main process read for this conversation", async () => {
    installBridge(
      answer({
        agentId: PAIR.agentId,
        conversationId: PAIR.conversationId,
        retentionMs: 300_000,
        empty: false,
        runs: [RUN],
      }),
    );

    mount(pageProps(PAIR.conversationId));

    const section = await screen.findByTestId("conversation-workflow-runs");

    expect(section.getAttribute("data-agent-id")).toBe(PAIR.agentId);
    expect(section.getAttribute("data-conversation-id")).toBe(PAIR.conversationId);
    expect(screen.getByText("three reviewers over one diff")).toBeDefined();
    expect(screen.getByText(/done 1/)).toBeDefined();
  });

  it("draws nothing at all for the engine's empty window", async () => {
    installBridge(
      answer({
        agentId: PAIR.agentId,
        conversationId: PAIR.conversationId,
        retentionMs: 300_000,
        empty: true,
        runs: [],
      }),
    );

    mount(pageProps(PAIR.conversationId));

    // A successful answer with no run is the engine's silence, and the strip draws
    // exactly the nothing it draws while the host has no answer: no section, no
    // heading, and no line saying the engine lists nothing. The wait below is for
    // the page and the read to settle, so "absent" cannot pass by being merely
    // early.
    await waitFor(() => expect(screen.getByText("Conversation")).toBeDefined());

    expect(screen.queryByTestId("conversation-workflow-runs")).toBeNull();
    expect(screen.queryByTestId("conversation-workflow-runs-empty")).toBeNull();
    expect(screen.queryByText(/lists no runs/i)).toBeNull();
  });

  it("draws nothing for a refused read, and leaves the sentence to the maintenance entry", async () => {
    installBridge({
      ok: false,
      code: "refused",
      detail: "the workflow registry is unavailable",
      engineText: "the workflow registry is unavailable",
    });

    mount(pageProps(PAIR.conversationId));

    // The footer carries actual runs and nothing else: a refused read draws no
    // heading, no sentence and no section. The engine's sentence is not lost --
    // `/maintenance workflows` answers with it, which its own suite asserts.
    await waitFor(() => expect(screen.getByText("Conversation")).toBeDefined());

    expect(screen.queryByTestId("conversation-workflow-runs")).toBeNull();
    expect(screen.queryByTestId("conversation-workflow-runs-failure")).toBeNull();
    expect(screen.queryByText("the workflow registry is unavailable")).toBeNull();
  });

  it("draws nothing when the answer names another conversation", async () => {
    installBridge(
      answer({
        agentId: PAIR.agentId,
        conversationId: "conversation-elsewhere",
        retentionMs: 300_000,
        empty: false,
        runs: [RUN],
      }),
    );

    mount(pageProps(PAIR.conversationId));

    // The claim and the read both complete; the section refuses the stamp.
    await waitFor(() => expect(screen.getByText("Conversation")).toBeDefined());

    expect(screen.queryByTestId("conversation-workflow-runs")).toBeNull();
    expect(screen.queryByText("three reviewers over one diff")).toBeNull();
  });

  it("draws nothing when no preload bridge is present", () => {
    mount(pageProps(PAIR.conversationId));

    expect(screen.queryByTestId("conversation-workflow-runs")).toBeNull();
  });
});
