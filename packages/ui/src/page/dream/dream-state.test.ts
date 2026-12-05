/**
 * The dream page's rules, without a DOM.
 *
 * Each case here is one of the four rules the page exists to keep, driven through
 * the pure transitions:
 *
 * - an unread value is `unknown`, never a default;
 * - a declined run is a refusal, and a delivery failure is not a decline;
 * - a save is proven by a read, and the write's own answer is not the value;
 * - an invalid draft is refused with no request, and `deleted: false` is not an
 *   error.
 *
 * The component test next door proves the same sentences reach a reader; this one
 * proves the transitions behind them cannot produce another outcome.
 */

import { describe, expect, it } from "vitest";

import type {
  DreamFailureKind,
  DreamFailureView,
  DreamNoteView,
  DreamSettingsView,
  DreamStatusView,
} from "./contract.js";
import {
  beginDreamAddNote,
  beginDreamClearNotes,
  beginDreamRemoveNote,
  beginDreamRun,
  beginDreamSettingsSave,
  checkDreamNoteDraft,
  dreamBeginLoad,
  dreamCanClearNotes,
  dreamDraftFromSettings,
  dreamRunBlockedReason,
  editDreamBudgetText,
  editDreamNoteText,
  editDreamRunBudgetText,
  initialDreamPageState,
  parseDreamBudgetDraft,
  parseDreamRunBudgetDraft,
  settleDreamAddNote,
  settleDreamClearNotes,
  settleDreamRemoveNote,
  settleDreamRun,
  settleDreamSettingsWrite,
  settleNotesRead,
  settleSettingsRead,
  settleStatusRead,
  toggleDreamEnabled,
  toggleDreamTier,
  type DreamPageState,
} from "./state.js";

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

/** One failure with a distinguishable host sentence and engine text. */
function failure(kind: DreamFailureKind, engineText: string | null = null): DreamFailureView {
  return { kind, message: `host says ${kind}`, engineText };
}

/** A state whose three reads have all landed. */
function loadedState(): DreamPageState {
  let state = initialDreamPageState();
  state = settleStatusRead(state, { ok: true, value: STATUS }).state;
  state = settleSettingsRead(state, { ok: true, value: SETTINGS }).state;
  state = settleNotesRead(state, { ok: true, value: [NOTE] }).state;

  return state;
}

describe("initial state", () => {
  it("writes unknown for every reading instead of guessing a value", () => {
    const state = initialDreamPageState();

    expect(state.status).toEqual({ kind: "unknown" });
    expect(state.settings).toEqual({ kind: "unknown" });
    expect(state.notes).toEqual({ kind: "unknown" });
    expect(state.draft).toBeNull();
    expect(state.run).toEqual({ kind: "idle" });
  });

  it("asks for the three reads once and marks them loading", () => {
    const next = dreamBeginLoad(initialDreamPageState());

    expect(next.effects).toEqual([
      { kind: "read-status" },
      { kind: "read-settings" },
      { kind: "read-notes" },
    ]);
    expect(next.state.status.kind).toBe("loading");
    expect(next.state.settings.kind).toBe("loading");
    expect(next.state.notes.kind).toBe("loading");
  });

  it("keeps a failed read as an error rather than an empty value", () => {
    const next = settleStatusRead(initialDreamPageState(), {
      ok: false,
      failure: failure("transport"),
    });

    expect(next.state.status).toEqual({ kind: "error", failure: failure("transport") });
  });
});

describe("budget validation", () => {
  it.each(["0", "-4", "1.5", "abc", "", "  ", "1e3"])(
    "refuses %j as not a positive whole number",
    (text) => {
      expect(parseDreamBudgetDraft(text)).toBeNull();
    },
  );

  it.each([
    ["5000", 5_000],
    [" 42 ", 42],
    ["007", 7],
  ])("accepts %j as %i tokens", (text, tokens) => {
    expect(parseDreamBudgetDraft(text)).toBe(tokens);
  });
});

