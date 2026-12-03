// @vitest-environment jsdom
/**
 * The conversation body, from the desktop's real registration, against the
 * shared conversation and draft fixtures.
 *
 * What this file adds to the shell's own conversation cases
 *   The registered page component is mounted under the same providers the
 *   renderer supplies, the history is the shared fixture, and the document is
 *   read with `readConversationDrawing` from `@haruyuki/ui/testing`. The editor
 *   regression reads its document with the same function and compares against
 *   the same expected drawing, so a shell whose body drifts fails on the shared
 *   value rather than on a desktop-local snapshot.
 *
 * The chain a case walks
 *   page mount -> the transport's draft read -> the visible composer -> a live
 *   streaming state -> the stop verb the host exposes.
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import {
  ConversationFeedProvider,
  ConversationTransportProvider,
  LiveFeedProvider,
  LocaleProvider,
  type ConversationFeedValue,
  type ConversationTransport,
  type LiveFeedValue,
  type PageProps,
} from "@haruyuki/ui";
import {
  CONVERSATION_FIXTURE,
  CONVERSATION_HORIZONTAL_DRAWING,
  CONVERSATION_MODEL_FIXTURE,
  DRAFT_FIXTURE,
  readConversationDrawing,
} from "@haruyuki/ui/testing";

import { conversationModelBridge } from "../conversation-model-bridge.js";
import { desktopConversationPage } from "../conversation-page-host.js";

/** The props the frame hands every page instance. */
const PAGE_PROPS: PageProps = {
  instanceId: "conversation-horizontal",
  params: {},
  active: true,
  visible: true,
  setTitle: () => undefined,
  setBadge: () => undefined,
  openPage: () => "next",
  close: () => undefined,
};

/** A ready feed holding the conversation both shells render. */
const FEED: ConversationFeedValue = {
  status: "ready",
  blocks: CONVERSATION_FIXTURE.blocks,
  hasMore: false,
  loadOlder: async () => undefined,
  reload: async () => undefined,
  error: null,
};

/** One model call the real desktop adapter made. */
interface ModelCall {
  readonly token: string;
  readonly action: string;
  readonly selection?: unknown;
}

/** The one transport the page's verbs travel through. */
interface Recorded {
  readonly transport: ConversationTransport;
  readonly stops: number[];
  readonly drafts: string[];
  readonly modelCalls: ModelCall[];
}

/**
 * A transport whose draft read is the shared fixture and whose stop is recorded.
 *
 * @param live the live reading the page's composer reads
 * @returns the transport and its recorded verbs
 */
function transportOf(live: LiveFeedValue): Recorded {
  const stops: number[] = [];
  const drafts: string[] = [];
  const modelCalls: ModelCall[] = [];

  // The real desktop model adapter, over the bridge the preload would provide.
  // The token is the claim this pane holds; the adapter must send it and nothing
  // the page could guess.
  // The engine's own state: a write is believed only because the next read
  // states it, which is what the adapter's re-read after a write proves.
  let current = CONVERSATION_MODEL_FIXTURE.reading;

  const model = conversationModelBridge(
    {
      invoke: async (_channel: string, payload?: unknown) => {
        const call = payload as { token: string; action: string; selection?: unknown };

        modelCalls.push(call);

        switch (call.action) {
          case "read":
            return { ok: true, value: current };
          case "list":
            return { ok: true, value: CONVERSATION_MODEL_FIXTURE.options };
          case "write":
            current = CONVERSATION_MODEL_FIXTURE.written;

            return { ok: true, value: current };
          default:
            return { ok: false, reason: "unknown model action" };
        }
      },
    },
    "panel-claim-token",
    "fixture-scope",
  );

  const transport: ConversationTransport = {
    model,
    conversationId: CONVERSATION_FIXTURE.conversationId,
    agentId: CONVERSATION_FIXTURE.agentId,
    send: async () => ({ kind: "failed", reason: "this case does not send" }),
    stop: () => {
      stops.push(live.blocks.length);
    },
    readDraft: async (conversationId) => {
      drafts.push(conversationId);

      return DRAFT_FIXTURE;
    },
    writeDraft: async () => undefined,
  };

  return { transport, stops, drafts, modelCalls };
}

/** Mount the desktop's registered conversation page under its real providers. */
function mount(live: LiveFeedValue): Recorded & { readonly view: ReturnType<typeof render> } {
  const recorded = transportOf(live);

  const view = render(
    <LocaleProvider locale="en">
      <ConversationTransportProvider value={recorded.transport}>
        <ConversationFeedProvider value={FEED}>
          <LiveFeedProvider value={live}>
            <desktopConversationPage.component {...PAGE_PROPS} />
          </LiveFeedProvider>
        </ConversationFeedProvider>
      </ConversationTransportProvider>
    </LocaleProvider>,
  );

  return { ...recorded, view };
}

/** A live store with nothing arriving. */
function idleLive(): LiveFeedValue {
  return {
    blocks: [],
    streaming: false,
    late: 0,
    apply: () => undefined,
    reset: () => undefined,
  };
}

describe("the desktop shell's conversation entry", () => {
  it("draws the shared conversation fixture as the one body", () => {
    const mounted = mount(idleLive());

    expect(readConversationDrawing(mounted.view.container)).toEqual(
      CONVERSATION_HORIZONTAL_DRAWING,
    );

    // The draft read names the conversation the shell bound, not the window.
    expect(mounted.drafts).toEqual([CONVERSATION_FIXTURE.conversationId]);
  });

  it("reads the draft the host holds into the composer", async () => {
    const mounted = mount(idleLive());

    await waitFor(() => {
      expect(screen.getByTestId("composer-input")).toHaveProperty("value", DRAFT_FIXTURE);
    });
  });

  it("writes the fixture model through the real adapter and draws the read-back", async () => {
    const user = userEvent.setup();
    const mounted = mount(idleLive());

    const trigger = await screen.findByTitle("Model & reasoning");

    await user.click(trigger);
    await user.selectOptions(screen.getByLabelText("Model"), "fixture-reasoning-1");
    await user.click(screen.getByRole("button", { name: "Apply" }));

    await waitFor(() => {
      expect(mounted.modelCalls.filter((call) => call.action === "write")).toEqual([
        {
          token: "panel-claim-token",
          action: "write",
          selection: CONVERSATION_MODEL_FIXTURE.selection,
        },
      ]);
    });

    // The read-back is the engine's reading, not the pressed row: the trigger
    // names the model the answer stated.
    await waitFor(() => {
      expect(trigger.textContent).toContain("Fixture Reasoning");
    });
  });

  it("offers stop while the answer streams and calls the host's stop verb", async () => {
    // The shell publishes the streaming fact; the composer draws the stop verb
    // from that state and from nothing else.
    const mounted = mount({
      blocks: [],
      streaming: true,
      late: 0,
      apply: () => undefined,
      reset: () => undefined,
    });

    const stop = await screen.findByTestId("composer-stop");

    fireEvent.click(stop);

    expect(mounted.stops).toHaveLength(1);
    expect(screen.queryByTestId("composer-send")).toBeNull();
  });
});
