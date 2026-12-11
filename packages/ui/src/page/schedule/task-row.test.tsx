// @vitest-environment jsdom
/**
 * One schedule row.
 *
 * The row is where the page's honesty is visible per task, so the cases here are
 * the row's own decisions: a column the engine did not report is named as
 * unknown instead of skipped, a control a host did not wire is disabled and
 * explained, and a run is called started only for a confirmed answer.
 *
 * The copy assertions run through the injected translator, including one case
 * that overrides a sentence: that is the evidence the row is not drawing a
 * literal of its own.
 */

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { createSchedulePageTranslate } from "./copy.js";
import { ScheduleTaskRow } from "./task-row.js";
import type { SchedulePageActions, SchedulePageTask, SchedulePageTriggerOutcome } from "./types.js";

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

/** The port a row only reads the presence of. */
function makeActions(overrides: Partial<SchedulePageActions> = {}): SchedulePageActions {
  return {
    list: async () => ({ ok: true, value: [] }),
    trigger: async () => ({ ok: true, value: { state: "started", runId: null } }),
    pause: async () => ({
      ok: true,
      value: { task: null, warning: null, readback: { action: "list", agentId: null } },
    }),
    resume: async () => ({
      ok: true,
      value: { task: null, warning: null, readback: { action: "list", agentId: null } },
    }),
    delete: async () => ({ ok: true, value: { found: true } }),
    openRunLog: () => undefined,
    ...overrides,
  };
}

/** Render one row with spies for every verb. */
function renderRow(
  options: {
    readonly task?: SchedulePageTask;
    readonly actions?: SchedulePageActions;
    readonly busy?: "trigger" | "pause" | "resume" | "delete" | "update" | null;
    readonly outcome?: SchedulePageTriggerOutcome | null;
  } = {},
) {
  const spies = {
    onTrigger: vi.fn(),
    onPause: vi.fn(),
    onResume: vi.fn(),
    onDelete: vi.fn(),
    onEdit: vi.fn(),
    onRunLog: vi.fn(),
  };

  render(
    <ul>
      <ScheduleTaskRow
        task={options.task ?? makeTask()}
        t={createSchedulePageTranslate()}
        actions={options.actions ?? makeActions()}
        busy={options.busy ?? null}
        outcome={options.outcome ?? null}
        {...spies}
      />
    </ul>,
  );

  return spies;
}