describe("settings save and read-back", () => {
  it("sends every drawn knob and nothing else", () => {
    const state = editDreamBudgetText(loadedState(), "9000");
    const next = beginDreamSettingsSave(state);

    expect(next.effects).toEqual([
      { kind: "write-settings", patch: { enabled: true, maxPerRun: 9_000, tiers: SETTINGS.tiers } },
    ]);
    expect(next.state.savingSettings).toBe(true);
  });

  it("refuses an invalid budget with no request and keeps the draft", () => {
    const state = editDreamBudgetText(loadedState(), "0");
    const next = beginDreamSettingsSave(state);

    expect(next.effects).toEqual([]);
    expect(next.state.settingsNotice).toEqual({
      kind: "refused",
      reason: "budget-not-positive",
    });
    expect(next.state.draft?.budgetText).toBe("0");
  });

  it("does not paint the write's own answer as the new value", () => {
    const state = editDreamBudgetText(loadedState(), "9000");
    const written = beginDreamSettingsSave(state).state;
    const receipt: DreamSettingsView = { ...SETTINGS, maxPerRun: 7_000 };
    const next = settleDreamSettingsWrite(written, { ok: true, value: receipt });

    expect(next.state.draft?.budgetText).toBe("9000");
    expect(next.state.settingsPendingRead).toBe(true);
    expect(next.effects).toEqual([{ kind: "read-settings" }]);
  });

  it("draws the confirming read and reports it saved", () => {
    const state = editDreamBudgetText(loadedState(), "9000");
    const written = settleDreamSettingsWrite(beginDreamSettingsSave(state).state, {
      ok: true,
      value: SETTINGS,
    }).state;
    const confirmed = settleSettingsRead(written, {
      ok: true,
      value: { ...SETTINGS, maxPerRun: 9_000 },
    });

    expect(confirmed.state.draft?.budgetText).toBe("9000");
    expect(confirmed.state.settingsPendingRead).toBe(false);
    expect(confirmed.state.settingsNotice).toEqual({ kind: "saved" });
  });

  it("says a save could not be confirmed when the proving read fails", () => {
    const state = editDreamBudgetText(loadedState(), "9000");
    const written = settleDreamSettingsWrite(beginDreamSettingsSave(state).state, {
      ok: true,
      value: SETTINGS,
    }).state;
    const failed = settleSettingsRead(written, { ok: false, failure: failure("transport") });

    expect(failed.state.settingsNotice).toEqual({
      kind: "saved-unconfirmed",
      failure: failure("transport"),
    });
    expect(failed.state.settingsPendingRead).toBe(false);
    // The reader's draft is left alone; the read did not prove anything about it.
    expect(failed.state.draft?.budgetText).toBe("9000");
  });

  it("reports a failed write as a failure and leaves the draft", () => {
    const state = editDreamBudgetText(loadedState(), "9000");
    const next = settleDreamSettingsWrite(beginDreamSettingsSave(state).state, {
      ok: false,
      failure: failure("permission", "Dream settings are locked."),
    });

    expect(next.state.settingsNotice).toEqual({
      kind: "failed",
      failure: failure("permission", "Dream settings are locked."),
    });
    expect(next.state.draft?.budgetText).toBe("9000");
  });

  it("keeps the draft wired to the toggle and tier switches", () => {
    let state = loadedState();
    state = toggleDreamEnabled(state, false);
    state = toggleDreamTier(state, "think", true);

    expect(state.draft?.enabled).toBe(false);
    expect(state.draft?.tiers).toEqual({ tidy: true, think: true });
    // Sorted output, whatever order the engine reported.
    expect(Object.keys(dreamDraftFromSettings(SETTINGS).tiers)).toEqual(["think", "tidy"]);
  });
});

