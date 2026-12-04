// @vitest-environment jsdom
/**
 * The compaction surface as one conversation page holds it.
 *
 * What this exercises is the seam the individual pieces cannot prove on their
 * own: the word is read by the page, the page asks through its transport, the
 * transport's answer reaches a store, and the store's phase reaches the panel in
 * the footer. Each of those has its own tests; the failure this file exists to
 * catch is the one where all four are right and still do not meet.
 */

import { describe, expect, it, vi } from "vitest";

import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type { CompactionBlockView, CompactionPhase } from "@haruyuki/core/compaction";

import { LocaleProvider } from "../../i18n/index.js";
import { Composer } from "../composer/index.js";
import { createDraftShare } from "../drafts/index.js";
import type { CompactionBlockSelection } from "../compaction/index.js";
import type { CompactionTransport, ConversationTransport } from "../conversation-transport.js";
import { useCompactionRequest, useConversationCompaction } from "./conversation-compaction.js";
import { useConversationLive } from "./conversation-live.js";
import { CompactionPanel } from "../compaction/index.js";

/**
 * One preview row that also carries the message it keeps.
 *
 * The shared view is being extended with that identity, and the store reads it
 * without the type naming it yet; a fixture attaches it the way a build that
 * carries the field delivers it.
 */
function withIdentity(row: CompactionBlockView, boundaryMessageId: string): CompactionBlockView {
  return { ...row, boundaryMessageId } as CompactionBlockView;
}

/** One preview phase, so its own table can be read back by the tests. */
type PreviewPhase = Extract<CompactionPhase, { kind: "preview" }>;

/** The preview one prepare answers, shaped as the engine describes it. */
const PREVIEW: PreviewPhase = {
  kind: "preview",
  preview: {
    prepareId: "prep-1",
    model: "deepseek/deepseek-flash",
    overview: "## Open threads",
    blocks: [
      withIdentity(
        {
          index: 3,
          title: "First block",
          createdBy: "agent",
          messageCount: 4,
          tokens: 912,
          startsAt: "2026-11-25T10:00:00.000Z",
          sparse: false,
        },
        "msg-3",
      ),
      withIdentity(
        {
          index: 7,
          title: "Second block",
          createdBy: "user",
          messageCount: 1,
          tokens: 120,
          startsAt: "2026-11-25T10:30:00.000Z",
          sparse: true,
        },
        "msg-7",
      ),
    ],
    suggestionIndex: 3,
    degraded: null,
  },
};

/** The same preview as a build without the row identity delivers it. */
const UNIDENTIFIED_PREVIEW: PreviewPhase = {
  kind: "preview",
  preview: {
    ...PREVIEW.preview,
    blocks: PREVIEW.preview.blocks.map((row) => ({
      index: row.index,
      title: row.title,
      createdBy: row.createdBy,
      messageCount: row.messageCount,
      tokens: row.tokens,
      startsAt: row.startsAt,
      sparse: row.sparse,
    })),
  },
};

/** What one compaction transport was asked to do. */
interface Calls {
  readonly prepare: { conversationId: string }[];
  readonly commit: { conversationId: string; prepareId: string; blockIndex?: number }[];
  readonly cancel: { conversationId: string; prepareId: string }[];
}

/** A transport that answers whatever the test says, and records the asks. */
function makeCompaction(answer: () => Promise<CompactionPhase>): {
  readonly transport: CompactionTransport;
  readonly calls: Calls;
} {
  const calls: Calls = { prepare: [], commit: [], cancel: [] };

  return {
    calls,
    transport: {
      prepare: (target) => {
        calls.prepare.push({ conversationId: target.conversationId });

        return answer();
      },
      commit: (target) => {
        calls.commit.push(target as Calls["commit"][number]);

        return answer();
      },
      cancel: (target) => {
        calls.cancel.push(target as Calls["cancel"][number]);

        return answer();
      },
    },
  };
}

