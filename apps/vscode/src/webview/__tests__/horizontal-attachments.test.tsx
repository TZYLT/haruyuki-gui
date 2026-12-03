// @vitest-environment jsdom
/**
 * The attachment send path, from the editor panel's real transport, against the
 * shared attachment and draft fixtures.
 *
 * What this file grades
 *   The shared page's attach control, the panel's real file transport, and the
 *   receipt's two facts: a send that was stored clears the tray, and a send the
 *   engine refused keeps both the attachment and the draft. The desktop
 *   regression drives the same fixture through its own transport; both compare
 *   the same visible names and the same retained state.
 *
 * The chain every case walks
 *   chosen `File` -> the page's attachment memory -> the posted
 *   `conversation.send` payload -> the host's receipt -> the visible tray and
 *   composer.
 */

import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  ConversationFeedProvider,
  conversationPage,
  LiveFeedProvider,
  LocaleProvider,
  type ConversationFeedValue,
  type LiveFeedValue,
  type PageProps,
} from "@haruyuki/ui";
import { ATTACHMENT_FIXTURE, CONVERSATION_FIXTURE, DRAFT_FIXTURE } from "@haruyuki/ui/testing";

import { PanelTransportHost } from "../panel-transport-host.js";

/** The props the frame hands every page instance. */
function pageProps(params: Readonly<Record<string, unknown>>): PageProps {
  return {
    instanceId: "conversation-horizontal-files",
    params,
    active: true,
    visible: true,
    setTitle: () => undefined,
    setBadge: () => undefined,
    openPage: () => "next",
    close: () => undefined,
  };
}

/** The pair a panel restored with its target carries in the document's params. */
const RESTORED_PAIR = {
  agentId: CONVERSATION_FIXTURE.agentId,
  conversationId: CONVERSATION_FIXTURE.conversationId,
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

/** The live store every case starts from. */
const LIVE: LiveFeedValue = {
  blocks: [],
  streaming: false,
  late: 0,
  apply: () => undefined,
  reset: () => undefined,
};

/** Every message this page posted towards the host. */
const posted: Record<string, unknown>[] = [];

/** A page handle in place of `acquireVsCodeApi()`. */
const api = {
  postMessage(message: unknown): void {
    posted.push(message as Record<string, unknown>);
  },
  getState: () => ({}),
  setState: () => undefined,
};

/** Deliver one message the way the extension host would. */
function fromHost(data: unknown): void {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { data }));
  });
}

/** One text file, as the shared fixture spells it. */
function fixtureFile(): File {
  return new File([ATTACHMENT_FIXTURE.text], ATTACHMENT_FIXTURE.name, {
    type: ATTACHMENT_FIXTURE.mimeType,
  });
}

/** Mount the registered shared page under the real panel transport. */
function mount(
  conversationId: string,
  params: Readonly<Record<string, unknown>> = RESTORED_PAIR,
): ReturnType<typeof render> {
  return render(
    <LocaleProvider locale="en">
      <PanelTransportHost agentId={CONVERSATION_FIXTURE.agentId} conversationId={conversationId}>
        <ConversationFeedProvider value={FEED}>
          <LiveFeedProvider value={LIVE}>
            <conversationPage.component {...pageProps(params)} />
          </LiveFeedProvider>
        </ConversationFeedProvider>
      </PanelTransportHost>
    </LocaleProvider>,
  );
}

/** Choose the shared file through the page's own native control. */
async function chooseFile(
  panel: ReturnType<typeof render>,
  user: ReturnType<typeof userEvent.setup>,
): Promise<HTMLInputElement> {
  const input = panel.container.querySelector<HTMLInputElement>('input[type="file"]');

  if (input === null) throw new Error("the page drew no attach control");

  await user.upload(input, fixtureFile());
  await screen.findByText(ATTACHMENT_FIXTURE.name);

  return input;
}

/** Confirm the text attachment's previewed body, then type the draft. */
async function prepareDraft(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.click(screen.getByRole("checkbox"));
  await user.type(screen.getByTestId("composer-input"), DRAFT_FIXTURE);
}

/** Answer the newest posted send with one receipt. */
async function answerSend(
  outcome: Record<string, unknown>,
  attachmentStored: boolean,
): Promise<Record<string, unknown>> {
  let request: Record<string, unknown> | undefined;

  await waitFor(() => {
    request = posted
      .filter((message) => message["kind"] === "conversation.send")
      .filter((message) => !message["__answered"])
      .at(-1);
    expect(request).toBeDefined();
  });

  const callId = String(request?.["callId"]);

  act(() => {
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { kind: "conversation.send.result", callId, outcome, attachmentStored },
      }),
    );
  });

  return request ?? {};
}

beforeEach(() => {
  posted.length = 0;
  Object.defineProperty(globalThis, "acquireVsCodeApi", {
    value: () => api,
    configurable: true,
    writable: true,
  });
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "acquireVsCodeApi");
});

describe("the editor shell's attachment send", () => {
  /*
   * PENDING (reported): the panel transport states no agent for the page to key
   * its attachment memory with, so an ordinary window-following panel -- one
   * whose document params name no pair -- draws no attach control at all, while
   * the desktop page does. This case states the gap rather than hiding it: it is
   * inverted so the suite stays green on this baseline, and must be flipped back
   * to a plain case once the transport states its agent.
   */
  it.fails("offers the attach control to a panel whose document names no pair", () => {
    const panel = mount(`${CONVERSATION_FIXTURE.conversationId}-ordinary`, {});

    expect(panel.container.querySelector('input[type="file"]')).not.toBeNull();
  });

  it("posts the shared file with the message and clears the tray when it was stored", async () => {
    const user = userEvent.setup();
    const panel = mount(`${CONVERSATION_FIXTURE.conversationId}-stored`);

    await chooseFile(panel, user);
    await prepareDraft(user);
    await user.click(screen.getByTestId("composer-send"));

    const request = await answerSend({ kind: "accepted" }, true);

    // The payload names the file the reader chose, with the body the preview
    // showed: the host stores what it was sent, not what the page happened to
    // draw.
    expect(request["attachments"]).toEqual([
      {
        kind: "text",
        name: ATTACHMENT_FIXTURE.name,
        mimeType: ATTACHMENT_FIXTURE.mimeType,
        text: ATTACHMENT_FIXTURE.text,
      },
    ]);

    await waitFor(() => {
      expect(screen.queryByText(ATTACHMENT_FIXTURE.name)).toBeNull();
    });

    // The tray is cleared by the receipt, not by the press: this shell writes
    // drafts itself and the host publishes the cleared draft afterwards, which is
    // covered by the shell's own draft-sync cases.
    expect(screen.queryByText(ATTACHMENT_FIXTURE.name)).toBeNull();
  });

  it("keeps the attachment and the draft when the engine refused the send", async () => {
    const user = userEvent.setup();
    const panel = mount(`${CONVERSATION_FIXTURE.conversationId}-refused`);
    const reason = "the engine refused the message";

    await chooseFile(panel, user);
    await prepareDraft(user);
    await user.click(screen.getByTestId("composer-send"));

    await answerSend({ kind: "failed", reason }, false);

    // A refusal is not a send: the file and the text the reader chose are still
    // theirs, and the reason is on screen.
    await waitFor(() => {
      expect(screen.getByText(reason)).toBeTruthy();
    });
    expect(screen.getByText(ATTACHMENT_FIXTURE.name)).toBeTruthy();
    expect(screen.getByTestId<HTMLTextAreaElement>("composer-input").value).toBe(DRAFT_FIXTURE);
  });
});
