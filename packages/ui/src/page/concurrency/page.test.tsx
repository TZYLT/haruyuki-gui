// @vitest-environment jsdom
/**
 * The concurrent-work page as a host mounts it, and the read-only transcript it
 * opens.
 *
 * Three things are asserted here that the sections cannot prove on their own:
 *
 * - the definition names the frozen catalogue's id and a real icon and title key,
 *   so a shell can register it without inventing any of the three;
 * - a transcript read opens the existing overlay with the host's run, and that
 *   overlay contains **no input, no send control and no approval bar** -- the
 *   absence of a composer is the whole promise of the panel, and absence is the
 *   kind of fact a later change reverses silently;
 * - an answer that arrives after the reader closed the panel is dropped instead of
 *   reopening it, because a panel that reopens itself is a panel the reader cannot
 *   dismiss.
 */

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { textBlock } from "../message/test-fixtures.js";
import { PAGE_IDS } from "../contract.js";
import type { PageProps } from "../types.js";

import type {
  ConcurrencyPageInjection,
  QueueRemovalOutcome,
  SubagentRunView,
  TranscriptReading,
} from "./contract.js";
import { concurrencyTranslator } from "./copy.js";
import { concurrencyPage, ConcurrencyPage } from "./page.js";
import { ConcurrencyPageProvider } from "./provider.js";

const copy = concurrencyTranslator();

/** The props the frame passes every page. */
const PAGE_PROPS: PageProps = {
  instanceId: "concurrency-1",
  params: {},
  active: true,
  visible: true,
  setTitle: () => undefined,
  setBadge: () => undefined,
  openPage: () => "next",
  close: () => undefined,
};

/** One run, with the fields a test asked for. */
function run(overrides: Partial<SubagentRunView> = {}): SubagentRunView {
  return {
    subagentId: "sub-1",
    label: "reviewer",
    status: "running",
    depth: 0,
    totalTokens: 1_200,
    durationMs: 4_000,
    error: null,
    ...overrides,
  };
}

/** One injection, with everything a case did not override drawn from the baseline. */
function injection(overrides: Partial<ConcurrencyPageInjection> = {}): ConcurrencyPageInjection {
  return {
    queue: { kind: "ready", turns: [] },
    subagents: { kind: "ready", runs: [run()] },
    copy,
    ...overrides,
  };
}

/**
 * Mount the page inside its injection boundary.
 *
 * @param value what the host supplies
 * @returns the render result
 */
function draw(value: ConcurrencyPageInjection) {
  return render(
    <ConcurrencyPageProvider value={value}>
      <ConcurrencyPage {...PAGE_PROPS} />
    </ConcurrencyPageProvider>,
  );
}

/** A promise the test settles by hand. */
function deferred<T>(): { readonly promise: Promise<T>; readonly settle: (value: T) => void } {
  let settle: (value: T) => void = () => undefined;
  const promise = new Promise<T>((resolve) => {
    settle = resolve;
  });

  return { promise, settle };
}

/** The runs a transcript read answers with. */
const TRANSCRIPT: TranscriptReading = {
  ok: true,
  runs: [
    {
      subagentId: "sub-1",
      label: "reviewer",
      state: "ready",
      blocks: [textBlock({ text: "The checks pass." })],
    },
  ],
  selectedId: "sub-1",
};

describe("the page definition", () => {
  it("names the catalogue's page id and the catalogue's own words", () => {
    expect(concurrencyPage.id).toBe("concurrency");
    expect(PAGE_IDS).toContain(concurrencyPage.id);
    expect(concurrencyPage.titleKey).toBe("page.workspace.sidebar.concurrency");
    expect(concurrencyPage.icon).toBe("clock");
    expect(typeof concurrencyPage.component).toBe("function");
  });
});

