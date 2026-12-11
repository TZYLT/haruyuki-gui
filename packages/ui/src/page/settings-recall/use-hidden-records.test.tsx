// @vitest-environment jsdom
/**
 * The hidden-record hook, driven through the reader it feeds.
 *
 * The hook's job beyond the four states is scope discipline: a late answer for
 * the previous agent must be dropped, an answer that mixes agents must be
 * refused, and a record for another agent must never be drawn under the selected
 * title.
 */

import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";

import { HiddenRecordsPanel } from "./hidden-records-panel.js";
import { useHiddenRecords } from "./use-hidden-records.js";
import { hiddenRecord, hiddenSummary } from "./test-fixtures.js";
import type { HiddenListResult, HiddenReadResult, HiddenRecordsActions } from "./types.js";

/** A promise whose settlement the test chooses. */
interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve: (value: T) => void;
}

/**
 * Build a deferred promise.
 *
 * @returns the promise and its resolver
 */
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });

  return { promise, resolve };
}

/**
 * Build the host's read-only actions with spies.
 *
 * @param overrides fields to replace
 * @returns the actions
 */
function actions(overrides: Partial<HiddenRecordsActions> = {}): HiddenRecordsActions {
  return {
    list: vi.fn(async () => ({ ok: true, conversations: [] }) as HiddenListResult),
    read: vi.fn(async () => ({ ok: true, conversation: hiddenRecord() }) as HiddenReadResult),
    ...overrides,
  };
}

/**
 * Render the hook through the panel.
 *
 * @param props the agent and actions
 * @returns the element
 */
function harness({
  agentId,
  currentActions,
  currentGeneration = 0,
}: {
  readonly agentId: string;
  readonly currentActions: HiddenRecordsActions;
  readonly currentGeneration?: number;
}): ReactElement {
  function Harness(): ReactElement {
    const controller = useHiddenRecords(agentId, currentActions, currentGeneration);

    return <HiddenRecordsPanel agentId={agentId} controller={controller} />;
  }

  return <Harness />;
}

