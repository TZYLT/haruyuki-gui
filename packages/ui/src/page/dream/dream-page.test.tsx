// @vitest-environment jsdom
/**
 * The dream page, as a reader meets it.
 *
 * Every case mounts the real page and drives the control a reader would press.
 * The assertions are deliberately about the two things a screenshot cannot settle:
 *
 * - **what the page did to the host** -- an invalid budget or an over-long note
 *   must leave the write verb uncalled, a save must be followed by a read, and a
 *   `deleted: false` answer must not be drawn as a failure;
 * - **which state it painted** -- an unknown reading is the word "Unknown", a
 *   declined run never says it started, and a run's live state disables the button.
 *
 * The copy is asserted through the module's English sheet, and one case injects a
 * translator of its own to prove every sentence really comes from the injection.
 */

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { DreamStatusSection } from "./dream-page.js";
import { dreamTranslator, type DreamTranslate } from "./copy.js";
import type {
  DreamFailureKind,
  DreamFailureView,
  DreamNoteView,
  DreamOutcome,
  DreamPageActions,
  DreamPageProps,
  DreamRunReceipt,
  DreamSettingsView,
  DreamStatusView,
} from "./index.js";
import { DreamPage } from "./dream-page.js";

const STATUS: DreamStatusView = {
  enabled: true,
  running: null,
  nextEligibleAt: null,
  lastRun: null,
};

const SETTINGS: DreamSettingsView = {
  enabled: true,
  maxPerRun: 5_000,
  tiers: { think: false, tidy: true },
};

const NOTE: DreamNoteView = {
  id: "note-1",
  text: "Remember the migration test.",
  author: "user",
  createdAt: 1_700_000_000_000,
  lastOutcome: null,
};

const CJK = /[\u3000-\u303F\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uFF00-\uFFEF]/;

/** A deterministic instant presentation; the page's default is not under test. */
function formatInstant(instant: number | string): string {
  return `at:${String(instant)}`;
}

/** A successful answer. */
function ok<T>(value: T): DreamOutcome<T> {
  return { ok: true, value };
}

/** A failed answer whose kind is the only thing the page may key on. */
function failed(
  kind: DreamFailureKind,
  engineText: string | null = null,
): { readonly ok: false; readonly failure: DreamFailureView } {
  return { ok: false, failure: { kind, message: `host says ${kind}`, engineText } };
}

/** A promise whose settlement a test controls, so loading states are observable. */
interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
}

/** Build one deferred promise. */
function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });

  return { promise, resolve };
}

/** The verbs a host would supply, all answering successfully unless overridden. */
function harness(overrides: Partial<DreamPageActions> = {}): DreamPageActions {
  return {
    readStatus: vi.fn(async () => ok(STATUS)),
    readSettings: vi.fn(async () => ok(SETTINGS)),
    readNotes: vi.fn(async () => ok([] as readonly DreamNoteView[])),
    writeSettings: vi.fn(async () => ok(SETTINGS)),
    addNote: vi.fn(async () => ok(NOTE)),
    removeNote: vi.fn(async () => ok({ deleted: true })),
    runNow: vi.fn(async () =>
      ok({
        started: true as const,
        runId: "run-1",
        status: STATUS,
        notes: [] as readonly DreamNoteView[],
        readBackFailures: [] as readonly DreamFailureView[],
      }),
    ),
    ...overrides,
  };
}

/** Mount the page and let the initial load settle before the first assertion. */
async function mount(
  actions: DreamPageActions,
  props: Partial<DreamPageProps> = {},
): Promise<ReturnType<typeof render>> {
  const view = render(<DreamPage actions={actions} formatInstant={formatInstant} {...props} />);

  await act(async () => {
    await new Promise((settle) => setTimeout(settle, 0));
  });

  return view;
}

