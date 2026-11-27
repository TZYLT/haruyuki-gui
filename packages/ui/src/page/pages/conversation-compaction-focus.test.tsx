// @vitest-environment jsdom
/**
 * The keyboard comes back to the box when the compaction surface leaves.
 *
 * Every way out of the panel -- cancelling a preview, closing a receipt, closing
 * a failure -- unmounts the control the reader just used. With nothing focused
 * the browser drops the focus to the body, so the reader's next keystroke goes
 * there and the box in front of them looks unresponsive until they click it.
 * Because clicking cures it, the fault reads as intermittent, which is exactly
 * what made it hard to name from a report.
 *
 * These cases drive the real page rather than a harness: the behaviour belongs
 * to the page's wiring, and a harness that focused the box itself would pass
 * with the wiring removed. The other direction matters as much, so each case
 * that says "the box takes the keyboard" has a partner saying it must not.
 */

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import type { CompactionPhase } from "@haruyuki/core/compaction";
import type { Block, TextBlock } from "@haruyuki/protocol";

import { LocaleProvider } from "../../i18n/index.js";
import { ConversationFeedProvider, type ConversationFeedValue } from "../conversation-feed.js";
import { LiveFeedProvider, type LiveFeedValue } from "../live-feed.js";
import {
  ConversationTransportProvider,
  type CompactionTransport,
  type ConversationTransport,
} from "../conversation-transport.js";
import type { PageProps } from "../types.js";

import { conversationPage } from "./conversation.js";

/** The props every page needs. */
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

/** The preview one prepare answers. */
const PREVIEW: CompactionPhase = {
  kind: "preview",
  preview: {
    prepareId: "prep-1",
    model: "deepseek/deepseek-flash",
    overview: "## Open threads",
    blocks: [
      {
        index: 1,
        title: "Greeting",
        createdBy: "summarizer",
        messageCount: 2,
        tokens: 100,
        startsAt: "2026-11-25T10:00:00.000Z",
        sparse: false,
      },
    ],
    suggestionIndex: 1,
    degraded: null,
  },
};

/** One receipt, as a commit answers it. */
const RECEIPT: CompactionPhase = {
  kind: "receipt",
  receipt: {
    executed: true,
    foldedTopics: ["Greeting"],
    messagesBefore: 4,
    messagesAfter: 3,
    requestedTitle: "Greeting",
  },
};

/** One failure, as a refused prepare answers it. */
const FAILURE: CompactionPhase = {
  kind: "failed",
  failure: {
    kind: "busy",
    commandCode: null,
    engineText: "busy: another run owns the conversation",
  },
};