describe("useHiddenRecords", () => {
  it("lists the selected agent's records and reads one on selection", async () => {
    const list = vi.fn(
      async () =>
        ({
          ok: true,
          conversations: [hiddenSummary({ id: "one", title: "First hidden" })],
        }) as HiddenListResult,
    );
    const read = vi.fn(
      async () => ({ ok: true, conversation: hiddenRecord({ id: "one" }) }) as HiddenReadResult,
    );

    render(harness({ agentId: "agent-a", currentActions: actions({ list, read }) }));

    const item = await screen.findByTestId("hidden-record-item");
    expect(list).toHaveBeenCalledWith("agent-a", 0);

    await userEvent.click(item);

    expect(await screen.findByTestId("message-block-list")).toBeTruthy();
    expect(read).toHaveBeenCalledWith("agent-a", "one", 0);
  });

  it("does not call the host when no agent is selected", () => {
    const list = vi.fn(async () => ({ ok: true, conversations: [] }) as HiddenListResult);
    render(harness({ agentId: "", currentActions: actions({ list }) }));

    expect(screen.getByTestId("hidden-no-agent")).toBeTruthy();
    expect(list).not.toHaveBeenCalled();
  });

  it("drops the previous agent's late list instead of drawing it under the new agent", async () => {
    const first = deferred<HiddenListResult>();
    const second = deferred<HiddenListResult>();
    const list = vi.fn((agentId: string) =>
      agentId === "agent-a" ? first.promise : second.promise,
    );
    const currentActions = actions({ list });

    const view = render(harness({ agentId: "agent-a", currentActions }));
    view.rerender(harness({ agentId: "agent-b", currentActions }));

    await waitFor(() => {
      expect(list).toHaveBeenCalledTimes(2);
    });

    await act(async () => {
      first.resolve({
        ok: true,
        conversations: [hiddenSummary({ agentId: "agent-a", title: "A hidden" })],
      });
      await first.promise;
    });

    expect(screen.queryByText("A hidden")).toBeNull();

    await act(async () => {
      second.resolve({
        ok: true,
        conversations: [hiddenSummary({ agentId: "agent-b", title: "B hidden" })],
      });
      await second.promise;
    });

    expect(await screen.findByText("B hidden")).toBeTruthy();
  });

  it("refuses a list that mixes agents", async () => {
    const list = vi.fn(
      async () =>
        ({
          ok: true,
          conversations: [
            hiddenSummary({ id: "one", agentId: "agent-a", title: "Mine" }),
            hiddenSummary({ id: "two", agentId: "agent-b", title: "Not mine" }),
          ],
        }) as HiddenListResult,
    );

    render(harness({ agentId: "agent-a", currentActions: actions({ list }) }));

    const error = await screen.findByTestId("hidden-list-error");

    expect(error.textContent).toContain("outside the requested scope");
    expect(screen.queryByText("Mine")).toBeNull();
    expect(screen.queryByText("Not mine")).toBeNull();
  });

  it("refuses a record another agent's read returned for the selected id", async () => {
    const list = vi.fn(
      async () =>
        ({
          ok: true,
          conversations: [hiddenSummary({ id: "one" })],
        }) as HiddenListResult,
    );
    const read = vi.fn(
      async () =>
        ({
          ok: true,
          conversation: hiddenRecord({ id: "one", agentId: "agent-b" }),
        }) as HiddenReadResult,
    );

    render(harness({ agentId: "agent-a", currentActions: actions({ list, read }) }));

    await userEvent.click(await screen.findByTestId("hidden-record-item"));

    const error = await screen.findByTestId("hidden-transcript-error");

    expect(error.textContent).toContain("outside the requested scope");
    expect(screen.queryByTestId("message-block-list")).toBeNull();
  });

  it("drops a previous agent's late record instead of drawing it after the switch", async () => {
    const pendingRecord = deferred<HiddenReadResult>();
    const list = vi.fn(
      async (agentId: string) =>
        ({
          ok: true,
          conversations: agentId === "agent-a" ? [hiddenSummary({ id: "one" })] : [],
        }) as HiddenListResult,
    );
    const read = vi.fn(() => pendingRecord.promise);
    const currentActions = actions({ list, read });

    const view = render(harness({ agentId: "agent-a", currentActions }));
    await userEvent.click(await screen.findByTestId("hidden-record-item"));

    view.rerender(harness({ agentId: "agent-b", currentActions }));
    await waitFor(() => {
      expect(list).toHaveBeenCalledWith("agent-b", 0);
    });

    await act(async () => {
      pendingRecord.resolve({
        ok: true,
        conversation: hiddenRecord({ id: "one", agentId: "agent-a" }),
      });
      await pendingRecord.promise;
    });

    expect(screen.queryByText("A hidden record, read-only.")).toBeNull();
    expect(screen.queryByTestId("message-block-list")).toBeNull();
    expect(screen.getByTestId("hidden-transcript-prompt")).toBeTruthy();
  });

  it("re-lists when the host generation changes, and clears the record it vouched for", async () => {
    const list = vi.fn(
      async () =>
        ({
          ok: true,
          conversations: [hiddenSummary({ id: "one", title: "First hidden" })],
        }) as HiddenListResult,
    );
    const read = vi.fn(
      async () => ({ ok: true, conversation: hiddenRecord({ id: "one" }) }) as HiddenReadResult,
    );
    const currentActions = actions({ list, read });

    const view = render(harness({ agentId: "agent-a", currentActions }));
    await userEvent.click(await screen.findByTestId("hidden-record-item"));
    expect(await screen.findByTestId("message-block-list")).toBeTruthy();

    // Same agent, new connection: the transcript was read over the old one.
    view.rerender(harness({ agentId: "agent-a", currentActions, currentGeneration: 1 }));

    await waitFor(() => {
      expect(list).toHaveBeenCalledWith("agent-a", 1);
    });
    await waitFor(() => {
      expect(screen.queryByTestId("message-block-list")).toBeNull();
    });
  });

  it("drops a list answer issued under a generation the host has left", async () => {
    const stale = deferred<HiddenListResult>();
    const fresh = deferred<HiddenListResult>();
    const list = vi
      .fn<(agentId: string, generation: number) => Promise<HiddenListResult>>()
      .mockImplementationOnce(() => stale.promise)
      .mockImplementationOnce(() => fresh.promise);
    const currentActions = actions({ list });

    const view = render(harness({ agentId: "agent-a", currentActions }));
    await waitFor(() => {
      expect(list).toHaveBeenCalledTimes(1);
    });

    view.rerender(harness({ agentId: "agent-a", currentActions, currentGeneration: 1 }));
    await waitFor(() => {
      expect(list).toHaveBeenCalledTimes(2);
    });

    await act(async () => {
      stale.resolve({
        ok: true,
        conversations: [hiddenSummary({ id: "stale", title: "From the old connection" })],
      });
      await stale.promise;
    });
    expect(screen.queryByText("From the old connection")).toBeNull();

    await act(async () => {
      fresh.resolve({
        ok: true,
        conversations: [hiddenSummary({ id: "live", title: "From this connection" })],
      });
      await fresh.promise;
    });
    expect(await screen.findByText("From this connection")).toBeTruthy();
  });
});

