// @vitest-environment jsdom
/**
 * The desktop dream page container.
 *
 * The tests pin the wiring between a pane's transport and the shared dream page
 * body: what each reading becomes, what a refusal keeps, what a dangling claim
 * does, and what happens to an answer that arrives after the pane moved. The
 * transport is a fake and the page is the real shared body, so no bridge, no
 * route and no Electron are involved.
 *
 * The page's own transitions are already covered by the page's tests. What is
 * checked here is the half this container owns: the eight verbs it builds, the
 * `scopeKey` it hands the page so the page's reset fires, and the fact that a
 * pane without a claim never reaches the transport at all.
 */

import type { ReactElement } from "react";

import { act, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi, type Mock } from "vitest";

import type {
  DreamFailureKind,
  DreamFailureView,
  DreamPageProps,
  DreamSettingsPatch,
} from "@haruyuki/ui";
import { DreamPage } from "@haruyuki/ui";

import {
  DreamPageContainer,
  useDreamPageContainer,
  type DreamPageContainerOptions,
  type DreamPaneFacts,
  type DreamPageTransport,
  type DreamTransportFailure,
  type DreamTransportFailureCode,
  type DreamTransportReply,
} from "../dream-page-container.js";
import {
  DREAM_PAGE_NO_CLAIM_SENTENCE,
  DREAM_PAGE_TRANSPORT_THREW_SENTENCE,
  DREAM_PAGE_UNREADABLE_CLEAR_SENTENCE,
  DREAM_PAGE_UNREADABLE_RUN_SENTENCE,
  dreamClearReceiptOf,
  dreamFailureKindOf,
  dreamFailureViewOf,
  dreamNoClaimFailure,
  dreamNotesViewOf,
  dreamNoteViewOf,
  dreamPaneIsReadable,
  dreamRemoveReceiptOf,
  dreamRunReceiptOf,
  dreamScopeKeyOf,
  dreamSettingsViewOf,
  dreamStatusViewOf,
} from "../dream-page-state.js";

/* ------------------------------------------------------------------------- */
/* Fixtures                                                                  */
/* ------------------------------------------------------------------------- */

/** The pane that may ask: every fact known and the claim held. */
const PANE: DreamPaneFacts = {
  homeId: "home-a",
  agentId: "agent-a",
  conversationId: "conv-1",
  generation: 7,
  claimAvailable: true,
};

/** A pane with no claim: nothing it asks could be attributed. */
const UNCLAIMED_PANE: DreamPaneFacts = {
  homeId: "home-a",
  agentId: "agent-a",
  conversationId: "conv-1",
  generation: 7,
  claimAvailable: false,
};

/** The status reading a healthy route forwards. */
const STATUS_READING = {
  enabled: true,
  running: null,
  nextEligibleAt: "2026-12-06T00:00:00.000Z",
  lastRun: {
    runId: "run-1",
    status: "completed",
    triggerSource: "manual",
    startedAt: 1_700_000_000_000,
    endedAt: 1_700_000_900_000,
  },
};

/** The settings reading a healthy route forwards. */
const SETTINGS_READING = {
  agentId: "agent-a",
  enabled: true,
  maxPerRun: 5_000,
  tiers: { shallow: true, deep: false },
};

/** The settings reading after a save, as the confirming read reports it. */
const SAVED_SETTINGS_READING = {
  ...SETTINGS_READING,
  enabled: false,
  maxPerRun: 8_000,
  tiers: { shallow: false, deep: true },
};

/** One queued note. */
const NOTE_READING = {
  id: "note-1",
  text: "Remember the release",
  author: "user",
  createdAt: 1_700_000_100_000,
  lastOutcome: null,
};

/** The note a successful append answers with. */
const APPENDED_NOTE_READING = {
  id: "note-2",
  text: "A fresh note",
  author: "user",
  createdAt: 1_700_000_200_000,
};

/** The settings patch the page's draft produces from {@link SETTINGS_READING}. */
const SETTINGS_PATCH: DreamSettingsPatch = {
  enabled: true,
  maxPerRun: 5_000,
  tiers: { shallow: true, deep: false },
};