describe("the schedule task row", () => {
  it("draws every column the list promises", () => {
    renderRow();

    expect(screen.getByRole("heading", { level: 2, name: "morning brief" })).toBeDefined();
    expect(screen.getByText("0 9 * * *")).toBeDefined();
    expect(screen.getByText("Asia/Shanghai")).toBeDefined();
    expect(screen.getByText("Prompt")).toBeDefined();
    expect(screen.getByText("Standard")).toBeDefined();
    expect(screen.getByText("A new conversation")).toBeDefined();
    expect(screen.getByText("Next run: 2026-01-02T01:00:00.000Z")).toBeDefined();
    expect(screen.getByText("Active")).toBeDefined();
  });

  it("draws an existing conversation target and the auto-pause reason", () => {
    renderRow({
      task: makeTask({
        target: { kind: "existing", conversationId: "conversation-7" },
        status: "paused",
        pausedReason: "auto_failures",
        nextRun: { state: "derived", at: null, readVia: "get" },
      }),
    });

    expect(screen.getByText("Conversation conversation-7")).toBeDefined();
    expect(screen.getByText("Paused after repeated failures")).toBeDefined();
    expect(screen.getByText("No next run while paused")).toBeDefined();
    expect(screen.getByRole("button", { name: "Resume: morning brief" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "Pause: morning brief" })).toBeNull();
  });

  it("names a next run it does not have instead of showing a time", () => {
    renderRow({ task: makeTask({ nextRun: { state: "not-in-receipt" } }) });

    expect(screen.getByText("Next run unknown")).toBeDefined();
    expect(screen.queryByText(/Next run: /)).toBeNull();
  });

  it("disables a control the host did not wire, and says why next to it", async () => {
    const user = userEvent.setup();
    const actions: SchedulePageActions = { ...makeActions(), pause: undefined };
    const spies = renderRow({
      actions,
      task: makeTask({ status: "active" }),
    });
    const pause = screen.getByRole("button", { name: "Pause: morning brief" });

    expect(pause).toHaveProperty("disabled", true);
    expect(pause.getAttribute("title")).toBe("Pause is not available in this build.");
    const describedBy = pause.getAttribute("aria-describedby");
    expect(describedBy).not.toBeNull();
    // The notes region names every control this host did not wire, so the paused
    // sentence is in it beside the edit one.
    expect(document.getElementById(describedBy ?? "")?.textContent).toContain(
      "Pause is not available in this build.",
    );
    // The trigger is wired, so it is the one control that is pressable.
    const trigger = screen.getByRole("button", { name: "Run now: morning brief" });
    expect(trigger).toHaveProperty("disabled", false);
    await user.click(trigger);
    expect(spies.onTrigger).toHaveBeenCalledTimes(1);
  });

  it("calls started only for a confirmed answer, and shows the run id", () => {
    renderRow({ outcome: { state: "started", runId: "run-42" } });

    expect(screen.getByText(/^Run started\. /)).toBeDefined();
    expect(screen.getByText(/Run run-42/)).toBeDefined();
    expect(screen.queryByText(/Result unknown/)).toBeNull();
  });

  it("draws one unknown-result status line beside the run log and blocks a second trigger", async () => {
    const user = userEvent.setup();
    const spies = renderRow({ outcome: { state: "unknown", cause: "TIMEOUT" } });

    // One status line, not three paraphrases of the same fact: the hint is part
    // of that line and the blocked sentence is a hover-only title.
    expect(screen.getAllByText(/Result unknown/)).toHaveLength(1);
    expect(screen.getByText(/a second trigger is a second run/)).toBeDefined();
    expect(
      screen.queryByText(
        "The last attempt's result is unknown; check the run records before running it again.",
      ),
    ).toBeNull();
    expect(screen.queryByText("Run started.")).toBeNull();

    const status = screen.getByRole("status");
    const trigger = screen.getByRole("button", { name: "Run now: morning brief" });
    expect(trigger).toHaveProperty("disabled", true);
    expect(trigger.getAttribute("title")).toContain("check the run records");
    // The disabled trigger points at the one status line, not at a second note.
    expect(trigger.getAttribute("aria-describedby")).toBe(status.id);

    const runLog = screen.getByRole("button", { name: "Run records: morning brief" });
    expect(runLog).toHaveProperty("disabled", false);
    // The run-records entry is the status line's own sibling, not a control in
    // the action row a reader has to associate with the sentence by inference.
    expect(status.parentElement?.classList.contains("hz-schedule__outcome")).toBe(true);
    expect(status.parentElement?.contains(runLog)).toBe(true);

    await user.click(runLog);
    expect(spies.onRunLog).toHaveBeenCalledTimes(1);
    expect(spies.onTrigger).not.toHaveBeenCalled();
  });

  it("explains a run-log entry the host did not wire", () => {
    const actions: SchedulePageActions = { ...makeActions(), openRunLog: undefined };
    renderRow({ actions, outcome: { state: "unknown", cause: null } });

    const runLog = screen.getByRole("button", { name: "Run records: morning brief" });
    expect(runLog).toHaveProperty("disabled", true);
    expect(runLog.getAttribute("title")).toBe("Run records is not available in this build.");
    expect(screen.getByText("Run records is not available in this build.")).toBeDefined();
  });

  it("reads its copy through the injected translator", () => {
    render(
      <ul>
        <ScheduleTaskRow
          task={makeTask({ status: "paused", pausedReason: "manual" })}
          t={createSchedulePageTranslate({
            "page.schedule.action.resume": "Fortsetzen",
            "page.schedule.action.named": "{action}: {name}",
          })}
          actions={makeActions()}
          busy={null}
          outcome={null}
          onTrigger={() => undefined}
          onPause={() => undefined}
          onResume={() => undefined}
          onDelete={() => undefined}
          onEdit={() => undefined}
          onRunLog={() => undefined}
        />
      </ul>,
    );

    expect(screen.getByRole("button", { name: "Fortsetzen: morning brief" })).toBeDefined();
  });

  it("names the read behind the next run, and draws its own read-back source", () => {
    const { rerender } = render(
      <ul>
        <ScheduleTaskRow
          task={makeTask()}
          t={createSchedulePageTranslate()}
          actions={makeActions()}
          busy={null}
          outcome={null}
          onTrigger={() => undefined}
          onPause={() => undefined}
          onResume={() => undefined}
          onDelete={() => undefined}
          onEdit={() => undefined}
          onRunLog={() => undefined}
        />
      </ul>,
    );

    expect(screen.getByText("from the task list")).toBeDefined();

    rerender(
      <ul>
        <ScheduleTaskRow
          task={makeTask({
            nextRun: { state: "derived", at: "2026-01-02T01:00:00.000Z", readVia: "get" },
          })}
          t={createSchedulePageTranslate()}
          actions={makeActions()}
          busy={null}
          outcome={null}
          onTrigger={() => undefined}
          onPause={() => undefined}
          onResume={() => undefined}
          onDelete={() => undefined}
          onEdit={() => undefined}
          onRunLog={() => undefined}
        />
      </ul>,
    );

    expect(screen.getByText("from the task read")).toBeDefined();
  });

  it("says a paused task has no next run because it is paused", () => {
    renderRow({
      task: makeTask({
        status: "paused",
        pausedReason: "manual",
        nextRun: { state: "derived", at: null, readVia: "list" },
      }),
    });

    expect(screen.getByText("No next run while paused")).toBeDefined();
    expect(screen.queryByText("No next run")).toBeNull();
  });

  it("offers the run records before any trigger when the page can read them", async () => {
    const user = userEvent.setup();
    const runs = vi.fn(async () => ({
      ok: true as const,
      value: {
        entries: [],
        total: 0,
        offset: 0,
        limit: 20,
        hasMore: false,
        nextOffset: null,
      },
    }));
    const actions: SchedulePageActions = { ...makeActions(), openRunLog: undefined, runs };
    const spies = renderRow({ actions });

    await user.click(screen.getByRole("button", { name: "Run records: morning brief" }));

    expect(spies.onRunLog).toHaveBeenCalledWith(expect.objectContaining({ id: "task-1" }));
    expect(runs).not.toHaveBeenCalled();
  });
});