describe("paging and landing", () => {
  it("asks for the next page with the cursor it was given and appends it", async () => {
    const list = vi.fn(async (_agentId: string, _generation: number, after?: string | null) =>
      after === "cursor-1"
        ? ({
            ok: true,
            conversations: [hiddenSummary({ id: "two", title: "Second page" })],
            nextCursor: null,
          } as HiddenListResult)
        : ({
            ok: true,
            conversations: [hiddenSummary({ id: "one", title: "First page" })],
            nextCursor: "cursor-1",
          } as HiddenListResult),
    );

    render(harness({ agentId: "agent-a", currentActions: actions({ list }) }));

    expect(await screen.findByText("First page")).toBeTruthy();
    await userEvent.click(screen.getByTestId("hidden-load-more"));

    expect(await screen.findByText("Second page")).toBeTruthy();
    expect(screen.getByText("First page")).toBeTruthy();
    expect(list).toHaveBeenLastCalledWith("agent-a", 0, "cursor-1");
  });

  it("ends the paging when the same page comes back instead of drawing it twice", async () => {
    const page = {
      ok: true,
      conversations: [hiddenSummary({ id: "one", title: "First page" })],
      nextCursor: "cursor-1",
    } as HiddenListResult;
    const list = vi.fn(async () => page);

    render(harness({ agentId: "agent-a", currentActions: actions({ list }) }));

    await screen.findByText("First page");
    await userEvent.click(screen.getByTestId("hidden-load-more"));

    expect(await screen.findByTestId("hidden-load-more-error")).toBeTruthy();
    expect(screen.getAllByTestId("hidden-record-item")).toHaveLength(1);
    expect(screen.queryByTestId("hidden-load-more")).toBeNull();
  });

  it("opens the record a landing names", async () => {
    const read = vi.fn(
      async () => ({ ok: true, conversation: hiddenRecord({ id: "one" }) }) as HiddenReadResult,
    );
    const list = vi.fn(
      async () =>
        ({
          ok: true,
          conversations: [hiddenSummary({ id: "one" }), hiddenSummary({ id: "two" })],
          nextCursor: null,
        }) as HiddenListResult,
    );

    render(
      harness({
        agentId: "agent-a",
        currentActions: actions({ list, read, target: { conversationId: "one" } }),
      }),
    );

    await waitFor(() => {
      expect(read).toHaveBeenCalledWith("agent-a", "one", 0);
    });
    expect(await screen.findByTestId("message-block-list")).toBeTruthy();
  });

  it("falls back to origin and time when the landing names only a run", async () => {
    const startedAt = 1_790_000_000_000;
    const read = vi.fn(
      async () =>
        ({ ok: true, conversation: hiddenRecord({ id: "run-record" }) }) as HiddenReadResult,
    );
    const list = vi.fn(
      async () =>
        ({
          ok: true,
          conversations: [
            hiddenSummary({ id: "other", origin: "dream", startedAt: startedAt + 3_600_000 }),
            hiddenSummary({ id: "run-record", origin: "dream", startedAt }),
          ],
          nextCursor: null,
        }) as HiddenListResult,
    );

    render(
      harness({
        agentId: "agent-a",
        currentActions: actions({
          list,
          read,
          target: { runId: "run-1", origin: "dream", startedAt },
        }),
      }),
    );

    await waitFor(() => {
      expect(read).toHaveBeenCalledWith("agent-a", "run-record", 0);
    });
  });

  it("says why a landing found no record instead of leaving the list silent", async () => {
    const list = vi.fn(
      async () =>
        ({ ok: true, conversations: [hiddenSummary()], nextCursor: null }) as HiddenListResult,
    );

    render(
      harness({
        agentId: "agent-a",
        currentActions: actions({ list, target: { conversationId: "deleted" } }),
      }),
    );

    expect((await screen.findByTestId("hidden-target-missing")).textContent).toContain(
      "it may have been deleted",
    );
  });

  it("draws the plain list when the host filled no target", async () => {
    const read = vi.fn(
      async () => ({ ok: true, conversation: hiddenRecord() }) as HiddenReadResult,
    );
    const list = vi.fn(
      async () =>
        ({
          ok: true,
          conversations: [hiddenSummary({ id: "one" })],
          nextCursor: null,
        }) as HiddenListResult,
    );

    render(harness({ agentId: "agent-a", currentActions: actions({ list, read }) }));

    expect(await screen.findByTestId("hidden-record-item")).toBeTruthy();
    expect(screen.queryByTestId("hidden-target-missing")).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });
});