/** One fake transport: every method a spy, so the tests can name one call. */
interface FakeTransport {
  readonly transport: DreamPageTransport;
  readonly readStatus: Mock<DreamPageTransport["readStatus"]>;
  readonly readSettings: Mock<DreamPageTransport["readSettings"]>;
  readonly readNotes: Mock<DreamPageTransport["readNotes"]>;
  readonly writeSettings: Mock<DreamPageTransport["writeSettings"]>;
  readonly addNote: Mock<DreamPageTransport["addNote"]>;
  readonly removeNote: Mock<DreamPageTransport["removeNote"]>;
  readonly runNow: Mock<DreamPageTransport["runNow"]>;
  readonly clearNotes: Mock<DreamPageTransport["clearNotes"]>;
}

/** The receipt a healthy started run answers with. */
const RUN_RECEIPT = {
  started: true,
  runId: "run-2",
  status: STATUS_READING,
  notes: [NOTE_READING],
  readBackFailures: [],
};

/** The receipt a healthy clear answers with. */
const CLEAR_RECEIPT = { cleared: 1 };

/** Build a fake transport; `overrides` replaces single methods. */
function makeTransport(overrides: Partial<DreamPageTransport> = {}): FakeTransport {
  const readStatus = vi.fn<DreamPageTransport["readStatus"]>(async () => ({
    ok: true,
    reading: STATUS_READING,
  }));
  const readSettings = vi.fn<DreamPageTransport["readSettings"]>(async () => ({
    ok: true,
    reading: SETTINGS_READING,
  }));
  const readNotes = vi.fn<DreamPageTransport["readNotes"]>(async () => ({
    ok: true,
    reading: [NOTE_READING],
  }));
  const writeSettings = vi.fn<DreamPageTransport["writeSettings"]>(async () => ({
    ok: true,
    reading: SETTINGS_READING,
  }));
  const addNote = vi.fn<DreamPageTransport["addNote"]>(async () => ({
    ok: true,
    reading: APPENDED_NOTE_READING,
  }));
  const removeNote = vi.fn<DreamPageTransport["removeNote"]>(async () => ({
    ok: true,
    reading: { deleted: true },
  }));
  const runNow = vi.fn<DreamPageTransport["runNow"]>(async () => ({
    ok: true,
    reading: RUN_RECEIPT,
  }));
  const clearNotes = vi.fn<DreamPageTransport["clearNotes"]>(async () => ({
    ok: true,
    reading: CLEAR_RECEIPT,
  }));

  const transport: DreamPageTransport = {
    readStatus: overrides.readStatus ?? readStatus,
    readSettings: overrides.readSettings ?? readSettings,
    readNotes: overrides.readNotes ?? readNotes,
    writeSettings: overrides.writeSettings ?? writeSettings,
    addNote: overrides.addNote ?? addNote,
    removeNote: overrides.removeNote ?? removeNote,
    runNow: overrides.runNow ?? runNow,
    clearNotes: overrides.clearNotes ?? clearNotes,
  };

  return {
    transport,
    readStatus: transport.readStatus as Mock<DreamPageTransport["readStatus"]>,
    readSettings: transport.readSettings as Mock<DreamPageTransport["readSettings"]>,
    readNotes: transport.readNotes as Mock<DreamPageTransport["readNotes"]>,
    writeSettings: transport.writeSettings as Mock<DreamPageTransport["writeSettings"]>,
    addNote: transport.addNote as Mock<DreamPageTransport["addNote"]>,
    removeNote: transport.removeNote as Mock<DreamPageTransport["removeNote"]>,
    runNow: transport.runNow as Mock<DreamPageTransport["runNow"]>,
    clearNotes: transport.clearNotes as Mock<DreamPageTransport["clearNotes"]>,
  };
}

/** A classified failure the route could have produced. */
function failure(
  code: DreamTransportFailureCode,
  engineText: string | null = null,
): DreamTransportFailure {
  return { ok: false, code, detail: `The route answered ${code}.`, engineText };
}

/** Render the shared body with the container's props for one pane. */
function DreamHarness({
  transport,
  pane,
}: {
  readonly transport: DreamPageTransport;
  readonly pane: DreamPaneFacts;
}): ReactElement {
  const props: DreamPageProps = useDreamPageContainer({ transport, pane });

  return <DreamPage {...props} />;
}

/* ------------------------------------------------------------------------- */
/* The pane's key and readability                                            */
/* ------------------------------------------------------------------------- */