describe("the page draws both readings", () => {
  it("shows the run rows and the queued turns a host handed over", () => {
    draw(
      injection({
        queue: { kind: "ready", turns: [{ itemId: "q-1", text: "run the checks", paused: false }] },
      }),
    );

    expect(screen.getByTestId("subagents-list").textContent).toContain("reviewer");
    // The page opens the queue list: it is the page's primary content, not a
    // footer disclosure the reader has to find first.
    expect(screen.getAllByTestId("queue-row")).toHaveLength(1);
    expect(screen.getByText("run the checks")).toBeTruthy();
  });

  it("draws the queue empty state and the run empty state independently", () => {
    draw(
      injection({
        queue: { kind: "ready", turns: [] },
        subagents: { kind: "ready", runs: [] },
      }),
    );

    expect(screen.getByTestId("queue-empty")).toBeTruthy();
    expect(screen.getByTestId("subagents-empty")).toBeTruthy();
  });

  it("re-reads the queue through the page after a removal", async () => {
    const removeQueuedTurn = vi.fn((): Promise<QueueRemovalOutcome> =>
      Promise.resolve({ kind: "removed", disposition: "dequeued" }),
    );
    const refreshQueue = vi.fn();

    draw(
      injection({
        queue: { kind: "ready", turns: [{ itemId: "q-1", text: "run the checks", paused: false }] },
        removeQueuedTurn,
        refreshQueue,
      }),
    );

    fireEvent.click(screen.getByTestId("queue-remove"));

    await waitFor(() => expect(refreshQueue).toHaveBeenCalledTimes(1));
    expect(removeQueuedTurn).toHaveBeenCalledWith("q-1");
    expect(screen.getByTestId("queue-notice").textContent).toContain(
      copy("page.concurrency.queue.removedDequeued"),
    );
  });

  it("draws the next reading the host hands over, not an optimistic removal", async () => {
    const removeQueuedTurn = vi.fn((): Promise<QueueRemovalOutcome> =>
      Promise.resolve({ kind: "removed", disposition: "dequeued" }),
    );
    const value = injection({
      queue: { kind: "ready", turns: [{ itemId: "q-1", text: "run the checks", paused: false }] },
      removeQueuedTurn,
    });
    const view = draw(value);

    fireEvent.click(screen.getByTestId("queue-remove"));
    await waitFor(() => expect(screen.getByTestId("queue-notice")).toBeTruthy());

    view.rerender(
      <ConcurrencyPageProvider value={{ ...value, queue: { kind: "ready", turns: [] } }}>
        <ConcurrencyPage {...PAGE_PROPS} />
      </ConcurrencyPageProvider>,
    );

    expect(screen.getByTestId("queue-empty")).toBeTruthy();
    expect(screen.queryAllByTestId("queue-row")).toHaveLength(0);
    // The receipt outlives the list: the reading that proves the removal must not
    // erase the sentence that said what the removal did.
    expect(screen.getByTestId("queue-notice").textContent).toContain(
      copy("page.concurrency.queue.removedDequeued"),
    );
  });
});

describe("the transcript entry opens the read-only panel", () => {
  it("draws the host's runs and offers no way to write into them", async () => {
    const readTranscript = vi.fn((): Promise<TranscriptReading> => Promise.resolve(TRANSCRIPT));

    draw(injection({ readTranscript }));

    fireEvent.click(screen.getByTestId("subagent-transcript-entry"));

    await waitFor(() => expect(screen.getByTestId("subagent-transcript")).toBeTruthy());
    expect(readTranscript).toHaveBeenCalledWith("sub-1");

    const panel = screen.getByTestId("subagent-transcript-panel");

    expect(within(panel).getByText("The checks pass.")).toBeTruthy();
    expect(panel.querySelectorAll("textarea, input")).toHaveLength(0);
    expect(within(panel).queryAllByRole("textbox")).toHaveLength(0);
    expect(within(panel).queryAllByRole("combobox")).toHaveLength(0);
    expect(
      within(panel).queryAllByRole("button", { name: /send|approv|allow|deny|submit/i }),
    ).toHaveLength(0);
    expect(panel.querySelectorAll('[data-testid*="approval"]')).toHaveLength(0);

    fireEvent.click(screen.getByTestId("transcript-close"));
    expect(screen.queryByTestId("subagent-transcript")).toBeNull();
  });

  it("waits on the host's read and then draws the runs", async () => {
    const pending = deferred<TranscriptReading>();

    draw(injection({ readTranscript: () => pending.promise }));

    fireEvent.click(screen.getByTestId("subagent-transcript-entry"));

    expect(screen.getByTestId("transcript-loading")).toBeTruthy();

    pending.settle(TRANSCRIPT);

    await waitFor(() => expect(screen.getByText("The checks pass.")).toBeTruthy());
  });

  it("draws a failed read's sentence and retries it through the host", async () => {
    const readTranscript = vi
      .fn<(subagentId: string) => Promise<TranscriptReading>>()
      .mockResolvedValueOnce({
        ok: false,
        failure: { kind: "engine", message: "no", engineText: "the run expired" },
      })
      .mockResolvedValueOnce(TRANSCRIPT);

    draw(injection({ readTranscript }));

    fireEvent.click(screen.getByTestId("subagent-transcript-entry"));

    await waitFor(() => expect(screen.getByText("the run expired")).toBeTruthy());

    fireEvent.click(screen.getByTestId("transcript-retry"));

    await waitFor(() => expect(screen.getByText("The checks pass.")).toBeTruthy());
    expect(readTranscript).toHaveBeenCalledTimes(2);
  });

  it("drops an answer for a panel the reader already closed", async () => {
    const pending = deferred<TranscriptReading>();

    draw(injection({ readTranscript: () => pending.promise }));

    fireEvent.click(screen.getByTestId("subagent-transcript-entry"));
    fireEvent.click(screen.getByTestId("transcript-close"));

    pending.settle(TRANSCRIPT);

    await waitFor(() => expect(screen.queryByTestId("subagent-transcript")).toBeNull());
  });
});
