// @vitest-environment jsdom
/**
 * The schedule page's create form.
 *
 * The cases follow the one rule that matters most: a refused line never becomes a
 * write and never clears the reader's draft. After it, the panel drawings are
 * covered -- the grammar's own sentences, the flag a refusal names, the groups
 * still missing -- and the double-press guard, because a second press must not
 * become a second task.
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { LocaleProvider } from "../../i18n/index.js";
import { createSchedulePageTranslate } from "./copy.js";
import { ScheduleCreateForm } from "./create-form.js";
import type { SchedulePageCreateAnswer, SchedulePageWriteReceipt } from "./types.js";

const t = createSchedulePageTranslate();

/** One write receipt, as the page's mapping layer hands it over. */
const RECEIPT: SchedulePageWriteReceipt = {
  task: null,
  warning: null,
  readback: { action: "list", agentId: "agent-a" },
};

/** A promise a test settles by hand, for the in-flight cases. */
function deferred<T>(): { readonly promise: Promise<T>; readonly resolve: (value: T) => void } {
  let settle: (value: T) => void = () => undefined;
  const promise = new Promise<T>((resolve) => {
    settle = resolve;
  });

  return { promise, resolve: settle };
}

/** Render the form over one create port. */
function renderForm(
  create: (line: string) => Promise<SchedulePageCreateAnswer>,
  overrides: { readonly onCreated?: (answer: SchedulePageCreateAnswer) => void } = {},
) {
  const onCreated = vi.fn(overrides.onCreated ?? (() => undefined));
  const onCancel = vi.fn();

  render(
    <LocaleProvider locale="en">
      <ScheduleCreateForm
        t={t}
        create={create}
        onCreated={onCreated}
        onCancel={onCancel}
        example='--cron "0 9 * * *" --prompt "hi" --target new --visible'
      />
    </LocaleProvider>,
  );

  return { onCreated, onCancel };
}

/** @returns the add-line field */
function field(): HTMLTextAreaElement {
  return screen.getByLabelText("Add flags") as HTMLTextAreaElement;
}

describe("the create form", () => {
  it("says that a scheduled run cannot approve its own tools", () => {
    renderForm(async () => ({ state: "invalid", issues: [] }));

    expect(
      screen.getByText("Scheduled runs are unattended: a tool that needs approval is refused."),
    ).toBeDefined();
  });

  it("draws the example the host supplied and no invented flag set", () => {
    renderForm(async () => ({ state: "invalid", issues: [] }));

    expect(
      screen.getByText(
        'One complete line: --cron "0 9 * * *" --prompt "hi" --target new --visible',
      ),
    ).toBeDefined();
    expect(field().value).toBe("");
  });

  it("submits the typed line once and reports the created answer", async () => {
    const user = userEvent.setup();
    const answer: SchedulePageCreateAnswer = { state: "created", receipt: RECEIPT, name: "brief" };
    const create = vi.fn(async () => answer);
    const { onCreated } = renderForm(create);

    await user.type(field(), '--cron "0 9 * * *"');
    await user.click(screen.getByRole("button", { name: "Create the task" }));

    await waitFor(() => {
      expect(onCreated).toHaveBeenCalledWith(answer);
    });
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith('--cron "0 9 * * *"');
  });

  it("keeps the draft and draws the grammar's refusal when the line is rejected", async () => {
    const user = userEvent.setup();
    const create = vi.fn(async () => ({
      state: "invalid" as const,
      issues: [
        {
          code: "missing-flags",
          message: "missing required flags: --target",
          flag: null,
          missing: ["--target", "--permission"],
        },
        {
          code: "unknown-flag",
          message: "unknown option --cronn; did you mean --cron?",
          flag: "--cronn",
          missing: [],
        },
      ],
    }));
    const { onCreated } = renderForm(create);

    await user.type(field(), '--cronn "0 9 * * *"');
    await user.click(screen.getByRole("button", { name: "Create the task" }));

    expect(await screen.findByText("missing required flags: --target")).toBeDefined();
    expect(screen.getByText("Still needed: --target, --permission")).toBeDefined();
    expect(screen.getByText("unknown option --cronn; did you mean --cron?")).toBeDefined();
    expect(screen.getByText("About --cronn.")).toBeDefined();
    // The draft survives: the reader fixes the flag the grammar named.
    expect(field().value).toBe('--cronn "0 9 * * *"');
    expect(onCreated).not.toHaveBeenCalled();
  });

  it("keeps the draft when the send failed, because the task may exist", async () => {
    const user = userEvent.setup();
    const create = vi.fn(async () => ({
      state: "failed" as const,
      failure: {
        code: "timeout" as const,
        message: "the create did not answer",
        engineText: null,
      },
    }));
    const { onCreated } = renderForm(create);

    await user.type(field(), "--cron x");
    fireEvent.click(screen.getByRole("button", { name: "Create the task" }));

    expect(await screen.findByText("The engine did not answer in time")).toBeDefined();
    expect(field().value).toBe("--cron x");
    expect(onCreated).not.toHaveBeenCalled();
  });

  it("does not send a second line while the first is out", async () => {
    const user = userEvent.setup();
    const pending = deferred<SchedulePageCreateAnswer>();
    const create = vi.fn(async () => pending.promise);
    renderForm(create);

    await user.type(field(), "--cron x");
    const submit = screen.getByRole("button", { name: "Create the task" });

    fireEvent.click(submit);
    fireEvent.click(submit);

    expect(create).toHaveBeenCalledTimes(1);

    pending.resolve({ state: "created", receipt: RECEIPT, name: "brief" });

    await waitFor(() => {
      expect(
        (screen.getByRole("button", { name: "Create the task" }) as HTMLButtonElement).disabled,
      ).toBe(true);
    });
  });

  it("refuses to submit an empty line", () => {
    renderForm(async () => ({ state: "invalid", issues: [] }));

    expect(
      (screen.getByRole("button", { name: "Create the task" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });
});