describe("the pane's scope", () => {
  it("keys the page by every pane fact and calls a pane readable only when the claim is held", () => {
    const key = dreamScopeKeyOf(PANE);

    expect(dreamScopeKeyOf({ ...PANE })).toBe(key);
    expect(dreamScopeKeyOf({ ...PANE, homeId: "home-b" })).not.toBe(key);
    expect(dreamScopeKeyOf({ ...PANE, agentId: "agent-b" })).not.toBe(key);
    expect(dreamScopeKeyOf({ ...PANE, conversationId: "conv-2" })).not.toBe(key);
    expect(dreamScopeKeyOf({ ...PANE, generation: 8 })).not.toBe(key);
    expect(dreamScopeKeyOf(UNCLAIMED_PANE)).not.toBe(key);

    expect(dreamPaneIsReadable(PANE)).toBe(true);
    expect(dreamPaneIsReadable(UNCLAIMED_PANE)).toBe(false);
    expect(dreamPaneIsReadable({ ...PANE, homeId: null })).toBe(false);
    expect(dreamPaneIsReadable({ ...PANE, agentId: "" })).toBe(false);
    expect(dreamPaneIsReadable({ ...PANE, conversationId: null })).toBe(false);
    expect(dreamPaneIsReadable({ ...PANE, generation: null })).toBe(false);
  });
});

/* ------------------------------------------------------------------------- */
/* The pure mapping                                                          */
/* ------------------------------------------------------------------------- */

describe("the answer mapping", () => {
  it("decodes the readings the route forwards and keeps a missing nullable member malformed", () => {
    expect(dreamStatusViewOf(STATUS_READING)).toEqual({
      enabled: true,
      running: null,
      nextEligibleAt: "2026-12-06T00:00:00.000Z",
      lastRun: {
        runId: "run-1",
        status: "completed",
        triggerSource: "manual",
        startedAt: 1_700_000_000_000,
        endedAt: 1_700_000_900_000,
      },
    });

    expect(dreamStatusViewOf({ ...STATUS_READING, running: undefined })).toBeNull();
    expect(dreamStatusViewOf({ ...STATUS_READING, enabled: "true" })).toBeNull();
    expect(dreamStatusViewOf(null)).toBeNull();

    expect(dreamSettingsViewOf(SETTINGS_READING)).toEqual({
      enabled: true,
      maxPerRun: 5_000,
      tiers: { shallow: true, deep: false },
    });
    expect(dreamSettingsViewOf({ ...SETTINGS_READING, maxPerRun: 0 })).toBeNull();
    expect(dreamSettingsViewOf({ ...SETTINGS_READING, tiers: { shallow: "yes" } })).toBeNull();

    expect(dreamNotesViewOf([NOTE_READING])).toEqual([
      {
        id: "note-1",
        text: "Remember the release",
        author: "user",
        createdAt: 1_700_000_100_000,
        lastOutcome: null,
      },
    ]);
    expect(dreamNotesViewOf({ notes: [] })).toBeNull();
    expect(dreamNotesViewOf([NOTE_READING, { ...NOTE_READING, id: "" }])).toBeNull();
    expect(dreamNoteViewOf(APPENDED_NOTE_READING)?.lastOutcome).toBeNull();

    expect(dreamRemoveReceiptOf({ deleted: false })).toEqual({ deleted: false });
    expect(dreamRemoveReceiptOf({ deleted: "false" })).toBeNull();

    expect(dreamRunReceiptOf(RUN_RECEIPT)).toEqual({
      started: true,
      runId: "run-2",
      status: dreamStatusViewOf(STATUS_READING),
      notes: dreamNotesViewOf([NOTE_READING]),
      readBackFailures: [],
    });
    // A started run whose follow-up reads produced nothing is still a started run.
    expect(
      dreamRunReceiptOf({
        ...RUN_RECEIPT,
        runId: null,
        status: null,
        notes: null,
        readBackFailures: [
          {
            kind: "transport",
            message: "The run started, but its status could not be read back.",
            engineText: null,
          },
        ],
      }),
    ).toEqual({
      started: true,
      runId: null,
      status: null,
      notes: null,
      readBackFailures: [
        {
          kind: "transport",
          message: "The run started, but its status could not be read back.",
          engineText: null,
        },
      ],
    });
    // The declined arm is a receipt, not a failure.
    expect(dreamRunReceiptOf({ started: false, reason: "the queue is disabled" })).toEqual({
      started: false,
      reason: "the queue is disabled",
    });
    expect(dreamRunReceiptOf({ started: false })).toBeNull();
    expect(dreamRunReceiptOf({ ...RUN_RECEIPT, runId: 7 })).toBeNull();
    expect(dreamRunReceiptOf({ ...RUN_RECEIPT, readBackFailures: "none" })).toBeNull();
    expect(
      dreamRunReceiptOf({
        ...RUN_RECEIPT,
        readBackFailures: [{ kind: "unexpected", message: "x", engineText: null }],
      }),
    ).toBeNull();

    expect(dreamClearReceiptOf({ cleared: 0 })).toEqual({ cleared: 0 });
    expect(dreamClearReceiptOf({ cleared: 2 })).toEqual({ cleared: 2 });
    expect(dreamClearReceiptOf({ cleared: -1 })).toBeNull();
    expect(dreamClearReceiptOf({ cleared: 1.5 })).toBeNull();
    expect(dreamClearReceiptOf(null)).toBeNull();
  });

  it("classifies each code once and keeps the engine's words on a refusal", () => {
    const kinds: readonly [DreamTransportFailureCode, DreamFailureKind][] = [
      ["refused", "refused"],
      ["not-claimed", "permission"],
      ["claim-mismatch", "permission"],
      ["invalid-request", "invalid"],
      ["engine-failed", "engine"],
      ["timeout", "transport"],
      ["disconnected", "transport"],
      ["transport-failed", "transport"],
      ["unreadable-answer", "malformed"],
      ["stale", "transport"],
    ];

    for (const [code, kind] of kinds) {
      expect(dreamFailureKindOf(code)).toBe(kind);
    }

    expect(dreamFailureKindOf("a-code-from-a-newer-route")).toBe("malformed");

    const refusal: DreamFailureView = dreamFailureViewOf(
      failure("refused", "No dream run holds the lock."),
    );

    expect(refusal).toEqual({
      kind: "refused",
      message: "The route answered refused.",
      engineText: "No dream run holds the lock.",
    });
  });
});