/** The receipt one commit answers, shaped as the engine describes it. */
const RECEIPT: CompactionPhase = {
  kind: "receipt",
  receipt: {
    executed: true,
    foldedTopics: ["First block"],
    messagesBefore: 8,
    messagesAfter: 7,
    requestedTitle: "Second block",
  },
};

/** A transport that answers prepare and commit with different phases. */
function makeSteppedCompaction(prepared: PreviewPhase = PREVIEW): {
  readonly transport: CompactionTransport;
  readonly calls: Calls;
} {
  const calls: Calls = { prepare: [], commit: [], cancel: [] };

  return {
    calls,
    transport: {
      prepare: (target) => {
        calls.prepare.push({ conversationId: target.conversationId });

        return Promise.resolve(prepared);
      },
      commit: (target) => {
        calls.commit.push(target as Calls["commit"][number]);

        return Promise.resolve(RECEIPT);
      },
      cancel: (target) => {
        calls.cancel.push(target as Calls["cancel"][number]);

        return Promise.resolve({ kind: "idle" });
      },
    },
  };
}

/** Read the drawn preview row that carries a given engine index. */
function previewRowOf(blockIndex: number): HTMLElement {
  const row = screen
    .getAllByTestId("compaction-preview-row")
    .find((candidate) => candidate.getAttribute("data-block-index") === String(blockIndex));

  if (row === undefined) {
    throw new Error(`no drawn row carries data-block-index ${String(blockIndex)}`);
  }

  return row;
}

/** One page: the live hook, the compaction surface and the footer stack. */
function Page(props: {
  readonly compaction: CompactionTransport;
  readonly conversationId: string | null;
}): React.ReactElement {
  const transport: ConversationTransport = {
    conversationId: props.conversationId,
    send: () => Promise.resolve({ kind: "accepted" }),
    stop: () => undefined,
    readDraft: () => Promise.resolve(null),
    writeDraft: () => Promise.resolve(),
    compact: props.compaction,
  };

  const drafts = createDraftShare();

  return (
    <LocaleProvider locale="en">
      <Harness transport={transport} drafts={drafts} conversationId={props.conversationId} />
    </LocaleProvider>
  );
}

/** The page's own wiring, written the way the real page writes it. */
function Harness(props: {
  readonly transport: ConversationTransport;
  readonly drafts: ReturnType<typeof createDraftShare>;
  readonly conversationId: string | null;
}): React.ReactElement {
  const compaction = useConversationCompaction(props.transport.compact, props.conversationId);

  const live = useConversationLive(
    {
      conversationId: props.conversationId,
      send: props.transport.send,
      stop: props.transport.stop,
      readDraft: props.transport.readDraft,
      writeDraft: props.transport.writeDraft,
      drafts: props.drafts,
      onCompaction: compaction.prepare,
      compactionBusy: compaction.busy,
    },
    [],
  );

  return (
    <div>
      <CompactionPanel
        phase={compaction.phase}
        onConfirm={compaction.commit}
        onCancel={compaction.cancel}
        onRetry={compaction.prepare}
        onReprepare={compaction.prepare}
      />
      <Composer
        value={live.draft}
        onChange={live.setDraft}
        onSend={live.submit}
        onStop={live.composer.stop}
        state={live.composer.state}
        locked={live.locked}
      />
    </div>
  );
}