describe("readings and empty states", () => {
  it("writes Unknown for each status value it has not read", () => {
    render(
      <DreamStatusSection
        reading={{ kind: "unknown" }}
        copy={dreamTranslator()}
        formatInstant={formatInstant}
        onRefresh={() => undefined}
      />,
    );

    // Enabled, current run, last run and next eligible: four values, no guesses.
    expect(screen.getAllByText("Unknown")).toHaveLength(4);
  });

  it("reads all three subjects and draws what they answered", async () => {
    const actions = harness();
    await mount(actions);

    expect(actions.readStatus).toHaveBeenCalledTimes(1);
    expect(actions.readSettings).toHaveBeenCalledTimes(1);
    expect(actions.readNotes).toHaveBeenCalledTimes(1);

    expect(screen.getByText("Enabled")).toBeTruthy();
    expect(screen.getByText("No run in progress")).toBeTruthy();
    expect(screen.getByText("No run recorded")).toBeTruthy();
    expect(screen.getByText("No idle window is due")).toBeTruthy();
    expect(screen.getByText("No notes queued")).toBeTruthy();
  });

  it("draws a delivery failure as a delivery failure", async () => {
    await mount(harness({ readStatus: async () => failed("transport") }));

    expect(screen.getByText("The request could not be delivered to the engine.")).toBeTruthy();
    expect(
      within(screen.getByTestId("dream-status")).getByRole("button", { name: /try again/i }),
    ).toBeTruthy();
  });

  it("draws a permission refusal as a permission refusal", async () => {
    await mount(harness({ readStatus: async () => failed("permission") }));

    expect(screen.getByText("The engine refused the request for permission reasons.")).toBeTruthy();
    expect(screen.queryByText("The request could not be delivered to the engine.")).toBeNull();
  });

  it("draws an engine error as an engine error", async () => {
    await mount(harness({ readNotes: async () => failed("engine", "queue rewrite failed") }));

    expect(screen.getByText("The engine reported an error.")).toBeTruthy();
    expect(screen.getByText(/queue rewrite failed/)).toBeTruthy();
  });

  it("contains no CJK text in its default English rendering", async () => {
    await mount(harness());

    expect(CJK.test(document.body.textContent ?? "")).toBe(false);
  });

  it("takes every sentence from the injected translator", async () => {
    const t: DreamTranslate = (key) => `T:${key}`;
    await mount(harness(), { t });

    expect(screen.getByText("T:title")).toBeTruthy();
    expect(screen.getByText("T:status.heading")).toBeTruthy();
    expect(screen.getByText("T:notes.heading")).toBeTruthy();
  });
});

describe("settings", () => {
  it("refuses a budget that is not a positive whole number and sends nothing", async () => {
    const user = userEvent.setup();
    const actions = harness();
    await mount(actions);

    const budget = await screen.findByLabelText("Per-run token budget");
    await user.clear(budget);
    await user.type(budget, "0");
    await user.click(screen.getByTestId("dream-save"));

    expect(actions.writeSettings).not.toHaveBeenCalled();
    expect(
      await screen.findByText(
        "The budget must be a whole number of tokens above zero; nothing was sent.",
      ),
    ).toBeTruthy();
    // The field keeps what was typed; nothing was rewritten to a default.
    expect((budget as HTMLInputElement).value).toBe("0");
  });

  it("draws the value the confirming read reports, not the write's answer", async () => {
    const user = userEvent.setup();
    let reads = 0;
    const actions = harness({
      readSettings: vi.fn(async () => {
        reads += 1;
        return ok(reads === 1 ? SETTINGS : { ...SETTINGS, maxPerRun: 9_000 });
      }),
      writeSettings: vi.fn(async () => ok({ ...SETTINGS, maxPerRun: 7_000 })),
    });
    await mount(actions);

    const budget = await screen.findByLabelText("Per-run token budget");
    await user.clear(budget);
    await user.type(budget, "9000");
    await user.click(screen.getByTestId("dream-save"));

    expect(await screen.findByText("Saved; the values below were read back.")).toBeTruthy();
    expect(actions.writeSettings).toHaveBeenCalledWith({
      enabled: true,
      maxPerRun: 9_000,
      tiers: SETTINGS.tiers,
    });
    expect((screen.getByLabelText("Per-run token budget") as HTMLInputElement).value).toBe("9000");
  });

  it("says a save could not be confirmed when the proving read fails", async () => {
    const user = userEvent.setup();
    let reads = 0;
    const actions = harness({
      readSettings: vi.fn(async () => {
        reads += 1;
        return reads === 1 ? ok(SETTINGS) : failed("transport");
      }),
      writeSettings: vi.fn(async () => ok({ ...SETTINGS, maxPerRun: 9_000 })),
    });
    await mount(actions);

    const budget = await screen.findByLabelText("Per-run token budget");
    await user.clear(budget);
    await user.type(budget, "9000");
    await user.click(screen.getByTestId("dream-save"));

    expect(
      await screen.findByText("Saved, but the new values could not be read back."),
    ).toBeTruthy();
    expect(screen.queryByText("Saved; the values below were read back.")).toBeNull();
    // The reader's value stays on screen; only a read can replace it.
    expect((screen.getByLabelText("Per-run token budget") as HTMLInputElement).value).toBe("9000");
  });
});