/* ------------------------------------------------------------------------- */
/* The container                                                             */
/* ------------------------------------------------------------------------- */

describe("the container", () => {
  it("answers every reading with the local failure and sends nothing without a claim", async () => {
    const { transport, readStatus, readSettings, readNotes } = makeTransport();

    render(<DreamHarness transport={transport} pane={UNCLAIMED_PANE} />);

    const status = await screen.findByTestId("dream-status");

    expect(
      within(status).getByText("The request could not be delivered to the engine."),
    ).toBeDefined();
    expect(within(status).getByText(DREAM_PAGE_NO_CLAIM_SENTENCE)).toBeDefined();
    expect(readStatus).not.toHaveBeenCalled();
    expect(readSettings).not.toHaveBeenCalled();
    expect(readNotes).not.toHaveBeenCalled();
  });

  it("draws a ready status, the read settings and the queue from the transport", async () => {
    const { transport } = makeTransport({
      readNotes: vi.fn<DreamPageTransport["readNotes"]>(async () => ({
        ok: true,
        reading: [],
      })),
    });

    render(<DreamHarness transport={transport} pane={PANE} />);

    const status = await screen.findByTestId("dream-status");

    expect(within(status).getByText("Enabled")).toBeDefined();
    expect(within(status).getByText("completed (manual) · 2023-11-14T22:28:20Z")).toBeDefined();

    const budget = await screen.findByTestId("dream-budget");

    expect((within(budget).getByRole("textbox") as HTMLInputElement).value).toBe("5000");
    // An empty queue is a measured answer, not an unread one: the page draws its
    // empty state instead of a column of unknowns.
    expect(await screen.findByText("No notes queued")).toBeDefined();
    expect(await screen.findByText("The next dream run reads this queue.")).toBeDefined();
    // The container offers the run verb, so the page draws the budget field and
    // the button instead of its "no manual run" hint.
    expect(await screen.findByTestId("dream-run-budget")).toBeDefined();
    expect(screen.getByTestId("dream-run-now")).toBeDefined();
    expect(screen.queryByText("This host does not provide a manual dream run.")).toBeNull();
  });

  it("re-reads the settings after a save and draws the read-back value, not the receipt", async () => {
    const user = userEvent.setup();
    const { transport, readSettings, writeSettings } = makeTransport();

    readSettings
      .mockResolvedValueOnce({ ok: true, reading: SETTINGS_READING })
      .mockResolvedValueOnce({ ok: true, reading: SAVED_SETTINGS_READING });

    render(<DreamHarness transport={transport} pane={PANE} />);

    await screen.findByText("Allow dream runs for this agent");

    await user.click(screen.getByTestId("dream-save"));

    await waitFor(() => expect(readSettings).toHaveBeenCalledTimes(2));

    expect(writeSettings).toHaveBeenCalledWith(SETTINGS_PATCH);
    expect(await screen.findByText("Saved; the values below were read back.")).toBeDefined();

    const budget = screen.getByTestId("dream-budget");

    expect((within(budget).getByRole("textbox") as HTMLInputElement).value).toBe("8000");
  });

  it("keeps the engine's refusal sentence when a settings write is declined", async () => {
    const user = userEvent.setup();
    const { transport, readSettings, writeSettings } = makeTransport({
      writeSettings: vi.fn(async () =>
        failure("refused", "Dream settings are read-only for this agent."),
      ),
    });

    readSettings
      .mockResolvedValueOnce({ ok: true, reading: SETTINGS_READING })
      .mockResolvedValueOnce({ ok: true, reading: SAVED_SETTINGS_READING });

    render(<DreamHarness transport={transport} pane={PANE} />);

    await screen.findByText("Allow dream runs for this agent");

    await user.click(screen.getByTestId("dream-save"));

    const notice = await screen.findByTestId("dream-settings-notice");

    expect(within(notice).getByText("The settings could not be saved.")).toBeDefined();
    expect(within(notice).getByText("Dream settings are read-only for this agent.")).toBeDefined();
    expect(writeSettings).toHaveBeenCalledTimes(1);
    expect(readSettings).toHaveBeenCalledTimes(1);
  });

  it("re-reads the queue after an append and reports the note was queued", async () => {
    const user = userEvent.setup();
    const { transport, readNotes, addNote } = makeTransport();

    readNotes
      .mockResolvedValueOnce({ ok: true, reading: [NOTE_READING] })
      .mockResolvedValueOnce({ ok: true, reading: [NOTE_READING, APPENDED_NOTE_READING] });

    render(<DreamHarness transport={transport} pane={PANE} />);

    await screen.findByText("Remember the release");

    await user.type(screen.getByTestId("dream-note-input"), "A fresh note");
    await user.click(screen.getByTestId("dream-note-add"));

    await waitFor(() => expect(readNotes).toHaveBeenCalledTimes(2));

    expect(addNote).toHaveBeenCalledWith("A fresh note", 1);
    expect(await screen.findByText("Note queued.")).toBeDefined();
    expect(await screen.findByText("A fresh note", { selector: "p" })).toBeDefined();
  });

  it("draws deleted:false as already gone and re-reads the queue", async () => {
    const user = userEvent.setup();
    const { transport, readNotes, removeNote } = makeTransport({
      removeNote: vi.fn<DreamPageTransport["removeNote"]>(async () => ({
        ok: true,
        reading: { deleted: false },
      })),
    });

    render(<DreamHarness transport={transport} pane={PANE} />);

    await screen.findByText("Remember the release");

    await user.click(screen.getByRole("button", { name: /Remove: Remember the release/ }));

    await waitFor(() => expect(readNotes).toHaveBeenCalledTimes(2));

    expect(removeNote).toHaveBeenCalledWith("note-1");
    expect(
      await screen.findByText("The queue no longer held that note; the list was read again."),
    ).toBeDefined();
    expect(screen.getByText("Remember the release")).toBeDefined();
  });

  it("drops an answer that arrives after the pane moved", async () => {
    const pending: Array<(reply: DreamTransportReply) => void> = [];
    const readStatus = vi.fn<DreamPageTransport["readStatus"]>(
      () =>
        new Promise<DreamTransportReply>((resolve) => {
          pending.push(resolve);
        }),
    );
    const { transport } = makeTransport({ readStatus });

    const view = render(<DreamHarness transport={transport} pane={PANE} />);

    await waitFor(() => expect(readStatus).toHaveBeenCalledTimes(1));

    view.rerender(<DreamHarness transport={transport} pane={{ ...PANE, generation: 8 }} />);

    await waitFor(() => expect(readStatus).toHaveBeenCalledTimes(2));

    const status = await screen.findByTestId("dream-status");
    const stale = pending[0];
    const current = pending[1];

    expect(stale).toBeDefined();
    expect(current).toBeDefined();

    if (stale === undefined || current === undefined) throw new Error("both reads were not sent");

    // The old scope's answer arrives after the pane moved. The page's
    // generation guard must drop it rather than paint it under the new pane.
    await act(async () => {
      stale({ ok: true, reading: { ...STATUS_READING, enabled: true } });
    });

    expect(within(status).queryByText("Enabled")).toBeNull();

    await act(async () => {
      current({ ok: true, reading: { ...STATUS_READING, enabled: false } });
    });

    await waitFor(() => expect(within(status).getByText("Disabled")).toBeDefined());
    expect(within(status).queryByText("Enabled")).toBeNull();
  });

  it("starts a run with the budget the reader typed and draws the started receipt", async () => {
    const user = userEvent.setup();
    const { transport, runNow } = makeTransport();

    render(<DreamHarness transport={transport} pane={PANE} />);

    await screen.findByTestId("dream-run-budget");
    // The test id sits on the field's wrapping element, so the text box inside is
    // the element a reader types into.
    await user.type(within(screen.getByTestId("dream-run-budget")).getByRole("textbox"), "40000");
    await user.click(screen.getByTestId("dream-run-now"));

    await waitFor(() => expect(runNow).toHaveBeenCalledWith(40_000));

    expect(await screen.findByText("The run started.")).toBeDefined();
    expect(await screen.findByText("Run id: run-2")).toBeDefined();
    expect(screen.queryByText(/part of the follow-up state could not be read/)).toBeNull();
  });

  it("reports a started run whose read-back failed as started, with the failure named", async () => {
    const user = userEvent.setup();
    const { transport } = makeTransport({
      runNow: vi.fn<DreamPageTransport["runNow"]>(async () => ({
        ok: true,
        reading: {
          started: true,
          runId: null,
          status: null,
          notes: null,
          readBackFailures: [
            {
              kind: "transport",
              message: "The run started, but its status could not be read back.",
              engineText: null,
            },
            {
              kind: "transport",
              message: "The run started, but its note queue could not be read back.",
              engineText: null,
            },
          ],
        },
      })),
    });

    render(<DreamHarness transport={transport} pane={PANE} />);

    await screen.findByTestId("dream-run-budget");
    await user.click(screen.getByTestId("dream-run-now"));

    // The run started: the missing follow-up state is named beside it instead of
    // the whole answer becoming a failure.
    expect(await screen.findByText("The run started.")).toBeDefined();
    expect(
      await screen.findByText(
        "The run started, but part of the follow-up state could not be read.",
      ),
    ).toBeDefined();
    expect(
      await screen.findByText("The run started, but its status could not be read back."),
    ).toBeDefined();
    expect(
      await screen.findByText("The run started, but its note queue could not be read back."),
    ).toBeDefined();
  });

  it("refuses a declined run with the engine's sentence and never clamps the budget", async () => {
    const { transport, runNow } = makeTransport({
      runNow: vi.fn<DreamPageTransport["runNow"]>(async () => ({
        ok: false,
        code: "refused",
        detail: "the engine declined the dream run",
        engineText: "a dream run already holds the lock",
      })),
    });

    const { result } = renderHook(() => useDreamPageContainer({ transport, pane: PANE }));

    // The page refuses a budget above its own ceiling before asking, so this
    // verb is called directly: the point is that this layer hands the number on
    // rather than rounding it into one the engine might accept.
    const outcome = await result.current.actions.runNow?.(250_000);

    expect(runNow).toHaveBeenCalledWith(250_000);
    expect(outcome).toEqual({
      ok: false,
      failure: {
        kind: "refused",
        message: "the engine declined the dream run",
        engineText: "a dream run already holds the lock",
      },
    });
  });

  it("clears the queue and draws the engine's list read back empty", async () => {
    const user = userEvent.setup();
    const { transport, readNotes, clearNotes } = makeTransport();

    readNotes
      .mockResolvedValueOnce({ ok: true, reading: [NOTE_READING] })
      .mockResolvedValueOnce({ ok: true, reading: [] });

    render(<DreamHarness transport={transport} pane={PANE} />);

    await screen.findByText("Remember the release");

    await user.click(screen.getByTestId("dream-notes-clear"));

    await waitFor(() => expect(clearNotes).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(readNotes).toHaveBeenCalledTimes(2));

    expect(await screen.findByText("Cleared 1 note(s); the queue was read again.")).toBeDefined();
    expect(await screen.findByText("No notes queued")).toBeDefined();
  });

  it("keeps the engine's queue when a clear is refused", async () => {
    const user = userEvent.setup();
    const { transport, readNotes } = makeTransport({
      clearNotes: vi.fn(async () => failure("refused", "the queue is read-only for this agent.")),
    });

    render(<DreamHarness transport={transport} pane={PANE} />);

    await screen.findByText("Remember the release");

    await user.click(screen.getByTestId("dream-notes-clear"));

    expect(await screen.findByText("The notes could not be cleared.")).toBeDefined();
    expect(await screen.findByText("the queue is read-only for this agent.")).toBeDefined();
    // The queue on screen is still the one the engine reports, and it was read
    // again rather than emptied locally.
    expect(await screen.findByText("Remember the release")).toBeDefined();
    await waitFor(() => expect(readNotes).toHaveBeenCalledTimes(2));
  });

  it("reports an unreadable run or clear receipt instead of inventing one", async () => {
    const { transport } = makeTransport({
      runNow: vi.fn<DreamPageTransport["runNow"]>(async () => ({
        ok: true,
        reading: { started: true },
      })),
      clearNotes: vi.fn<DreamPageTransport["clearNotes"]>(async () => ({
        ok: true,
        reading: { cleared: "many" },
      })),
    });

    const { result } = renderHook(() => useDreamPageContainer({ transport, pane: PANE }));

    await expect(result.current.actions.runNow?.(null)).resolves.toEqual({
      ok: false,
      failure: {
        kind: "malformed",
        message: DREAM_PAGE_UNREADABLE_RUN_SENTENCE,
        engineText: null,
      },
    });
    await expect(result.current.actions.clearNotes?.()).resolves.toEqual({
      ok: false,
      failure: {
        kind: "malformed",
        message: DREAM_PAGE_UNREADABLE_CLEAR_SENTENCE,
        engineText: null,
      },
    });
  });

  it("drops a late run answer after the pane moved", async () => {
    const pending: Array<(reply: DreamTransportReply) => void> = [];
    const runNow = vi.fn<DreamPageTransport["runNow"]>(
      () =>
        new Promise<DreamTransportReply>((resolve) => {
          pending.push(resolve);
        }),
    );
    const user = userEvent.setup();
    const { transport } = makeTransport({ runNow });

    const view = render(<DreamHarness transport={transport} pane={PANE} />);

    await screen.findByTestId("dream-run-budget");
    await user.click(screen.getByTestId("dream-run-now"));

    await waitFor(() => expect(runNow).toHaveBeenCalledTimes(1));

    view.rerender(<DreamHarness transport={transport} pane={{ ...PANE, generation: 8 }} />);

    const stale = pending[0];

    if (stale === undefined) throw new Error("the run was not sent");

    // The old scope's started receipt arrives after the pane moved. The page's
    // generation guard must drop it rather than paint a run under the new pane.
    await act(async () => {
      stale({ ok: true, reading: RUN_RECEIPT });
    });

    expect(screen.queryByText("The run started.")).toBeNull();
    expect(screen.queryByText("Run id: run-2")).toBeNull();
  });

  it("turns a transport that throws into the channel's failure sentence", async () => {
    const { transport } = makeTransport({
      readStatus: vi.fn(async () => {
        throw new Error("ipc closed");
      }),
    });

    render(<DreamHarness transport={transport} pane={PANE} />);

    const status = await screen.findByTestId("dream-status");

    await waitFor(() =>
      expect(
        within(status).getByText("The request could not be delivered to the engine."),
      ).toBeDefined(),
    );
    expect(within(status).getByText(DREAM_PAGE_TRANSPORT_THREW_SENTENCE)).toBeDefined();
  });

  it("renders through the component export and answers directly called verbs", async () => {
    const { transport } = makeTransport();
    const options: DreamPageContainerOptions = { transport, pane: PANE };

    render(<DreamPageContainer {...options} />);

    expect(await screen.findByTestId("dream-page")).toBeDefined();

    const { result } = renderHook(() => useDreamPageContainer({ transport, pane: UNCLAIMED_PANE }));
    const outcome = await result.current.actions.readStatus();

    expect(outcome).toEqual({ ok: false, failure: dreamNoClaimFailure() });
  });
});
