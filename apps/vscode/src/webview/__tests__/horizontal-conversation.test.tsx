// @vitest-environment jsdom
/**
 * The conversation body, from the editor panel's real transport, against the
 * shared conversation, draft and model fixtures.
 *
 * What this file adds to the shell's own conversation cases
 *   The real panel transport (`PanelTransportHost`) is mounted, the registered
 *   shared page is the body, and the document is read with
 *   `readConversationDrawing` from `@haruyuki/ui/testing`. The desktop regression
 *   reads its document with the same function and compares against the same
 *   drawing, so a shell whose body drifts fails on the shared value.
 *
 * The chain every case walks
 *   page -> posted message (`conversation.model`, `draft.read`, `conversation.stop`)
 *   -> the host answer this test supplies -> the page's own state -> the visible
 *   control. A model request is asserted to carry no conversation or agent: the
 *   host's binding is the only scope a write may use.
 */

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  conversationPage,
  ConversationFeedProvider,
  LiveFeedProvider,
  LocaleProvider,
  type ConversationFeedValue,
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

import { PanelTransportHost } from "../panel-transport-host.js";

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

/** Every message this page posted towards the host. */
const posted: Record<string, unknown>[] = [];

/** The request ids this test has already answered. */
const answered = new Set<string>();

/** A page handle in place of `acquireVsCodeApi()`. */
const api = {
  postMessage(message: unknown): void {
    posted.push(message as Record<string, unknown>);
  },
  getState: () => ({}),
  setState: () => undefined,
};

/** @returns one message kind's posted requests, in order */
function requestsOf(kind: string): Record<string, unknown>[] {
  return posted.filter((message) => message["kind"] === kind);
}

/** Deliver one message the way the extension host would. */
function fromHost(data: unknown): void {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { data }));
  });
}

/** Answer the newest unanswered request of one model action. */
async function answerModel(action: string, value: unknown): Promise<void> {
  let request: Record<string, unknown> | undefined;

  await waitFor(() => {
    request = requestsOf("conversation.model")
      .filter((message) => message["action"] === action)
      .filter((message) => !answered.has(String(message["requestId"])))
      .at(-1);
    expect(request).toBeDefined();
  });

  const requestId = String(request?.["requestId"]);

  answered.add(requestId);
  fromHost({ kind: "conversation.model.result", requestId, result: { ok: true, value } });
}

/** Answer the newest unanswered draft read with the shared fixture. */
async function answerDraft(): Promise<void> {
  let request: Record<string, unknown> | undefined;

  await waitFor(() => {
    request = requestsOf("draft.read")
      .filter((message) => !answered.has(String(message["requestId"])))
      .at(-1);
    expect(request).toBeDefined();
  });

  const requestId = String(request?.["requestId"]);

  answered.add(requestId);
  fromHost({ kind: "draft.read.result", requestId, text: DRAFT_FIXTURE });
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

/** Mount the registered shared page under the real panel transport. */
function mount(live: LiveFeedValue): ReturnType<typeof render> {
  return render(
    <LocaleProvider locale="en">
      <PanelTransportHost
        agentId={CONVERSATION_FIXTURE.agentId}
        conversationId={CONVERSATION_FIXTURE.conversationId}
      >
        <ConversationFeedProvider value={FEED}>
          <LiveFeedProvider value={live}>
            <conversationPage.component {...PAGE_PROPS} />
          </LiveFeedProvider>
        </ConversationFeedProvider>
      </PanelTransportHost>
    </LocaleProvider>,
  );
}

beforeEach(() => {
  posted.length = 0;
  answered.clear();
  Object.defineProperty(globalThis, "acquireVsCodeApi", {
    value: () => api,
    configurable: true,
    writable: true,
  });
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "acquireVsCodeApi");
});

describe("the editor shell's conversation entry", () => {
  it("draws the shared conversation fixture as the one body", () => {
    const panel = mount(idleLive());

    expect(readConversationDrawing(panel.container)).toEqual(CONVERSATION_HORIZONTAL_DRAWING);
  });

  it("writes the fixture model through the panel transport and draws the read-back", async () => {
    const user = userEvent.setup();
    const panel = mount(idleLive());

    // The control reads the current model before anything can be changed.
    await answerModel("read", CONVERSATION_MODEL_FIXTURE.reading);

    const trigger = await screen.findByTitle("Model & reasoning");

    await user.click(trigger);
    await answerModel("list", CONVERSATION_MODEL_FIXTURE.options);
    await user.selectOptions(await screen.findByLabelText("Model"), "fixture-reasoning-1");
    await user.click(screen.getByRole("button", { name: "Apply" }));

    // The request names no conversation and no agent: the host's own binding is
    // the only scope a write may use, so the page never sends one it guessed.
    await waitFor(() => {
      const write = requestsOf("conversation.model").find(
        (message) => message["action"] === "write",
      );

      expect(write).toMatchObject({ selection: CONVERSATION_MODEL_FIXTURE.selection });
      expect(write).not.toHaveProperty("conversationId");
      expect(write).not.toHaveProperty("agentId");
    });

    await answerModel("write", CONVERSATION_MODEL_FIXTURE.written);

    await waitFor(() => {
      expect(trigger.textContent).toContain("Fixture Reasoning");
    });

    // The body itself is unchanged by a model write: the same shared drawing.
    expect(readConversationDrawing(panel.container)).toEqual(CONVERSATION_HORIZONTAL_DRAWING);
  });

  it("reads the draft the host holds into the composer", async () => {
    mount(idleLive());

    await answerDraft();

    await waitFor(() => {
      expect(screen.getByTestId("composer-input")).toHaveProperty("value", DRAFT_FIXTURE);
    });
  });

  it("offers stop while the answer streams and calls the host's stop verb", async () => {
    mount({
      blocks: [],
      streaming: true,
      late: 0,
      apply: () => undefined,
      reset: () => undefined,
    });

    const stop = await screen.findByTestId("composer-stop");

    fireEvent.click(stop);

    expect(requestsOf("conversation.stop")).toHaveLength(1);
    expect(screen.queryByTestId("composer-send")).toBeNull();
  });
});