describe("notes", () => {
  it("refuses a note over the limit without truncating it or sending it", async () => {
    const user = userEvent.setup();
    const actions = harness();
    await mount(actions);

    const field = await screen.findByLabelText("Note");
    const overLong = "x".repeat(2_001);
    fireEvent.change(field, { target: { value: overLong } });
    await user.click(screen.getByTestId("dream-note-add"));

    expect(actions.addNote).not.toHaveBeenCalled();
    expect(
      await screen.findByText(
        "A note may be at most 2000 characters; it was not saved or shortened.",
      ),
    ).toBeTruthy();
    expect((field as HTMLTextAreaElement).value).toHaveLength(2_001);
    expect(screen.getByText("2001 / 2000 characters")).toBeTruthy();
  });

  it("refuses an empty note without sending it", async () => {
    const user = userEvent.setup();
    const actions = harness();
    await mount(actions);

    await user.click(screen.getByTestId("dream-note-add"));

    expect(actions.addNote).not.toHaveBeenCalled();
    expect(
      await screen.findByText("Write something to remember before adding a note."),
    ).toBeTruthy();
  });

  it("disables the composer and says why when the queue is at its cap", async () => {
    const notes = Array.from({ length: 50 }, (_, index) => ({ ...NOTE, id: `note-${index}` }));
    await mount(harness({ readNotes: async () => ok(notes) }));

    expect(await screen.findByTestId("dream-queue-full")).toBeTruthy();
    expect((screen.getByTestId("dream-note-add") as HTMLButtonElement).disabled).toBe(true);
  });

  it("queues a note, clears the draft and draws the re-read list", async () => {
    const user = userEvent.setup();
    let reads = 0;
    const actions = harness({
      readNotes: vi.fn(async () => {
        reads += 1;
        return ok(reads === 1 ? [] : [NOTE]);
      }),
    });
    await mount(actions);

    await screen.findByText("No notes queued");
    const field = screen.getByLabelText("Note");
    fireEvent.change(field, { target: { value: "  Remember the migration test.  " } });
    await user.click(screen.getByTestId("dream-note-add"));

    expect(actions.addNote).toHaveBeenCalledWith("Remember the migration test.", 0);
    expect(await screen.findByText("Remember the migration test.")).toBeTruthy();
    expect((field as HTMLTextAreaElement).value).toBe("");
  });

  it("draws deleted:false as the queue no longer holding the note, not as an error", async () => {
    const user = userEvent.setup();
    const actions = harness({
      readNotes: async () => ok([NOTE]),
      removeNote: vi.fn(async () => ok({ deleted: false })),
    });
    await mount(actions);

    await screen.findByText("Remember the migration test.");
    await user.click(
      screen.getByRole("button", { name: /^Remove: Remember the migration test\.$/ }),
    );

    expect(
      await screen.findByText("The queue no longer held that note; the list was read again."),
    ).toBeTruthy();
    expect(screen.queryByText("The note could not be removed.")).toBeNull();
  });
});