/** One text block, with the fields the renderer reads. */
function textBlock(id: string, text: string): TextBlock {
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

/** A ready feed holding one message, so the page draws its normal body. */
const FEED: ConversationFeedValue = {
  status: "ready",
  blocks: [textBlock("m1", "Before the fold")] as readonly Block[],
  hasMore: false,
  loadOlder: async () => undefined,
  reload: async () => undefined,
  error: null,
};

/** A live feed with nothing arriving. */
const QUIET: LiveFeedValue = {
  blocks: [],
  streaming: false,
  late: 0,
  apply: () => undefined,
  reset: () => undefined,
};

/** A live feed with one answer still growing. */
const STREAMING: LiveFeedValue = {
  blocks: [
    {
      ...textBlock("live-1", "An answer still arriving"),
      role: "assistant",
      status: "streaming",
    } as TextBlock,
  ],
  streaming: true,
  late: 0,
  apply: () => undefined,
  reset: () => undefined,
};

/**
 * Mount the page with a transport whose three compaction steps answer `phase`.
 *
 * The live feed is a parameter rather than a constant so a case can start a turn
 * *after* the panel is on screen: the box refuses keystrokes for the length of a
 * turn, so a test that began with one running could not have opened the panel at
 * all.
 *
 * @param phase what a prepare, a commit and a cancel answer
 * @param live what the live store reports
 * @returns setters that swap the live feed or the focus, re-rendering the same tree
 */
function renderPage(
  phase: CompactionPhase,
  live: LiveFeedValue = QUIET,
): {
  readonly setLive: (next: LiveFeedValue) => void;
  readonly setActive: (next: boolean) => void;
} {
  const compact: CompactionTransport = {
    prepare: () => Promise.resolve(phase),
    commit: () => Promise.resolve(phase),
    cancel: () => Promise.resolve({ kind: "idle" }),
  };

  const transport: ConversationTransport = {
    conversationId: "conv-1",
    send: () => Promise.resolve({ kind: "accepted" }),
    stop: () => undefined,
    readDraft: () => Promise.resolve(null),
    writeDraft: () => Promise.resolve(),
    compact,
  };

  const Component = conversationPage.component;

  const tree = (current: LiveFeedValue, active: boolean): React.ReactElement => (
    <LocaleProvider locale="en">
      <ConversationTransportProvider value={transport}>
        <ConversationFeedProvider value={FEED}>
          <LiveFeedProvider value={current}>
            <Component {...PAGE_PROPS} active={active} />
          </LiveFeedProvider>
        </ConversationFeedProvider>
      </ConversationTransportProvider>
    </LocaleProvider>
  );

  const { rerender } = render(tree(live, true));

  return {
    setLive: (next: LiveFeedValue) => rerender(tree(next, true)),
    setActive: (next: boolean) => rerender(tree(live, next)),
  };
}

/** The box the reader types into. */
function box(): HTMLTextAreaElement {
  return screen.getByTestId("composer-input") as HTMLTextAreaElement;
}

/**
 * Ask for a preview the way a reader does, and wait for the panel.
 *
 * @param user the fake pointer and keyboard
 * @param phase the panel state the transport answers, to name what to wait for
 */
async function openPanel(
  user: ReturnType<typeof userEvent.setup>,
  phase: CompactionPhase,
): Promise<void> {
  await user.type(box(), "/compact");
  await user.keyboard("{Enter}");

  await waitFor(() => expect(screen.getByTestId("compaction-panel")).toBeDefined());

  expect(screen.getByTestId("compaction-panel").getAttribute("data-state")).toBe(phase.kind);
}

/**
 * Press a control inside the panel and let its answer settle.
 *
 * The press goes through a real click, which is what focuses the button and then
 * leaves the document with no focused element when the panel unmounts: that lost
 * focus is the state the page has to notice.
 *
 * @param user the fake pointer and keyboard
 * @param testId the control inside the panel
 * @returns the element the focus sat on when the press was made
 */
async function pressPanelControl(
  user: ReturnType<typeof userEvent.setup>,
  testId: string,
): Promise<Element> {
  const control = screen.getByTestId(testId);

  control.focus();

  expect(document.activeElement).toBe(control);

  await user.click(control);

  await waitFor(() => expect(screen.queryByTestId("compaction-panel")).toBeNull());

  return control;
}

describe("the keyboard after the compaction surface leaves", () => {
  it("returns to the box when a preview is cancelled", async () => {
    const user = userEvent.setup();

    renderPage(PREVIEW);
    await openPanel(user, PREVIEW);
    await pressPanelControl(user, "compaction-cancel");

    // The reader's next act is typing. Without this the focus sits on the body
    // and the first keystroke goes nowhere.
    await waitFor(() => expect(document.activeElement).toBe(box()));
  });

  it("returns to the box when a receipt is closed", async () => {
    const user = userEvent.setup();

    renderPage(RECEIPT);
    await openPanel(user, RECEIPT);
    await pressPanelControl(user, "compaction-close");

    await waitFor(() => expect(document.activeElement).toBe(box()));
  });

  it("returns to the box when a failure is closed", async () => {
    const user = userEvent.setup();

    renderPage(FAILURE);
    await openPanel(user, FAILURE);
    await pressPanelControl(user, "compaction-close");

    await waitFor(() => expect(document.activeElement).toBe(box()));
  });

  it("does not move the focus into the box while a turn is running", async () => {
    const user = userEvent.setup();
    const page = renderPage(PREVIEW);

    await openPanel(user, PREVIEW);

    // A turn starts while the panel is up -- it can be another pane's, or a
    // message this one sent before asking for a preview. The box refuses
    // keystrokes for its length, so handing it the keyboard would land the focus
    // in a control that silently drops what the reader types.
    page.setLive(STREAMING);

    await waitFor(() => expect(box().disabled).toBe(true));

    const control = await pressPanelControl(user, "compaction-cancel");

    expect(document.activeElement).not.toBe(box());
    expect(document.activeElement).not.toBe(control);
  });

  it("does not move the focus into a pane another instance owns", async () => {
    const user = userEvent.setup();

    // A failure rather than a preview: a locked pane disables cancel and
    // confirm, so closing an outcome is the only way out this pane can press --
    // and it is the one its reader would really use.
    const page = renderPage(FAILURE);

    await openPanel(user, FAILURE);

    // The reader switches to the other pane while the outcome is still on
    // screen, so this one goes read-only. Its box mirrors the draft rather than
    // accepting a second writer, and the keyboard must not be pulled into it.
    page.setActive(false);

    await waitFor(() => expect(box().readOnly).toBe(true));

    const control = await pressPanelControl(user, "compaction-close");

    expect(document.activeElement).not.toBe(box());
    expect(document.activeElement).not.toBe(control);
  });
});
