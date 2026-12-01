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

import type { CompactionPhase } from "@haruyuki/core/compaction";

import { LocaleProvider } from "../../i18n/index.js";
import { Composer } from "../composer/index.js";
import { createDraftShare } from "../drafts/index.js";
import type { CompactionTransport, ConversationTransport } from "../conversation-transport.js";
import { useCompactionRequest, useConversationCompaction } from "./conversation-compaction.js";
import { useConversationLive } from "./conversation-live.js";
import { CompactionPanel } from "../compaction/index.js";

/** The preview one prepare answers, shaped as the engine describes it. */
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
      {
        index: 7,
        title: "Second block",
        createdBy: "user",
        messageCount: 1,
        tokens: 120,
        startsAt: "2026-11-25T10:30:00.000Z",
        sparse: true,
      },
    ],
    suggestionIndex: 3,
    degraded: null,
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