describe("manual run", () => {
  it("draws a declined run as a refusal and never as a started run", async () => {
    const user = userEvent.setup();
    const actions = harness({
      runNow: vi.fn(async () =>
        ok({ started: false as const, reason: "Dream is disabled for this agent." }),
      ),
    });
    await mount(actions);

    await user.click(screen.getByTestId("dream-run-now"));

    expect(await screen.findByText("The engine declined this run; no run started.")).toBeTruthy();
    expect(screen.getByText("Dream is disabled for this agent.")).toBeTruthy();
    expect(screen.queryByText("The run started.")).toBeNull();
    // The refusal proves nothing is running, so the control is usable again.
    expect((screen.getByTestId("dream-run-now") as HTMLButtonElement).disabled).toBe(false);
  });

  it("disables the button while a run is live", async () => {
    const running: DreamStatusView = {
      ...STATUS,
      running: {
        runId: "run-1",
        startedAt: 1_700_000_000_000,
        spentTokens: 120,
        budgetTokens: 5_000,
        tier: "tidy",
      },
    };
    await mount(harness({ readStatus: async () => ok(running) }));

    expect(await screen.findByText("A run is already in progress.")).toBeTruthy();
    expect((screen.getByTestId("dream-run-now") as HTMLButtonElement).disabled).toBe(true);
  });

  it("disables the button in flight, then reads the status back for a started run", async () => {
    const user = userEvent.setup();
    const pending = deferred<DreamOutcome<DreamRunReceipt>>();
    const actions = harness({
      runNow: vi.fn(() => pending.promise),
    });
    await mount(actions);

    await user.click(screen.getByTestId("dream-run-now"));
    expect((screen.getByTestId("dream-run-now") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("dream-run-now").textContent).toBe("Running…");

    await act(async () => {
      pending.resolve(
        ok({ started: true, runId: "run-9", status: null, notes: null, readBackFailures: [] }),
      );
      await new Promise((settle) => setTimeout(settle, 0));
    });

    expect(await screen.findByText("The run started.")).toBeTruthy();
    expect(screen.getByText("Run id: run-9")).toBeTruthy();
    // The receipt had no follow-up reading, so the page asked for both again.
    expect(actions.readStatus).toHaveBeenCalledTimes(2);
    expect(actions.readNotes).toHaveBeenCalledTimes(2);
    expect((screen.getByTestId("dream-run-now") as HTMLButtonElement).disabled).toBe(false);
  });

  it("reports a delivery failure beside the re-read status instead of claiming a start", async () => {
    const user = userEvent.setup();
    const actions = harness({ runNow: vi.fn(async () => failed("transport", "socket closed")) });
    await mount(actions);

    await user.click(screen.getByTestId("dream-run-now"));

    expect(await screen.findByText("The run request failed.")).toBeTruthy();
    expect(screen.getByText("The request could not be delivered to the engine.")).toBeTruthy();
    expect(screen.getByText("socket closed")).toBeTruthy();
    expect(
      screen.getByText(
        "The status above was read again; it is the only proof of whether a run is live.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("The engine declined this run; no run started.")).toBeNull();
    expect(screen.queryByText("The run started.")).toBeNull();
  });
});

describe("scope changes", () => {
  it("drops an answer that belongs to the scope that was left", async () => {
    const first = deferred<DreamOutcome<DreamStatusView>>();
    const second = deferred<DreamOutcome<DreamStatusView>>();
    let calls = 0;
    const actions = harness({
      readStatus: vi.fn(() => {
        calls += 1;
        return calls === 1 ? first.promise : second.promise;
      }),
    });

    const view = await mount(actions, { scopeKey: "agent-a" });
    await waitFor(() => expect(calls).toBe(1));

    view.rerender(<DreamPage actions={actions} formatInstant={formatInstant} scopeKey="agent-b" />);
    await waitFor(() => expect(calls).toBe(2));

    await act(async () => {
      second.resolve(ok(STATUS));
      await new Promise((settle) => setTimeout(settle, 0));
    });
    expect(await screen.findByText("Enabled")).toBeTruthy();

    // The answer the previous scope owed arrives late; it must not move this page.
    await act(async () => {
      first.resolve(ok({ ...STATUS, enabled: false }));
      await new Promise((settle) => setTimeout(settle, 0));
    });

    expect(screen.getByText("Enabled")).toBeTruthy();
    expect(screen.queryByText("Disabled")).toBeNull();
  });
});