describe("the compaction entry on a page", () => {
  it("asks for a preview when the reader types the word, and draws it", async () => {
    const user = userEvent.setup();
    const { transport, calls } = makeCompaction(() => Promise.resolve(PREVIEW));

    render(<Page compaction={transport} conversationId="conv-1" />);

    await user.type(screen.getByTestId("composer-input"), "/compact");
    await user.keyboard("{Enter}");

    await waitFor(() => {
      expect(calls.prepare).toEqual([{ conversationId: "conv-1" }]);
    });

    // The phase the transport answered reaches the panel in the footer: this is
    // the whole point of the seam, and every hop before it is tested elsewhere.
    await waitFor(() => {
      expect(screen.getByRole("grid")).toBeTruthy();
    });

    // The panel is a preview, not a receipt or an outcome: the table only exists
    // in the state a reader can still act on.
    expect(document.querySelector('[data-state="preview"]')).not.toBeNull();
  });

  it("never sends the word as a message", async () => {
    const user = userEvent.setup();
    const { transport } = makeCompaction(() => Promise.resolve(PREVIEW));
    const sent: string[] = [];

    const original = transport.prepare;

    // A send would land here; the word must not.
    const spy = vi.fn(async () => {
      sent.push("sent");

      return { kind: "accepted" as const };
    });

    render(
      <LocaleProvider locale="en">
        <HarnessWithSend transport={transport} sent={spy} />
      </LocaleProvider>,
    );

    await user.type(screen.getByTestId("composer-input"), "/compact");
    await user.keyboard("{Enter}");

    await waitFor(() => {
      expect(spy).not.toHaveBeenCalled();
    });

    expect(original).toBeDefined();
    expect(sent).toEqual([]);
  });

  it("leaves the box read-only while a prepare is in flight", async () => {
    const user = userEvent.setup();
    let settle: ((phase: CompactionPhase) => void) | undefined;

    const { transport } = makeCompaction(
      () =>
        new Promise<CompactionPhase>((resolve) => {
          settle = resolve;
        }),
    );

    render(<Page compaction={transport} conversationId="conv-1" />);

    await user.type(screen.getByTestId("composer-input"), "/compact");
    await user.keyboard("{Enter}");

    await waitFor(() => {
      expect(screen.getByTestId("composer-input").hasAttribute("readonly")).toBe(true);
    });

    await act(async () => {
      settle?.(PREVIEW);
    });

    // A preview is the reader's turn: the box comes back once the engine is done.
    await waitFor(() => {
      expect(screen.getByTestId("composer-input").hasAttribute("readonly")).toBe(false);
    });
  });

  it("sends the row the reader picked, not the row it is drawn at", async () => {
    const user = userEvent.setup();
    const { transport, calls } = makeCompaction(() => Promise.resolve(PREVIEW));

    render(<Page compaction={transport} conversationId="conv-1" />);

    await user.type(screen.getByTestId("composer-input"), "/compact");
    await user.keyboard("{Enter}");

    await waitFor(() => {
      expect(screen.getByRole("grid")).toBeTruthy();
    });

    // The second row carries index 7 while sitting at position 1: a commit that
    // sent the position would fold a different block, and nothing on screen
    // would say so.
    await user.click(screen.getByText("Second block"));
    await user.click(screen.getByTestId("compaction-confirm"));

    await waitFor(() => {
      expect(calls.commit).toEqual([
        { conversationId: "conv-1", prepareId: "prep-1", blockIndex: 7 },
      ]);
    });
  });
});

