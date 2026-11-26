// @vitest-environment jsdom
/**
 * The page re-reads its history after a compaction lands.
 *
 * The engine writes the summary and drops the folded messages, then emits no
 * frame at all: there is nothing to subscribe to, so the page has to ask. This
 * file drives the whole seam -- the word typed into the box, a commit answered
 * with a receipt, the effect that watches for it, and the feed verb that re-reads
 * -- because each hop is tested on its own elsewhere and the failure this exists
 * to catch is the one where all of them are right and still do not meet.
 *
 * The feed is a fake that records `reload` and answers it with a new list, so
 * "the new content is drawn" is asserted against the blocks the page renders
 * rather than against a call count.
 */

import { useState, type ReactElement } from "react";

import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { CompactionPhase } from "@haruyuki/core/compaction";
import type { Block, TextBlock } from "@haruyuki/protocol";

import { LocaleProvider } from "../../i18n/index.js";
import { ConversationFeedProvider, type ConversationFeedValue } from "../conversation-feed.js";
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

/** The preview one prepare answers, shaped as the engine describes it. */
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
function receipt(executed: boolean): CompactionPhase {
  return {
    kind: "receipt",
    receipt: {
      executed,
      foldedTopics: executed ? ["Greeting"] : [],
      messagesBefore: executed ? 4 : 0,
      messagesAfter: executed ? 3 : 0,
      requestedTitle: "Greeting",
    },
  };
}

/** A feed that shows `before`, and swaps to `after` when a reload answers. */
function Feed(props: {
  readonly before: readonly Block[];
  readonly after: readonly Block[];
  readonly reload: () => Promise<void>;
  readonly children: ReactElement;
}): ReactElement {
  const [blocks, setBlocks] = useState<readonly Block[]>(props.before);

  const value: ConversationFeedValue = {
    status: "ready",
    blocks,
    hasMore: false,
    loadOlder: async () => undefined,
    reload: async () => {
      await props.reload();
      setBlocks(props.after);
    },
    error: null,
  };

  return <ConversationFeedProvider value={value}>{props.children}</ConversationFeedProvider>;
}

/**
 * Mount the page with a fake feed and a transport that answers a commit.
 *
 * @param options the blocks before and after, and what the commit answers
 * @returns the spies the assertions read
 */
function renderPage(options: {
  readonly before: readonly Block[];
  readonly after: readonly Block[];
  readonly commitAnswers: CompactionPhase;
}): {
  readonly reload: ReturnType<typeof vi.fn>;
  readonly commit: ReturnType<typeof vi.fn>;
} {
  const reload = vi.fn(async () => undefined);
  const commit = vi.fn(async () => options.commitAnswers);

  const transport: ConversationTransport = {
    conversationId: "conv-1",
    send: () => Promise.resolve({ kind: "accepted" }),
    stop: () => undefined,
    readDraft: () => Promise.resolve(null),
    writeDraft: () => Promise.resolve(),
    compact: {
      prepare: () => Promise.resolve(PREVIEW),
      commit,
      cancel: () => Promise.resolve({ kind: "idle" }),
    } satisfies CompactionTransport,
  };

  const Component = conversationPage.component;

  render(
    <LocaleProvider locale="en">
      <ConversationTransportProvider value={transport}>
        <Feed before={options.before} after={options.after} reload={() => reload()}>
          <Component {...PAGE_PROPS} />
        </Feed>
      </ConversationTransportProvider>
    </LocaleProvider>,
  );

  return { reload, commit };
}

/**
 * Ask for a preview and confirm it, the way a reader does.
 *
 * @param user the fake pointer and keyboard
 */
async function compactThroughThePanel(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.type(screen.getByTestId("composer-input"), "/compact");
  await user.keyboard("{Enter}");

  await waitFor(() => expect(screen.getByRole("grid")).toBeTruthy());

  await user.click(screen.getByText("Greeting"));
  await user.click(screen.getByTestId("compaction-confirm"));
}

describe("the page after a compaction", () => {
  it("re-reads the history once and draws what the re-read returned", async () => {
    const user = userEvent.setup();

    const { reload, commit } = renderPage({
      before: [textBlock("m1", "Before the fold"), textBlock("m2", "Folded too")],
      after: [textBlock("m3", "After the fold")],
      commitAnswers: receipt(true),
    });

    await screen.findByText("Before the fold");

    await compactThroughThePanel(user);

    await waitFor(() => expect(commit).toHaveBeenCalledTimes(1));

    // One request per compaction, not one per render: the receipt is held so a
    // re-render of the page cannot ask again.
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));

    // The point of the reload is what the reader sees. The folded messages are
    // gone and the re-read page is drawn in their place.
    await waitFor(() => expect(screen.queryByText("Folded too")).toBeNull());
    expect(screen.getByText("After the fold")).toBeDefined();
  });

  it("does not re-read when the commit executed nothing", async () => {
    const user = userEvent.setup();

    const { reload } = renderPage({
      before: [textBlock("m1", "Before the fold")],
      after: [textBlock("m2", "After the fold")],
      commitAnswers: receipt(false),
    });

    await screen.findByText("Before the fold");

    await compactThroughThePanel(user);

    // Nothing was written, so there is nothing to re-read. A request here would
    // also let a refusal about a refresh of unchanged history reach the reader.
    await waitFor(() => expect(screen.getByTestId("compaction-receipt")).toBeDefined());
    expect(reload).not.toHaveBeenCalled();
  });

  it("does not re-read before any compaction", async () => {
    const { reload } = renderPage({
      before: [textBlock("m1", "Just reading")],
      after: [],
      commitAnswers: receipt(true),
    });

    await screen.findByText("Just reading");

    await act(async () => {
      await Promise.resolve();
    });

    expect(reload).not.toHaveBeenCalled();
  });
});
