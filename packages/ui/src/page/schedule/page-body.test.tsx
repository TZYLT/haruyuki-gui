// @vitest-environment jsdom
/**
 * The schedule page body.
 *
 * The cases follow the states the page promises: initial, loading, a list, an
 * empty list, a read failure that relays the engine's own sentence, and then the
 * writes — pause and resume read back, a delete that asks once, and a trigger
 * whose outcome is either confirmed or unknown.
 *
 * Three properties are asserted rather than described:
 *
 * - the page never freezes while an engine answer is outstanding (only the row
 *   whose write is in flight waits);
 * - a second press never becomes a second run or a second delete;
 * - a next run the engine did not report is drawn as unknown, never as a time.
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { LocaleProvider } from "../../i18n/index.js";
import { createSchedulePageTranslate } from "./copy.js";
import type { SchedulePageTranslate } from "./copy.js";
import { SchedulePageBody } from "./page-body.js";
import type {
  SchedulePageActions,
  SchedulePageDeleteReceipt,
  SchedulePageReadInput,
  SchedulePageResult,
  SchedulePageTask,
  SchedulePageTriggerOutcome,
  SchedulePageWriteReceipt,
} from "./types.js";

/** A task with the fields every case starts from. */
function makeTask(overrides: Partial<SchedulePageTask> = {}): SchedulePageTask {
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

/** A list action answering with the given tasks. */
function listOf(
  tasks: readonly SchedulePageTask[],
): () => Promise<SchedulePageResult<readonly SchedulePageTask[]>> {
  return async () => ({ ok: true, value: tasks });
}

/** A write receipt with no task and a get-style read-back. */
function writeReceipt(task: SchedulePageTask | null = null): SchedulePageWriteReceipt {
  return {
    task,
    warning: null,
    readback: { action: "get", taskId: task?.id ?? "task-1" },
  };
}

/** A promise a test settles by hand, for the in-flight cases. */
function deferred<T>(): { readonly promise: Promise<T>; readonly resolve: (value: T) => void } {
  let settle: (value: T) => void = () => undefined;
  const promise = new Promise<T>((resolve) => {
    settle = resolve;
  });

  return {
    promise,
    resolve: (value: T) => {
      settle(value);
    },
  };
}

/** Render the page under an English provider. */
function renderPage(
  actions: SchedulePageActions,
  options: {
    readonly autoLoad?: boolean;
    readonly scope?: SchedulePageReadInput;
    readonly t?: SchedulePageTranslate;
  } = {},
) {
  return render(
    <LocaleProvider locale="en">
      <SchedulePageBody
        actions={actions}
        autoLoad={options.autoLoad}
        scope={options.scope}
        t={options.t}
      />
    </LocaleProvider>,
  );
}

describe("the schedule page body", () => {
  it("stays in its initial state until the reader asks for a read", async () => {
    const user = userEvent.setup();
    const list = vi.fn(listOf([makeTask()]));
    renderPage({ list }, { autoLoad: false });

    expect(screen.getByText("No scheduled task has been read yet.")).toBeDefined();
    expect(list).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Read tasks" }));

    expect(await screen.findByText("morning brief")).toBeDefined();
    expect(list).toHaveBeenCalledTimes(1);
  });

  it("shows the loading state until the read answers", async () => {
    const pending = deferred<SchedulePageResult<readonly SchedulePageTask[]>>();
    renderPage({ list: () => pending.promise });

    expect(screen.getByText("Reading the scheduled tasks…")).toBeDefined();

    pending.resolve({ ok: true, value: [makeTask()] });

    expect(await screen.findByText("morning brief")).toBeDefined();
    expect(screen.queryByText("Reading the scheduled tasks…")).toBeNull();
  });

  it("reads on mount and draws the list inside the surface's one scroll axis", async () => {
    const { container } = renderPage({ list: listOf([makeTask()]) });

    expect(await screen.findByText("morning brief")).toBeDefined();
    const surface = container.querySelector(".hz-surface");
    expect(surface?.getAttribute("data-scroll")).toBe("surface");
    expect(container.querySelector(".hz-surface__body--scroll")).not.toBeNull();
    // The page draws no scroller of its own: the surface owns the axis.
    expect(container.querySelector(".hz-schedule")?.getAttribute("style")).toBeNull();
  });

  it("says the list is empty rather than drawing nothing", async () => {
    renderPage({ list: listOf([]) });

    expect(await screen.findByText("No scheduled tasks")).toBeDefined();
    expect(screen.getByText("Tasks created with the schedule command appear here.")).toBeDefined();
  });

  it("relays the engine's own sentence when the read is refused", async () => {
    renderPage({
      list: async () => ({
        ok: false,
        error: {
          code: "refused",
          message: "the engine refused the schedule command",
          engineText: "schedule access denied for this agent",
        },
      }),
    });

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("schedule access denied for this agent");
    expect(screen.getByText("The scheduled tasks could not be read")).toBeDefined();
  });

  it("pauses, reads the task back, and only then shows the paused state", async () => {
    const user = userEvent.setup();
    const paused = makeTask({ status: "paused", pausedReason: "manual" });
    const get = vi.fn(async () => ({ ok: true as const, value: paused }));
    const pause = vi.fn(async () => ({ ok: true as const, value: writeReceipt() }));
    renderPage({ list: listOf([makeTask()]), get, pause });

    await user.click(await screen.findByRole("button", { name: "Pause: morning brief" }));

    expect(await screen.findByText("Paused morning brief.")).toBeDefined();
    expect(pause).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledWith("task-1");
    expect(screen.getByRole("button", { name: "Resume: morning brief" })).toBeDefined();
    expect(screen.getByText("Paused", { selector: ".ui-tag__text" })).toBeDefined();
  });

  it("does not claim a state it could not read back", async () => {
    const user = userEvent.setup();
    const get = vi.fn(async () => ({
      ok: false as const,
      error: {
        code: "timeout" as const,
        message: "the schedule command timed out",
        engineText: null,
      },
    }));
    const pause = vi.fn(async () => ({ ok: true as const, value: writeReceipt() }));
    renderPage({ list: listOf([makeTask()]), get, pause });

    await user.click(await screen.findByRole("button", { name: "Pause: morning brief" }));

    expect(
      await screen.findByText("The write was accepted, but the task could not be read back."),
    ).toBeDefined();
    // The row keeps the read-time state; the page says it does not know the next run.
    expect(screen.getByRole("button", { name: "Pause: morning brief" })).toBeDefined();
    expect(screen.getByText("Next run unknown")).toBeDefined();
    expect(screen.queryByText("Paused morning brief.")).toBeNull();
  });

  it("resumes a paused task and reads the new state back", async () => {
    const user = userEvent.setup();
    const resume = vi.fn(async () => ({ ok: true as const, value: writeReceipt() }));
    const get = vi.fn(async () => ({ ok: true as const, value: makeTask() }));
    renderPage({
      list: listOf([makeTask({ status: "paused", pausedReason: "manual" })]),
      get,
      resume,
    });

    await user.click(await screen.findByRole("button", { name: "Resume: morning brief" }));

    expect(await screen.findByText("Resumed morning brief.")).toBeDefined();
    expect(resume).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Pause: morning brief" })).toBeDefined();
  });

  it("relays the engine's own sentence when a write is refused", async () => {
    const user = userEvent.setup();
    renderPage({
      list: listOf([makeTask()]),
      trigger: async () => ({
        ok: false,
        error: {
          code: "refused",
          message: "the engine refused the schedule command",
          engineText: "agent is at its task limit",
        },
      }),
    });

    await user.click(await screen.findByRole("button", { name: "Run now: morning brief" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("agent is at its task limit");
    // A refused trigger is a definite answer, so the control is pressable again.
    expect(screen.getByRole("button", { name: "Run now: morning brief" })).toHaveProperty(
      "disabled",
      false,
    );
  });

  it("asks once before deleting, and a second confirmation is not a second delete", async () => {
    const user = userEvent.setup();
    const pending = deferred<SchedulePageResult<SchedulePageDeleteReceipt>>();
    const remove = vi.fn(() => pending.promise);
    renderPage({ list: listOf([makeTask()]), delete: remove });

    await user.click(await screen.findByRole("button", { name: "Delete: morning brief" }));

    const dialog = await screen.findByRole("dialog", { name: "Delete morning brief?" });
    expect(dialog).toBeDefined();
    expect(remove).not.toHaveBeenCalled();

    // While the confirmation is open the rest of the page is inert (the dialog
    // shell makes it so), so the row's own control cannot start a second request.
    expect(screen.queryByRole("button", { name: "Delete: morning brief" })).toBeNull();
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(remove).not.toHaveBeenCalled();

    const confirm = screen.getByRole("button", { name: "Delete the task" });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(remove).toHaveBeenCalledTimes(1);

    pending.resolve({ ok: true, value: { found: true } });

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(screen.queryByRole("button", { name: "Delete: morning brief" })).toBeNull();
    expect(screen.getByText("Deleted morning brief.")).toBeDefined();
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it("removes a row the engine says was already gone, and says so", async () => {
    const user = userEvent.setup();
    renderPage({
      list: listOf([makeTask()]),
      delete: async () => ({ ok: true, value: { found: false } }),
    });

    await user.click(await screen.findByRole("button", { name: "Delete: morning brief" }));
    await user.click(await screen.findByRole("button", { name: "Delete the task" }));

    expect(await screen.findByText("morning brief was already gone.")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Delete: morning brief" })).toBeNull();
  });

  it("shows a started run with its run id, and never asks for a retry", async () => {
    const user = userEvent.setup();
    const trigger = vi.fn(async (): Promise<SchedulePageResult<SchedulePageTriggerOutcome>> => ({
      ok: true,
      value: { state: "started", runId: "run-9" },
    }));
    const get = vi.fn(async () => ({ ok: true as const, value: makeTask() }));
    renderPage({ list: listOf([makeTask()]), trigger, get });

    await user.click(await screen.findByRole("button", { name: "Run now: morning brief" }));

    expect(await screen.findByText(/^Run started\. /)).toBeDefined();
    expect(screen.getByText(/Run run-9/)).toBeDefined();
    expect(trigger).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/Result unknown/)).toBeNull();
  });

  it("keeps the page usable while a run is in flight, and never double-triggers", async () => {
    const user = userEvent.setup();
    const pending = deferred<SchedulePageResult<SchedulePageTriggerOutcome>>();
    const trigger = vi.fn(() => pending.promise);
    const second = makeTask({ id: "task-2", name: "evening sweep" });
    renderPage({ list: listOf([makeTask(), second]), trigger });

    await user.click(await screen.findByRole("button", { name: "Run now: morning brief" }));

    expect(trigger).toHaveBeenCalledTimes(1);
    // The row with the write in flight waits; nothing else does.
    expect(screen.getByTestId("schedule-task-task-1").getAttribute("aria-busy")).toBe("true");
    expect(screen.getByRole("button", { name: "Run now: evening sweep" })).toHaveProperty(
      "disabled",
      false,
    );
    expect(screen.getByRole("button", { name: "Refresh" })).toHaveProperty("disabled", false);

    const again = screen.getByRole("button", { name: "Run now: morning brief" });
    expect(again).toHaveProperty("disabled", true);
    fireEvent.click(again);
    expect(trigger).toHaveBeenCalledTimes(1);

    pending.resolve({ ok: true, value: { state: "unknown", cause: "TIMEOUT" } });

    expect(await screen.findByText(/Result unknown/)).toBeDefined();
    expect(screen.getByTestId("schedule-task-task-1").getAttribute("aria-busy")).toBeNull();
  });

  it("an unknown run points at the run records instead of offering a retry", async () => {
    const user = userEvent.setup();
    const openRunLog = vi.fn();
    renderPage({
      list: listOf([makeTask()]),
      trigger: async () => ({ ok: true, value: { state: "unknown", cause: "TIMEOUT" } }),
      openRunLog,
    });

    await user.click(await screen.findByRole("button", { name: "Run now: morning brief" }));

    // One status line, and the run-records entry belongs to it.
    expect(screen.getAllByText(/Result unknown/)).toHaveLength(1);
    const status = screen.getByRole("status");
    const runLog = screen.getByRole("button", { name: "Run records: morning brief" });
    expect(status.parentElement?.contains(runLog)).toBe(true);
    expect(
      screen.queryByText(
        "The last attempt's result is unknown; check the run records before running it again.",
      ),
    ).toBeNull();

    const trigger = screen.getByRole("button", { name: "Run now: morning brief" });
    expect(trigger).toHaveProperty("disabled", true);
    expect(trigger.getAttribute("title")).toContain("check the run records");
    expect(trigger.getAttribute("aria-describedby")).toBe(status.id);

    await user.click(screen.getByRole("button", { name: "Run records: morning brief" }));
    expect(openRunLog).toHaveBeenCalledWith("task-1");
    // The page never offered the trigger as the way to settle it.
    expect(screen.queryByRole("button", { name: /retry/i })).toBeNull();
  });

  it("downgrades the next run to unknown when a started run cannot be read back", async () => {
    const user = userEvent.setup();
    renderPage({
      list: listOf([makeTask()]),
      trigger: async () => ({ ok: true, value: { state: "started", runId: null } }),
    });

    await user.click(await screen.findByRole("button", { name: "Run now: morning brief" }));

    expect(await screen.findByText(/^Run started\./)).toBeDefined();
    expect(screen.getByText("Next run unknown")).toBeDefined();
    expect(screen.queryByText("Next run: 2026-01-02T01:00:00.000Z")).toBeNull();
  });

  it("disables the controls the host did not wire, and explains them in the row", async () => {
    renderPage({ list: listOf([makeTask()]) });

    expect(await screen.findByText("morning brief")).toBeDefined();
    for (const name of [
      "Run now: morning brief",
      "Pause: morning brief",
      "Delete: morning brief",
    ]) {
      const control = screen.getByRole("button", { name });
      expect(control).toHaveProperty("disabled", true);
      expect(control.getAttribute("title")).toContain("is not available in this build.");
    }
    expect(
      screen.getByText("Run now is not available in this build.", {
        selector: ".hz-schedule__note",
      }),
    ).toBeDefined();
  });

  it("re-reads the list on refresh", async () => {
    const user = userEvent.setup();
    let call = 0;
    const list = vi.fn(async (): Promise<SchedulePageResult<readonly SchedulePageTask[]>> => {
      call += 1;
      return { ok: true, value: call === 1 ? [] : [makeTask()] };
    });
    renderPage({ list });

    expect(await screen.findByText("No scheduled tasks")).toBeDefined();
    await user.click(screen.getByRole("button", { name: "Refresh" }));

    expect(await screen.findByText("morning brief")).toBeDefined();
    expect(list).toHaveBeenCalledTimes(2);
  });

  it("reads its title and sentences from the injected translator", async () => {
    const t = createSchedulePageTranslate({
      "page.schedule.title": "Zeitplan",
      "page.schedule.empty.title": "Keine geplanten Aufgaben",
    });
    renderPage({ list: listOf([]) }, { t });

    expect(await screen.findByRole("heading", { level: 1, name: "Zeitplan" })).toBeDefined();
    expect(screen.getByText("Keine geplanten Aufgaben")).toBeDefined();
  });

  it("disables the create control when the host wired no create", async () => {
    renderPage({ list: listOf([makeTask()]) });

    const button = await screen.findByRole("button", { name: "New task" });
    expect(button).toHaveProperty("disabled", true);
    expect(button.getAttribute("title")).toContain("New task is not available in this build.");
  });

  it("creates from a host-validated line and re-reads the list", async () => {
    const user = userEvent.setup();
    const list = vi.fn(listOf([makeTask()]));
    const create = vi.fn(async () => ({
      state: "created" as const,
      receipt: writeReceipt(),
      name: "weekday brief",
    }));
    renderPage({ list, create });

    await user.click(await screen.findByRole("button", { name: "New task" }));
    await user.type(screen.getByLabelText("Add flags"), '--cron "0 9 * * *"');
    await user.click(screen.getByRole("button", { name: "Create the task" }));

    expect(await screen.findByText("Created weekday brief.")).toBeDefined();
    expect(create).toHaveBeenCalledWith('--cron "0 9 * * *"');
    // The row the reader sees next is the engine's answer, not a page-made copy.
    await waitFor(() => {
      expect(list).toHaveBeenCalledTimes(2);
    });
    expect(screen.queryByRole("heading", { name: "New scheduled task" })).toBeNull();
  });

  it("says the engine did not hand back which task instead of guessing one by name", async () => {
    const user = userEvent.setup();
    const list = vi.fn(listOf([makeTask()]));
    const create = vi.fn(async () => ({
      state: "created" as const,
      receipt: writeReceipt(),
      name: null,
    }));
    renderPage({ list, create });

    await user.click(await screen.findByRole("button", { name: "New task" }));
    await user.type(screen.getByLabelText("Add flags"), "--cron x");
    await user.click(screen.getByRole("button", { name: "Create the task" }));

    expect(
      await screen.findByText(
        "Created, but the engine did not hand back which task; the list was re-read and no task was guessed by name.",
      ),
    ).toBeDefined();
    await waitFor(() => {
      expect(list).toHaveBeenCalledTimes(2);
    });
  });

  it("opens its own run history when the host wired a runs read", async () => {
    const user = userEvent.setup();
    const runs = vi.fn(async () => ({
      ok: true as const,
      value: {
        entries: [
          {
            ts: 1_766_000_000_000,
            status: "error" as const,
            outcome: null,
            runOutcome: "failed" as const,
            reason: "runtime_unavailable",
            error: "the runtime was not available",
            summary: null,
            runId: "run-1",
            durationMs: null,
            host: null,
            conversationId: null,
            agentId: null,
            queueItemId: null,
          },
        ],
        total: 1,
        offset: 0,
        limit: 20,
        hasMore: false,
        nextOffset: null,
      },
    }));
    renderPage({ list: listOf([makeTask()]), runs });

    await user.click(await screen.findByRole("button", { name: "Run records: morning brief" }));

    expect(await screen.findByText("Run records: morning brief")).toBeDefined();
    expect(await screen.findByText("the runtime was not available")).toBeDefined();
    expect(runs).toHaveBeenCalledWith("task-1", { limit: 20, offset: 0 });
  });

  it("names the read that answered the next run", async () => {
    renderPage({ list: listOf([makeTask()]) });

    expect(await screen.findByText("from the task list")).toBeDefined();
    expect(screen.getByText("Next run: 2026-01-02T01:00:00.000Z")).toBeDefined();
  });

  it("draws no next-run source when the page holds no derivation", async () => {
    renderPage({
      list: listOf([makeTask({ nextRun: { state: "not-in-receipt" } })]),
    });

    expect(await screen.findByText("Next run unknown")).toBeDefined();
    expect(screen.queryByText("from the task list")).toBeNull();
  });
});

describe("the schedule page body's edit", () => {
  it("saves one edit, reads the task back with the get it names, and re-reads the list", async () => {
    const user = userEvent.setup();
    let reads = 0;
    const list = vi.fn(async (): Promise<SchedulePageResult<readonly SchedulePageTask[]>> => {
      reads += 1;

      return { ok: true, value: [makeTask()] };
    });
    const get = vi.fn(async (): Promise<SchedulePageResult<SchedulePageTask>> => ({
      ok: true,
      value: makeTask({ timezone: "Asia/Tokyo" }),
    }));
    const update = vi.fn(async (): Promise<SchedulePageResult<SchedulePageWriteReceipt>> => ({
      ok: true,
      value: writeReceipt(),
    }));

    renderPage({ list, get, update });

    await screen.findByText("morning brief");
    await user.click(screen.getByRole("button", { name: "Edit: morning brief" }));

    const timezone = screen.getByLabelText("Time zone (IANA)");
    await user.clear(timezone);
    await user.type(timezone, "Asia/Tokyo");
    await user.click(screen.getByRole("button", { name: "Save the changes" }));

    // The card is drawn from the engine's answer, and the list is re-read so the
    // row after the edit is the engine's state rather than a copy of the patch.
    expect(await screen.findByText("Saved morning brief.")).toBeDefined();
    expect(update).toHaveBeenCalledWith({ taskId: "task-1", timezone: "Asia/Tokyo" });
    expect(get).toHaveBeenCalledWith("task-1");
    expect(reads).toBe(2);
  });

  it("draws the engine's refusal and keeps the editor open", async () => {
    const user = userEvent.setup();
    const update = vi.fn(async (): Promise<SchedulePageResult<SchedulePageWriteReceipt>> => ({
      ok: false,
      error: {
        code: "invalid-input",
        message: "an updated timezone must be an IANA zone name",
        engineText: null,
      },
    }));

    renderPage({ list: listOf([makeTask()]), update });

    await screen.findByText("morning brief");
    await user.click(screen.getByRole("button", { name: "Edit: morning brief" }));

    const timezone = screen.getByLabelText("Time zone (IANA)");
    await user.clear(timezone);
    await user.type(timezone, "Mars/Olympus");
    await user.click(screen.getByRole("button", { name: "Save the changes" }));

    expect(await screen.findByText("The command could not be sent")).toBeDefined();
    expect(screen.getByLabelText("Time zone (IANA)")).toBeDefined();
  });
});