describe("the cut point a command names", () => {
  it("opens the preview at the row that message names, and writes nothing yet", async () => {
    const user = userEvent.setup();
    const { transport, calls } = makeSteppedCompaction();

    render(
      <LocaleProvider locale="en">
        <NamedRowHarness
          transport={transport}
          conversationId="conv-1"
          selection={{ number: 2, boundaryMessageId: "msg-7" }}
        />
      </LocaleProvider>,
    );

    // The command run is the stand-in for the parse hop: the command names the
    // block it read by the message that block keeps, and the page asks for a
    // preview with that message's row selected. Nothing is committed by the ask.
    await user.click(screen.getByTestId("compaction-command-row"));

    await waitFor(() => {
      expect(calls.prepare).toEqual([{ conversationId: "conv-1" }]);
    });
    await waitFor(() => {
      expect(document.querySelector('[data-state="preview"]')).not.toBeNull();
    });

    expect(previewRowOf(7).getAttribute("data-selected")).toBe("true");
    expect(previewRowOf(3).getAttribute("data-selected")).toBeNull();
    expect(calls.commit).toHaveLength(0);
  });

  it("locates the named block by its message, not by the number read earlier", async () => {
    const user = userEvent.setup();
    const { transport } = makeSteppedCompaction();

    render(
      <LocaleProvider locale="en">
        <NamedRowHarness
          transport={transport}
          conversationId="conv-1"
          selection={{ number: 1, boundaryMessageId: "msg-7" }}
        />
      </LocaleProvider>,
    );

    await user.click(screen.getByTestId("compaction-command-row"));

    // The preview renumbered the table: the block read as row 1 is drawn at row
    // 7, and the identity is what decides which one is selected.
    await waitFor(() => {
      expect(previewRowOf(7).getAttribute("data-selected")).toBe("true");
    });
    expect(previewRowOf(3).getAttribute("data-selected")).toBeNull();
  });

  it("commits the named row only after the confirmation, and draws the receipt", async () => {
    const user = userEvent.setup();
    const { transport, calls } = makeSteppedCompaction();

    render(
      <LocaleProvider locale="en">
        <NamedRowHarness
          transport={transport}
          conversationId="conv-1"
          selection={{ number: 2, boundaryMessageId: "msg-7" }}
        />
      </LocaleProvider>,
    );

    await user.click(screen.getByTestId("compaction-command-row"));
    await waitFor(() => {
      expect(previewRowOf(7).getAttribute("data-selected")).toBe("true");
    });

    expect(calls.commit).toHaveLength(0);

    await user.click(screen.getByTestId("compaction-confirm"));

    await waitFor(() => {
      expect(calls.commit).toEqual([
        { conversationId: "conv-1", prepareId: "prep-1", blockIndex: 7 },
      ]);
    });

    // The receipt is the visible result: the reader is told the compaction ran,
    // and the named row is reported as the cut they asked for.
    await waitFor(() => {
      expect(document.querySelector('[data-state="receipt"]')).not.toBeNull();
    });
    expect(screen.getByTestId("compaction-outcome").textContent).toBe("Compaction complete");
    expect(screen.getByTestId("compaction-requested-title").textContent).toBe(
      "Your chosen cut: Second block",
    );
  });

  it("refuses a block the preview no longer carries, and releases the preview", async () => {
    const user = userEvent.setup();
    const { transport, calls } = makeSteppedCompaction();

    render(
      <LocaleProvider locale="en">
        <NamedRowHarness
          transport={transport}
          conversationId="conv-1"
          selection={{ number: 1, boundaryMessageId: "msg-gone" }}
        />
      </LocaleProvider>,
    );

    await user.click(screen.getByTestId("compaction-command-row"));

    await waitFor(() => {
      expect(document.querySelector('[data-state="failed"]')).not.toBeNull();
    });

    // Nothing was committed, the handle was released, and the reader is told the
    // cut point is not in this preview rather than silently given another one.
    expect(calls.commit).toHaveLength(0);
    expect(calls.cancel).toEqual([{ conversationId: "conv-1", prepareId: "prep-1" }]);
    expect(screen.getByTestId("compaction-outcome").textContent).toBe(
      "That cut point is not in this preview",
    );
  });

  it("refuses when the preview carries no row identity, instead of guessing a row", async () => {
    const user = userEvent.setup();
    const { transport, calls } = makeSteppedCompaction(UNIDENTIFIED_PREVIEW);

    render(
      <LocaleProvider locale="en">
        <NamedRowHarness
          transport={transport}
          conversationId="conv-1"
          selection={{ number: 2, boundaryMessageId: "msg-7" }}
        />
      </LocaleProvider>,
    );

    await user.click(screen.getByTestId("compaction-command-row"));

    await waitFor(() => {
      expect(document.querySelector('[data-state="failed"]')).not.toBeNull();
    });

    // A view without identities is the pre-extension guard: no row can be
    // located, so no row is selected, nothing is committed, and the preview is
    // dropped rather than drawn with a guess.
    expect(calls.commit).toHaveLength(0);
    expect(calls.cancel).toEqual([{ conversationId: "conv-1", prepareId: "prep-1" }]);
    expect(screen.queryAllByTestId("compaction-preview-row")).toHaveLength(0);
  });

  it("asks the engine nothing when the selection has no usable identity", async () => {
    const user = userEvent.setup();
    const { transport, calls } = makeSteppedCompaction();

    render(
      <LocaleProvider locale="en">
        <NamedRowHarness
          transport={transport}
          conversationId="conv-1"
          selection={{ number: 2, boundaryMessageId: "  " }}
        />
      </LocaleProvider>,
    );

    await user.click(screen.getByTestId("compaction-command-row"));

    // The selection cannot name a segment, and a request without one would be
    // answered by the rate: no preview was asked for, and the page stays idle so
    // the caller can keep the reader's input and explain.
    expect(screen.queryByTestId("compaction-panel")).toBeNull();
    expect(calls.prepare).toHaveLength(0);
    expect(calls.commit).toHaveLength(0);
  });
});