describe("note validation", () => {
  it("refuses an empty or whitespace draft", () => {
    expect(checkDreamNoteDraft("", null)).toEqual({ ok: false, reason: "note-empty" });
    expect(checkDreamNoteDraft(" \n\t ", null)).toEqual({ ok: false, reason: "note-empty" });
  });

  it("refuses a note of 2001 characters and accepts 2000", () => {
    expect(checkDreamNoteDraft("x".repeat(2_001), null)).toEqual({
      ok: false,
      reason: "note-too-long",
    });
    expect(checkDreamNoteDraft("x".repeat(2_000), null)).toEqual({
      ok: true,
      text: "x".repeat(2_000),
    });
  });

  it("refuses an append at the queue cap when the count is known", () => {
    expect(checkDreamNoteDraft("one more", 50)).toEqual({ ok: false, reason: "queue-full" });
    expect(checkDreamNoteDraft("one more", 49)).toEqual({ ok: true, text: "one more" });
  });

  it("sends the count it read and lets the engine decide when it read none", () => {
    const known = beginDreamAddNote(editDreamNoteText(loadedState(), "  a note  "));
    expect(known.effects).toEqual([{ kind: "add-note", text: "a note", queuedNotes: 1 }]);

    const unread = beginDreamAddNote(editDreamNoteText(initialDreamPageState(), "a note"));
    expect(unread.effects).toEqual([{ kind: "add-note", text: "a note", queuedNotes: null }]);
  });

  it("refuses an over-long note without sending and without shortening the draft", () => {
    const overLong = "x".repeat(2_001);
    const next = beginDreamAddNote(editDreamNoteText(loadedState(), overLong));

    expect(next.effects).toEqual([]);
    expect(next.state.noteNotice).toEqual({ kind: "refused", reason: "note-too-long" });
    expect(next.state.noteText).toBe(overLong);
    expect(next.state.noteText).toHaveLength(2_001);
  });

  it("refuses an append at the cap without sending", () => {
    let state = loadedState();
    state = settleNotesRead(state, {
      ok: true,
      value: Array.from({ length: 50 }, (_, index) => ({ ...NOTE, id: `note-${index}` })),
    }).state;
    const next = beginDreamAddNote(editDreamNoteText(state, "fifty-first"));

    expect(next.effects).toEqual([]);
    expect(next.state.noteNotice).toEqual({ kind: "refused", reason: "queue-full" });
  });
});

describe("note actions", () => {
  it("clears a queued draft and re-reads the list", () => {
    const started = beginDreamAddNote(editDreamNoteText(loadedState(), "a note"));
    const next = settleDreamAddNote(started.state, { ok: true, value: NOTE });

    expect(next.state.noteText).toBe("");
    expect(next.state.noteNotice).toEqual({ kind: "added" });
    expect(next.effects).toEqual([{ kind: "read-notes" }]);
  });

  it("keeps the reader's text when the append fails", () => {
    const started = beginDreamAddNote(editDreamNoteText(loadedState(), "a note"));
    const next = settleDreamAddNote(started.state, {
      ok: false,
      failure: failure("transport"),
    });

    expect(next.state.noteText).toBe("a note");
    expect(next.state.noteNotice).toEqual({
      kind: "failed",
      action: "add",
      failure: failure("transport"),
    });
  });

  it("treats deleted:false as the queue no longer holding the note, not an error", () => {
    const started = beginDreamRemoveNote(loadedState(), NOTE.id);
    const next = settleDreamRemoveNote(started.state, { ok: true, value: { deleted: false } });

    expect(next.state.noteNotice).toEqual({ kind: "already-gone" });
    expect(next.state.noteBusyId).toBeNull();
    expect(next.effects).toEqual([{ kind: "read-notes" }]);
  });

  it("says nothing extra when the removal landed", () => {
    const started = beginDreamRemoveNote(loadedState(), NOTE.id);
    const next = settleDreamRemoveNote(started.state, { ok: true, value: { deleted: true } });

    expect(next.state.noteNotice).toBeNull();
    expect(next.effects).toEqual([{ kind: "read-notes" }]);
  });

  it("reports a failed removal as a removal, not an append", () => {
    const started = beginDreamRemoveNote(loadedState(), NOTE.id);
    const next = settleDreamRemoveNote(started.state, {
      ok: false,
      failure: failure("permission"),
    });

    expect(next.state.noteNotice).toEqual({
      kind: "failed",
      action: "remove",
      failure: failure("permission"),
    });
  });
});

