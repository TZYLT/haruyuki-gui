// @vitest-environment jsdom
/**
 * The schedule page's edit form.
 *
 * Two claims are worth a test. First, the patch names only what the reader
 * changed: an absent member means "the engine keeps this value", so a form that
 * sent everything it could see would overwrite fields nobody touched. Second, a
 * refusal is drawn where the reader is still editing -- the form keeps the draft
 * and the engine's own sentence -- because the write was refused, not applied.
 */

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { createSchedulePageTranslate } from "./copy.js";
import { ScheduleEditForm, scheduleEditInputOf } from "./edit-form.js";
import type { SchedulePageTask, SchedulePageUpdateInput } from "./types.js";

/** A task whose current values an edit starts from. */
function makeTask(overrides: Partial<SchedulePageTask> = {}): SchedulePageTask {
  return {
    id: "task-1",
    name: "morning brief",
    cron: "0 9 * * *",
    timezone: "Asia/Shanghai",
    type: "prompt",
    target: { kind: "existing", conversationId: "conv-1" },
    permission: "standard",
    status: "active",
    pausedReason: null,
    nextRun: { state: "derived", at: "2026-01-02T01:00:00.000Z", readVia: "list" },
    lastRun: null,
    edit: {
      description: "a morning note",
      conversationId: "conv-1",
      recurring: true,
      prompt: "summarise the day",
      payload: null,
      catchUp: false,
      timeoutMinutes: 15,
      waitMinutes: 5,
    },
    ...overrides,
  };
}

/** A receipt the host answers a successful edit with. */
const RECEIPT = {
  task: null,
  warning: null,
  readback: { action: "get", taskId: "task-1" } as const,
};

/**
 * Render the form over a recording update port.
 *
 * @param update the port's answer
 * @returns the update spy and the saved spy
 */
function renderForm(
  update: (input: SchedulePageUpdateInput) => Promise<unknown> = async () => ({
    ok: true,
    value: RECEIPT,
  }),
) {
  const updateSpy = vi.fn(update);
  const onSaved = vi.fn();

  render(
    <ScheduleEditForm
      t={createSchedulePageTranslate()}
      task={makeTask()}
      update={updateSpy as never}
      onSaved={onSaved}
      onCancel={() => undefined}
    />,
  );

  return { updateSpy, onSaved };
}

describe("building an edit patch", () => {
  const task = makeTask();

  it("sends nothing when nothing changed", () => {
    expect(
      scheduleEditInputOf(task, {
        name: task.name,
        description: "a morning note",
        cron: task.cron,
        timezone: task.timezone,
        recurring: true,
        conversationId: "conv-1",
        permission: "",
        catchUp: false,
        timeoutMinutes: "15",
        waitMinutes: "5",
        body: "summarise the day",
      }),
    ).toBeNull();
  });

  it("names only the members that differ from the task", () => {
    const input = scheduleEditInputOf(task, {
      name: "evening brief",
      description: "a morning note",
      cron: "0 18 * * *",
      timezone: "Asia/Tokyo",
      recurring: false,
      conversationId: "conv-2",
      permission: "unrestricted",
      catchUp: true,
      timeoutMinutes: "30",
      waitMinutes: "",
      body: "summarise the day",
    });

    expect(input).toEqual({
      taskId: "task-1",
      name: "evening brief",
      cron: "0 18 * * *",
      timezone: "Asia/Tokyo",
      recurring: false,
      conversationId: "conv-2",
      permission: "unrestricted",
      catchUp: true,
      timeoutMinutes: 30,
    });
  });
});

describe("the edit form", () => {
  it("prefills the values the task currently holds", () => {
    renderForm();

    expect(screen.getByLabelText("Name")).toHaveProperty("value", "morning brief");
    expect(screen.getByLabelText("Description")).toHaveProperty("value", "a morning note");
    expect(screen.getByLabelText("Schedule expression")).toHaveProperty("value", "0 9 * * *");
    expect(screen.getByLabelText("Time zone (IANA)")).toHaveProperty("value", "Asia/Shanghai");
    // The prompt travels as the body field for a prompt task.
    expect(screen.getByLabelText("Prompt")).toHaveProperty("value", "summarise the day");
    expect(screen.getByLabelText("Conversation")).toHaveProperty("value", "conv-1");
    // A scheduled run has no reader in front of it to approve a tool.
    expect(
      screen.getByText("Scheduled runs are unattended: a tool that needs approval is refused."),
    ).toBeDefined();
  });

  it("saves only the change the reader made", async () => {
    const user = userEvent.setup();
    const { updateSpy, onSaved } = renderForm();

    const timezone = screen.getByLabelText("Time zone (IANA)");
    await user.clear(timezone);
    await user.type(timezone, "Asia/Tokyo");
    await user.click(screen.getByRole("button", { name: "Save the changes" }));

    expect(updateSpy).toHaveBeenCalledWith({ taskId: "task-1", timezone: "Asia/Tokyo" });
    expect(onSaved).toHaveBeenCalledWith(RECEIPT);
  });

  it("keeps the draft and draws the refusal when the host refuses the edit", async () => {
    const user = userEvent.setup();
    const { onSaved } = renderForm(async () => ({
      ok: false,
      error: {
        code: "invalid-input",
        message: "an updated timezone must be an IANA zone name",
        engineText: "an updated timezone must be an IANA zone name this runtime knows",
      },
    }));

    const timezone = screen.getByLabelText("Time zone (IANA)");
    await user.clear(timezone);
    await user.type(timezone, "Mars/Olympus");
    await user.click(screen.getByRole("button", { name: "Save the changes" }));

    expect(
      await screen.findByText("an updated timezone must be an IANA zone name this runtime knows"),
    ).toBeDefined();
    // The refused patch was never applied, so the form is still the reader's.
    expect(screen.getByLabelText("Time zone (IANA)")).toHaveProperty("value", "Mars/Olympus");
    expect(onSaved).not.toHaveBeenCalled();
  });
});