describe("the schedule task row's last result", () => {
  /** One projected last run. */
  const FAILED = {
    at: "2026-01-03T09:00:00.000Z",
    outcome: "failed" as const,
    legacyOutcome: "failed",
    reason: null,
    error: "the runtime was not available",
    failedCount: 2,
  };

  it("states a success without inventing a reason", () => {
    renderRow({
      task: makeTask({
        lastRun: {
          ...FAILED,
          outcome: "success",
          legacyOutcome: null,
          error: null,
          failedCount: 0,
        },
      }),
    });

    expect(screen.getByText("Last run succeeded")).toBeDefined();
    expect(screen.queryByText("the runtime was not available")).toBeNull();
  });

  it("states a failure and shows the engine's own reason under it", () => {
    renderRow({ task: makeTask({ lastRun: FAILED }) });

    expect(screen.getByText("Last run failed")).toBeDefined();
    expect(screen.getByText("the runtime was not available")).toBeDefined();
    expect(screen.getByText("at 2026-01-03T09:00:00.000Z")).toBeDefined();
    expect(screen.getByText("2 failed run(s) counted on this task")).toBeDefined();
  });

  it("states a skipped run as skipped, not as a failure", () => {
    renderRow({
      task: makeTask({ lastRun: { ...FAILED, outcome: "skipped", legacyOutcome: "skipped" } }),
    });

    expect(screen.getByText("Last run was skipped")).toBeDefined();
    expect(screen.queryByText("Last run failed")).toBeNull();
  });

  it("states the absence of a record, and never a guessed state", () => {
    renderRow({ task: makeTask({ lastRun: null }) });

    expect(screen.getByText("No last run recorded")).toBeDefined();
  });

  it("names the unattended-run rule on every row", () => {
    renderRow();

    expect(
      screen.getByText("Scheduled runs are unattended: a tool that needs approval is refused."),
    ).toBeDefined();
  });
});

describe("the schedule task row's edit control", () => {
  it("opens the edit form for the row it belongs to", async () => {
    const user = userEvent.setup();
    const spies = renderRow({
      actions: {
        ...makeActions(),
        update: async () => ({
          ok: true,
          value: { task: null, warning: null, readback: { action: "get", taskId: "task-1" } },
        }),
      },
    });

    await user.click(screen.getByRole("button", { name: "Edit: morning brief" }));

    expect(spies.onEdit).toHaveBeenCalledTimes(1);
    expect(spies.onEdit).toHaveBeenCalledWith(makeTask());
  });

  it("disables and explains the control when the host wired no edit", () => {
    const actions = makeActions();
    const withoutUpdate = { ...actions };

    renderRow({ actions: withoutUpdate });

    const edit = screen.getByRole("button", { name: "Edit: morning brief" });
    expect(edit).toHaveProperty("disabled", true);
    expect(edit.getAttribute("title")).toBe("Edit is not available in this build.");
  });
});