describe("manual run", () => {
  it("draws a started:false receipt as a refusal with the engine's reason", () => {
    const next = settleDreamRun(initialDreamPageState(), {
      ok: true,
      value: { started: false, reason: "Dream is disabled for this agent." },
    });

    expect(next.state.run).toEqual({
      kind: "refused",
      reason: "Dream is disabled for this agent.",
    });
    // Nothing started, so nothing changed: no read-back is implied.
    expect(next.effects).toEqual([]);
  });

  it("draws a refused failure as the same refusal", () => {
    const next = settleDreamRun(initialDreamPageState(), {
      ok: false,
      failure: failure("refused", "Another dream run holds the lock."),
    });

    expect(next.state.run).toEqual({
      kind: "refused",
      reason: "Another dream run holds the lock.",
    });
    expect(next.effects).toEqual([]);
  });

  it("draws a started run from its read-back, not from a guess", () => {
    const next = settleDreamRun(initialDreamPageState(), {
      ok: true,
      value: {
        started: true,
        runId: "run-7",
        status: STATUS,
        notes: [NOTE],
        readBackFailures: [],
      },
    });

    expect(next.state.run).toEqual({ kind: "started", runId: "run-7", readBackFailures: [] });
    expect(next.state.status).toEqual({ kind: "ready", value: STATUS });
    expect(next.state.notes).toEqual({ kind: "ready", value: [NOTE] });
    expect(next.effects).toEqual([]);
  });

  it("re-reads what the receipt could not deliver and keeps the receipt started", () => {
    const readBackFailures = [failure("transport"), failure("transport")];
    const next = settleDreamRun(initialDreamPageState(), {
      ok: true,
      value: {
        started: true,
        runId: null,
        status: null,
        notes: null,
        readBackFailures,
      },
    });

    expect(next.state.run).toEqual({
      kind: "started",
      runId: null,
      readBackFailures,
    });
    expect(next.effects).toEqual([{ kind: "read-status" }, { kind: "read-notes" }]);
  });

  it("re-reads the status after a delivery failure and does not call it a refusal", () => {
    const next = settleDreamRun(initialDreamPageState(), {
      ok: false,
      failure: failure("transport", "socket closed"),
    });

    expect(next.state.run).toEqual({
      kind: "failed",
      failure: failure("transport", "socket closed"),
    });
    expect(next.effects).toEqual([{ kind: "read-status" }]);
  });

  it("blocks a run while one is live, while one is in flight, or with no verb", () => {
    const running: DreamStatusView = {
      ...STATUS,
      running: {
        runId: "run-1",
        startedAt: 1,
        spentTokens: 10,
        budgetTokens: 100,
        tier: null,
      },
    };
    const live = settleStatusRead(initialDreamPageState(), { ok: true, value: running }).state;

    expect(dreamRunBlockedReason(live, true)).toBe("running");
    expect(beginDreamRun(live).effects).toEqual([]);

    expect(dreamRunBlockedReason(initialDreamPageState(), false)).toBe("unavailable");
    expect(beginDreamRun(initialDreamPageState()).effects).toEqual([
      { kind: "run-now", budgetTokens: null },
    ]);
    expect(beginDreamRun(initialDreamPageState()).state.run).toEqual({ kind: "pending" });

    const pending = beginDreamRun(loadedState()).state;
    expect(dreamRunBlockedReason(pending, true)).toBe("pending");
    expect(beginDreamRun(pending).effects).toEqual([]);
  });
});

