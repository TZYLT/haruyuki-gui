// @vitest-environment jsdom
/**
 * The schedule page's run-history panel.
 *
 * The panel is the read that settles an ambiguous trigger, so the cases pin what
 * it may and may not claim: the engine's entries and its own sentences are drawn
 * verbatim, an entry without an outcome says so, paging follows the engine's
 * `hasMore`/`nextOffset` instead of assuming the log ended, and a task the engine
 * paused for repeated failures says who paused it.
 */

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { LocaleProvider } from "../../i18n/index.js";
import { createSchedulePageTranslate } from "./copy.js";
import { ScheduleRunHistoryPanel } from "./run-history.js";
import type {
  SchedulePageActions,
  SchedulePageFailure,
  SchedulePageRunEntry,
  SchedulePageRunPage,
  SchedulePageTask,
} from "./types.js";

const t = createSchedulePageTranslate();

/** The task whose log is drawn. */
function taskOf(overrides: Partial<SchedulePageTask> = {}): SchedulePageTask {
  return {
    id: "task-1",
    name: "morning brief",
    cron: "0 9 * * *",
    timezone: "Asia/Shanghai",
    type: "prompt",
    target: { kind: "new", hidden: false },
    permission: "standard",
    status: "active",
    pausedReason: null,
    nextRun: { state: "derived", at: "2026-01-02T01:00:00.000Z", readVia: "list" },
    lastRun: null,
    edit: null,
    ...overrides,
  };
}

/** One run-log entry, with every field a case does not set made quiet. */
function entryOf(overrides: Partial<SchedulePageRunEntry> = {}): SchedulePageRunEntry {
  return {
    ts: 1_766_000_000_000,
    status: "ok",
    outcome: null,
    runOutcome: "success",
    reason: null,
    error: null,
    summary: null,
    runId: null,
    durationMs: null,
    host: null,
    conversationId: null,
    agentId: null,
    queueItemId: null,
    ...overrides,
  };
}

/** One page, in the engine's own paging shape. */
function pageOf(
  entries: readonly SchedulePageRunEntry[],
  overrides: Partial<SchedulePageRunPage> = {},
): SchedulePageRunPage {
  return {
    entries,
    total: entries.length,
    offset: 0,
    limit: 20,
    hasMore: false,
    nextOffset: null,
    ...overrides,
  };
}

/** Render the panel over one read. */
function renderPanel(
  runs: NonNullable<SchedulePageActions["runs"]>,
  task: SchedulePageTask = taskOf(),
  openRun?: NonNullable<SchedulePageActions["openRun"]>,
): ReturnType<typeof render> {
  return render(
    <LocaleProvider locale="en">
      <ScheduleRunHistoryPanel
        task={task}
        t={t}
        runs={runs}
        {...(openRun === undefined ? {} : { openRun })}
        onClose={() => undefined}
      />
    </LocaleProvider>,
  );
}

