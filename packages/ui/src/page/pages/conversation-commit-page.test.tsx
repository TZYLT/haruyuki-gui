// @vitest-environment jsdom
/**
 * The commit's read as a page sees it, on the components a reader gets.
 *
 * The hook cases prove the merge rule; this file proves the wiring that feeds it
 * and the two situations the rule must not break: a page that already had history
 * before the fold, and a second page on the same conversation (a mirror pane)
 * that sends while the first one compacts. Both run the real conversation page
 * under the real feed and transport providers, so a regression in the wiring is
 * visible here and not only in a hook probe.
 */

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { describe, expect, it } from "vitest";

import type { CompactionPhase } from "@haruyuki/core/compaction";
import type { Block } from "@haruyuki/protocol";

import { conversationPage } from "./conversation.js";
import { ConversationFeedProvider, type ConversationFeedValue } from "../conversation-feed.js";
import {
  ConversationTransportProvider,
  type CompactionTransport,
  type ConversationTransport,
} from "../conversation-transport.js";
import { LiveFeedProvider, type LiveFeedValue } from "../live-feed.js";
import { LocaleProvider } from "../../i18n/index.js";

/** A finished text block. */
function text(
  id: string,
  messageId: string,
  body: string,
  role: "user" | "assistant" = "assistant",
): Block {
  return {
    id,
    messageId,
    runId: "run-1",
    role,
    type: "text",
    text: body,
    flavor: "markdown",
    status: "complete",
  };
}

/** The preview the page's `/compact` asks for. */
const PREVIEW: CompactionPhase = {
  kind: "preview",
  preview: {
    prepareId: "prep-1",
    model: "deepseek/deepseek-flash",
    overview: "## Open threads",
    blocks: [
      {
        index: 3,
        title: "First block",
        createdBy: "agent",
        messageCount: 4,
        tokens: 912,
        startsAt: "2026-11-25T10:00:00.000Z",
        sparse: false,
      },
    ],
    suggestionIndex: 3,
    degraded: null,
  },
};

/** What the engine answers once the write landed. */
const RECEIPT: CompactionPhase = {
  kind: "receipt",
  receipt: {
    executed: true,
    foldedTopics: null,
    messagesBefore: 4,
    messagesAfter: 4,
    requestedTitle: null,
  },
};

/** The live store as the desktop keeps it: the reader's own sends keep local ids. */
const PRE_COMMIT_LIVE: readonly Block[] = [
  text(
    "user-msg-15d72b0d-2de7-4011-8dab-4513b3c12c7f:text:0",
    "user-msg-15d72b0d-2de7-4011-8dab-4513b3c12c7f",
    "amber",
    "user",
  ),
  text("ui-msg-9:text:0", "ui-msg-9", "amber"),
  text(
    "user-msg-e4de88f9-4c5c-450a-9636-a6a0f9fa4a09:text:0",
    "user-msg-e4de88f9-4c5c-450a-9636-a6a0f9fa4a09",
    "juniper task",
    "user",
  ),
  text("ui-msg-11:text:0", "ui-msg-11", "juniper"),
];

/** What the engine serves after the fold, under its own ids. */
const COMMITTED_HISTORY: readonly Block[] = [
  text("ui-msg-11:text:0", "ui-msg-11", "juniper"),
  text("ui-msg-10:text:0", "ui-msg-10", "juniper task", "user"),
  text("ui-msg-9:text:0", "ui-msg-9", "amber"),
  {
    id: "ui-msg-12:summary:0",
    messageId: "ui-msg-12",
    runId: null,
    role: "assistant",
    type: "summary",
    summary: "folded summary",
    raw: { id: "ui-msg-12", message_type: "compaction" },
  },
];

/** A history the reader already had on screen before the fold. */
const OLDER_HISTORY: readonly Block[] = [text("ui-msg-1:text:0", "ui-msg-1", "oldest kept")];

/** What the mounted page hands back so a case can drive it. */
interface Controls {
  setLive: (blocks: readonly Block[]) => void;
  reloads: () => number;
}

/** The page props the registry normally supplies. */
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

/**
 * Mount the real page over a stateful fake feed and the two providers.
 *
 * The commit is answered by whatever promise the case passes, so the window
 * between "the commit started" and "the receipt arrived" can be held open while a
 * second pane sends.
 *
 * @param props the initial history and live blocks, the reload answer and commit
 * @returns nothing; the case drives the page through `onReady`
 */