describe("the manual run's budget", () => {
  it("treats a blank field as the engine's own budget", () => {
    expect(parseDreamRunBudgetDraft("")).toEqual({ ok: true, tokens: null });
    expect(parseDreamRunBudgetDraft("   ")).toEqual({ ok: true, tokens: null });

    const next = beginDreamRun(loadedState());

    expect(next.effects).toEqual([{ kind: "run-now", budgetTokens: null }]);
  });

  it("sends the typed budget as a one-run override", () => {
    const state = editDreamRunBudgetText(loadedState(), "40000");
    const next = beginDreamRun(state);

    expect(next.state.run).toEqual({ kind: "pending" });
    expect(next.effects).toEqual([{ kind: "run-now", budgetTokens: 40_000 }]);
  });

  it.each(["0", "-1", "1.5", "abc"])("refuses %j before sending anything", (text) => {
    const state = editDreamRunBudgetText(loadedState(), text);
    const next = beginDreamRun(state);

    expect(next.state.run).toEqual({ kind: "invalid", reason: "budget-not-positive" });
    expect(next.effects).toEqual([]);
  });

  it("refuses a budget above the ceiling instead of clamping it", () => {
    const state = editDreamRunBudgetText(loadedState(), "100001");
    const next = beginDreamRun(state);

    expect(next.state.run).toEqual({ kind: "invalid", reason: "budget-too-large" });
    // Nothing was sent, and the field still holds the number the reader typed.
    expect(next.effects).toEqual([]);
    expect(next.state.runBudgetText).toBe("100001");
  });

  it("keeps the reader's number when the local refusal is edited away", () => {
    const refused = beginDreamRun(editDreamRunBudgetText(loadedState(), "0")).state;
    const edited = editDreamRunBudgetText(refused, "100");

    expect(edited.run).toEqual({ kind: "idle" });
    expect(edited.runBudgetText).toBe("100");
  });
});

describe("clearing the whole queue", () => {
  it("is offered only for a measured, non-empty queue", () => {
    expect(dreamCanClearNotes(loadedState())).toBe(true);

    const empty = settleNotesRead(loadedState(), { ok: true, value: [] }).state;
    expect(dreamCanClearNotes(empty)).toBe(false);

    const unread = initialDreamPageState();
    expect(dreamCanClearNotes(unread)).toBe(false);
  });

  it("marks the clear in flight without emptying the drawn queue", () => {
    const next = beginDreamClearNotes(loadedState());

    expect(next.state.clearingNotes).toBe(true);
    expect(next.state.notes).toEqual({ kind: "ready", value: [NOTE] });
    expect(next.effects).toEqual([{ kind: "clear-notes" }]);

    // A second press while the first is out is not a second clear.
    expect(beginDreamClearNotes(next.state).effects).toEqual([]);
  });

  it("asks for the queue again after the clear and draws only what that read proves", () => {
    const cleared = settleDreamClearNotes(beginDreamClearNotes(loadedState()).state, {
      ok: true,
      value: { cleared: 1 },
    });

    expect(cleared.state.clearingNotes).toBe(false);
    expect(cleared.state.noteNotice).toEqual({ kind: "cleared", removed: 1 });
    expect(cleared.state.notes).toEqual({ kind: "ready", value: [NOTE] });
    expect(cleared.effects).toEqual([{ kind: "read-notes" }]);

    // Only the confirming read can paint the empty queue.
    const emptied = settleNotesRead(cleared.state, { ok: true, value: [] });
    expect(emptied.state.notes).toEqual({ kind: "ready", value: [] });
  });

  it("keeps the queue it has and re-reads it when the clear is refused", () => {
    const refused = settleDreamClearNotes(beginDreamClearNotes(loadedState()).state, {
      ok: false,
      failure: failure("refused", "the queue rewrite failed"),
    });

    expect(refused.state.clearingNotes).toBe(false);
    expect(refused.state.noteNotice).toEqual({
      kind: "failed",
      action: "clear",
      failure: failure("refused", "the queue rewrite failed"),
    });
    // The drawn queue is untouched until the engine's state is read again.
    expect(refused.state.notes).toEqual({ kind: "ready", value: [NOTE] });
    expect(refused.effects).toEqual([{ kind: "read-notes" }]);
  });
});