describe("the host's compaction request", () => {
  it("is answered when the conversation binds, not spent before it exists", async () => {
    const { transport, calls } = makeCompaction(() => Promise.resolve(PREVIEW));
    const draw = (conversationId: string | null) => (
      <LocaleProvider locale="en">
        <RequestHarness transport={transport} conversationId={conversationId} />
      </LocaleProvider>
    );

    const { rerender } = render(draw(null));

    // There is nothing to compact yet, so the ask was not performed: recording it
    // as answered here is what swallowed the request when the id arrived later.
    expect(calls.prepare).toEqual([]);

    rerender(draw("conv-1"));

    await waitFor(() => {
      expect(calls.prepare).toEqual([{ conversationId: "conv-1" }]);
    });

    rerender(draw("conv-1"));

    // The request is still one event: the render after the ask is not a second.
    expect(calls.prepare).toHaveLength(1);
  });
});

/** A page that carries only the host's compaction request, for the late-binding case. */
function RequestHarness(props: {
  readonly transport: CompactionTransport;
  readonly conversationId: string | null;
}): React.ReactElement {
  const compaction = useConversationCompaction(props.transport, props.conversationId);

  useCompactionRequest("preview", compaction.prepare);

  return <span data-testid="phase">{compaction.phase.kind}</span>;
}

/** A page whose command run names a cut point before the preview exists. */
function NamedRowHarness(props: {
  readonly transport: CompactionTransport;
  readonly conversationId: string | null;
  readonly selection: CompactionBlockSelection;
}): React.ReactElement {
  const compaction = useConversationCompaction(props.transport, props.conversationId);

  return (
    <div>
      {/* The command run is the seam the shared parser will call; the page itself
          asks its store for a preview with this block selected. */}
      <button
        type="button"
        data-testid="compaction-command-row"
        onClick={() => {
          compaction.prepare(props.selection);
        }}
      >
        run the cut-point command
      </button>
      <CompactionPanel
        phase={compaction.phase}
        preselectIndex={compaction.preselectedBlockIndex}
        onConfirm={compaction.commit}
        onCancel={compaction.cancel}
        onRetry={compaction.prepare}
        onReprepare={compaction.prepare}
      />
    </div>
  );
}

/** A page whose send is observable, for the "not a message" assertion. */
function HarnessWithSend(props: {
  readonly transport: CompactionTransport;
  readonly sent: () => Promise<{ kind: "accepted" }>;
}): React.ReactElement {
  const compaction = useConversationCompaction(props.transport, "conv-1");

  const live = useConversationLive(
    {
      conversationId: "conv-1",
      send: props.sent,
      stop: () => undefined,
      readDraft: () => Promise.resolve(null),
      writeDraft: () => Promise.resolve(),
      drafts: createDraftShare(),
      onCompaction: compaction.prepare,
      compactionBusy: compaction.busy,
    },
    [],
  );

  return (
    <div>
      <CompactionPanel
        phase={compaction.phase}
        onConfirm={compaction.commit}
        onCancel={compaction.cancel}
        onRetry={compaction.prepare}
        onReprepare={compaction.prepare}
      />
      <Composer
        value={live.draft}
        onChange={live.setDraft}
        onSend={live.submit}
        onStop={live.composer.stop}
        state={live.composer.state}
        locked={live.locked}
      />
    </div>
  );
}