function Host(props: {
  readonly panes: number;
  readonly history: readonly Block[];
  readonly live: readonly Block[];
  readonly reloadAnswer: readonly Block[];
  readonly commit: () => Promise<CompactionPhase>;
  readonly onReady: (controls: Controls) => void;
}): ReactElement {
  const [history, setHistory] = useState<readonly Block[]>(props.history);
  const [live, setLive] = useState<readonly Block[]>(props.live);
  const reloads = useRef(0);

  const feed: ConversationFeedValue = {
    status: history.length === 0 ? "empty" : "ready",
    blocks: history,
    hasMore: false,
    error: null,
    loadOlder: () => Promise.resolve(),
    reload: async () => {
      reloads.current += 1;
      setHistory(props.reloadAnswer);
    },
  };

  // Stable identities: the page builds one compaction store per transport, so a
  // new object on every render would discard the phase the commit published.
  const compact = useMemo<CompactionTransport>(
    () => ({
      prepare: () => Promise.resolve(PREVIEW),
      commit: () => props.commit(),
      cancel: () => Promise.resolve({ kind: "idle" }),
    }),
    [],
  );

  const transport = useMemo<ConversationTransport>(
    () => ({
      conversationId: "conv-1",
      send: () => Promise.resolve({ kind: "accepted" }),
      stop: () => undefined,
      readDraft: () => Promise.resolve(null),
      writeDraft: () => Promise.resolve(),
      compact,
    }),
    [compact],
  );

  const liveValue = useMemo<LiveFeedValue>(
    () => ({
      blocks: live,
      streaming: false,
      late: 0,
      apply: () => undefined,
      reset: () => undefined,
    }),
    [live],
  );

  /** Hands the driving functions out after each render. */
  useEffect(() => {
    props.onReady({ setLive, reloads: () => reloads.current });
  });

  const Page = conversationPage.component;

  return (
    <LocaleProvider locale="en">
      <ConversationFeedProvider value={feed}>
        <ConversationTransportProvider value={transport}>
          <LiveFeedProvider value={liveValue}>
            {Array.from({ length: props.panes }, (_, index) => (
              <Page key={index} {...PAGE_PROPS} instanceId={`pane-${index}`} />
            ))}
          </LiveFeedProvider>
        </ConversationTransportProvider>
      </ConversationFeedProvider>
    </LocaleProvider>
  );
}

/** Type `/compact` into the first composer and press Enter. */
async function askForPreview(): Promise<void> {
  const input = screen.getAllByTestId("composer-input")[0] as HTMLTextAreaElement;

  await act(async () => {
    fireEvent.change(input, { target: { value: "/compact" } });
    fireEvent.keyDown(input, { key: "Enter" });
  });
}

/** Click the first row of the preview, which confirms the commit. */
async function confirmCompaction(): Promise<void> {
  await waitFor(() =>
    expect(document.querySelector('[data-testid="compaction-preview-row"]')).not.toBeNull(),
  );

  const row = document.querySelector('[data-testid="compaction-preview-row"]') as HTMLElement;

  await act(async () => {
    fireEvent.click(row);
  });

  const confirm = screen.getByTestId("compaction-confirm");

  await act(async () => {
    fireEvent.click(confirm);
  });
}

describe("a commit's read on the page", () => {
  it("keeps a message that finished while the commit was written", async () => {
    let settle: ((phase: CompactionPhase) => void) | undefined;
    const controls: { current: Controls | null } = { current: null };

    render(
      <Host
        panes={1}
        history={OLDER_HISTORY}
        live={PRE_COMMIT_LIVE}
        reloadAnswer={COMMITTED_HISTORY}
        commit={() =>
          new Promise<CompactionPhase>((resolve) => {
            settle = resolve;
          })
        }
        onReady={(next) => {
          controls.current = next;
        }}
      />,
    );

    await askForPreview();
    await confirmCompaction();

    // The second pane sends while the engine is writing; it finishes before the
    // receipt comes back and is not in the page the read will return.
    act(() => {
      controls.current?.setLive([
        ...PRE_COMMIT_LIVE,
        text("user-msg-mid:text:0", "user-msg-mid", "sent during the commit", "user"),
      ]);
    });

    await act(async () => {
      settle?.(RECEIPT);
    });

    await waitFor(() => expect(controls.current?.reloads()).toBe(1));

    // The sentence the reader sent keeps one copy, the folded one is gone, and
    // the message that arrived during the write survives.
    await waitFor(() => {
      expect(screen.getAllByText("juniper task")).toHaveLength(1);
      expect(screen.getAllByText("sent during the commit")).toHaveLength(1);
    });

    // The folded-away message is not brought back by its live copy.
    expect(screen.getAllByText("amber")).toHaveLength(1);
  });

  it("does not let one pane's commit retire the other pane's message", async () => {
    let settle: ((phase: CompactionPhase) => void) | undefined;
    const controls: { current: Controls | null } = { current: null };

    render(
      <Host
        panes={2}
        history={OLDER_HISTORY}
        live={PRE_COMMIT_LIVE}
        reloadAnswer={COMMITTED_HISTORY}
        commit={() =>
          new Promise<CompactionPhase>((resolve) => {
            settle = resolve;
          })
        }
        onReady={(next) => {
          controls.current = next;
        }}
      />,
    );

    await askForPreview();
    await confirmCompaction();

    act(() => {
      controls.current?.setLive([
        ...PRE_COMMIT_LIVE,
        text("user-msg-mirror:text:0", "user-msg-mirror", "mirror pane message", "user"),
      ]);
    });

    await act(async () => {
      settle?.(RECEIPT);
    });

    await waitFor(() => expect(controls.current?.reloads()).toBe(1));

    // Both panes draw the same conversation, so each must keep it once.
    await waitFor(() => {
      const scrollers = document.querySelectorAll('[data-testid="conversation-scroller"]');

      expect(scrollers).toHaveLength(2);

      for (const scroller of scrollers) {
        expect(within(scroller as HTMLElement).getAllByText("mirror pane message")).toHaveLength(1);
        expect(within(scroller as HTMLElement).getAllByText("juniper task")).toHaveLength(1);
      }
    });
  });
});