describe("the run-history panel", () => {
  it("draws the engine's entries with their outcome, reason and run id", async () => {
    const runs = vi.fn(async () => ({
      ok: true as const,
      value: pageOf(
        [
          entryOf({
            status: "error",
            runOutcome: "failed",
            error: "the runtime was not available",
            runId: "run-1",
            durationMs: 1200,
          }),
        ],
        { total: 1 },
      ),
    }));

    renderPanel(runs);

    expect(await screen.findByText("Failed")).toBeDefined();
    expect(screen.getByText("the runtime was not available")).toBeDefined();
    expect(screen.getByText("Run run-1")).toBeDefined();
    expect(screen.getByText("Took 1200 ms.")).toBeDefined();
    expect(screen.getByText("2025-12-17T19:33:20.000Z")).toBeDefined();
    expect(runs).toHaveBeenCalledWith("task-1", { limit: 20, offset: 0 });
  });

  it("says the outcome is unknown rather than borrowing another entry's", async () => {
    const runs = vi.fn(async () => ({
      ok: true as const,
      value: pageOf([entryOf({ status: null, runOutcome: null })]),
    }));

    renderPanel(runs);

    expect(await screen.findByText("Outcome unknown")).toBeDefined();
  });

  it("pages by the engine's own next offset and stops where it says the log ends", async () => {
    const user = userEvent.setup();
    const first = pageOf([entryOf()], { total: 21, offset: 0, hasMore: true, nextOffset: 20 });
    const second = pageOf([entryOf({ ts: 1_766_000_100_000 })], {
      total: 21,
      offset: 20,
      hasMore: false,
      nextOffset: null,
    });
    const runs = vi.fn(async (_taskId: string, query?: { readonly offset?: number }) =>
      query?.offset === 20
        ? { ok: true as const, value: second }
        : { ok: true as const, value: first },
    );

    renderPanel(runs);

    const older = await screen.findByRole("button", { name: "Older runs" });
    expect((screen.getByRole("button", { name: "Newer runs" }) as HTMLButtonElement).disabled).toBe(
      true,
    );

    await user.click(older);

    await waitFor(() => {
      expect(runs).toHaveBeenCalledWith("task-1", { limit: 20, offset: 20 });
    });
    expect(
      await screen.findByText(
        (_, element) =>
          element?.textContent?.startsWith("Showing 21–21 of 21.") === true &&
          element.tagName === "P",
      ),
    ).toBeDefined();
    expect((screen.getByRole("button", { name: "Older runs" }) as HTMLButtonElement).disabled).toBe(
      true,
    );

    await user.click(screen.getByRole("button", { name: "Newer runs" }));

    await waitFor(() => {
      expect(runs).toHaveBeenCalledWith("task-1", { limit: 20, offset: 0 });
    });
  });

  it("names the engine as the one that paused the task after failures", async () => {
    const runs = vi.fn(async () => ({ ok: true as const, value: pageOf([entryOf()]) }));

    renderPanel(runs, taskOf({ status: "paused", pausedReason: "auto_failures" }));

    expect(
      await screen.findByText(
        "The engine paused this task after repeated failures; the records below are its runs.",
      ),
    ).toBeDefined();
  });

  it("draws an empty log as an empty log, not as a failure", async () => {
    const runs = vi.fn(async () => ({
      ok: true as const,
      value: pageOf([], { total: 0 }),
    }));

    renderPanel(runs);

    expect(await screen.findByText("No run has been recorded for this task yet.")).toBeDefined();
  });

  it("relays a failed read's engine sentence and retries on request", async () => {
    const failure: SchedulePageFailure = {
      code: "unavailable",
      message: "the run-history read could not be delivered",
      engineText: "the engine is not running",
    };
    const runs = vi.fn(async () => ({
      ok: false as const,
      error: failure,
    }));

    renderPanel(runs);

    expect(await screen.findByText("the engine is not running")).toBeDefined();

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Try again" }));

    await waitFor(() => {
      expect(runs).toHaveBeenCalledTimes(2);
    });
  });
});

describe("opening a recorded run", () => {
  /** One read whose page carries the entry under test. */
  function runsOf(entry: SchedulePageRunEntry) {
    return vi.fn(async () => ({ ok: true as const, value: pageOf([entry]) }));
  }

  it("draws no control when the entry names no conversation", async () => {
    renderPanel(runsOf(entryOf()), taskOf(), vi.fn());

    expect(await screen.findByTestId("schedule-run-entry")).toBeTruthy();
    expect(screen.queryByTestId("schedule-run-open")).toBeNull();
  });

  it("draws no control when the host injected no open verb", async () => {
    renderPanel(runsOf(entryOf({ conversationId: "conv-1", agentId: "agent-a" })));

    expect(await screen.findByTestId("schedule-run-entry")).toBeTruthy();
    expect(screen.queryByTestId("schedule-run-open")).toBeNull();
  });

  it("opens the conversation and the run the entry recorded", async () => {
    const openRun = vi.fn(async () => ({
      ok: true as const,
      value: { state: "opened" as const, readOnly: true },
    }));

    renderPanel(
      runsOf(entryOf({ conversationId: "conv-1", agentId: "agent-a", runId: "run-1" })),
      taskOf(),
      openRun,
    );

    await userEvent.click(await screen.findByTestId("schedule-run-open"));

    expect(openRun).toHaveBeenCalledWith({
      conversationId: "conv-1",
      agentId: "agent-a",
      runId: "run-1",
    });
    expect((await screen.findByTestId("schedule-run-open-notice")).textContent).toContain(
      "read-only",
    );
  });

  it("says the record could not be opened, with the host's own reason", async () => {
    const openRun = vi.fn(async () => ({
      ok: false as const,
      error: {
        code: "not-found" as const,
        message: "the conversation is gone",
        engineText: "no conversation with id conv-1",
      },
    }));

    renderPanel(
      runsOf(entryOf({ conversationId: "conv-1", agentId: "agent-a" })),
      taskOf(),
      openRun,
    );

    await userEvent.click(await screen.findByTestId("schedule-run-open"));

    const notice = await screen.findByTestId("schedule-run-open-notice");
    expect(notice.textContent).toContain("could not be opened");
    expect(notice.textContent).toContain("no conversation with id conv-1");
  });
});
