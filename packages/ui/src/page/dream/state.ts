/**
 * The dream page's state, and the pure transitions that move it.
 *
 * ## Why the transitions are pure functions here rather than setters in JSX
 *
 * Four of this page's rules are easy to get subtly wrong and impossible to see in
 * a screenshot:
 *
 * 1. **A save is a receipt, not a value.** The settings write answers with a
 *    resolved snapshot, and drawing that snapshot would be indistinguishable from
 *    proof: a host that accepted the patch and then ignored it would still show
 *    the new numbers. The state machine therefore records "saved, a read is
 *    outstanding" and lets only a fresh read fill the draft and say "saved".
 * 2. **A declined run is not a started run.** The engine's success reply with
 *    `started: false` and a `reason` is turned into a refusal here, and so is the
 *    data surface's `refused` failure, so both spellings reach one state and the
 *    page can never paint a decline green.
 * 3. **A refused input never becomes a request.** An empty, over-long or
 *    queue-full note and a budget that is not a positive whole number are refused
 *    with a reason and no effect, instead of being clamped, truncated or sent to
 *    be refused later.
 * 4. **`deleted: false` is not an error.** The queue says it no longer held that
 *    note; the page says so, re-reads, and never shows a failure the reader would
 *    try to retry.
 *
 * Each rule is one function below, so a test can drive it without a DOM and the
 * component is left to do what it is good at: draw.
 *
 * ## Why effects are values
 *
 * A transition returns the next state *and* the requests it implies. The
 * component executes them; the state module never sends, never awaits and never
 * mints an id. That is what makes "invalid budget sends nothing" an assertion on
 * the returned effect list rather than a spy on a mock, and it keeps the ordering
 * rule -- a write's confirming read is requested by the transition that settles
 * the write, never by a timer -- visible in one place.
 *
 * ## Answers that arrive for a scope that was left
 *
 * Nothing in this module knows about scopes. The component owns the generation
 * that drops late answers; a pure transition is always applied to the state that
 * is current when its answer lands, which is the only way it can be.
 */

import {
  DREAM_NOTE_MAX_CHARS,
  DREAM_NOTE_QUEUE_LIMIT,
  DREAM_RUN_BUDGET_MAX_TOKENS,
  type DreamFailureView,
  type DreamNoteView,
  type DreamOutcome,
  type DreamReading,
  type DreamRunReceipt,
  type DreamSettingsPatch,
  type DreamSettingsView,
  type DreamStatusView,
} from "./contract.js";

/* ------------------------------------------------------------------------- */
/* Shape                                                                     */
/* ------------------------------------------------------------------------- */

/** The settings form's draft, as the reader is editing it. */
export interface DreamSettingsDraft {
  readonly enabled: boolean;
  /** The budget field as typed: validated and parsed only on save. */
  readonly budgetText: string;
  readonly tiers: Readonly<Record<string, boolean>>;
}

/** Why the page refused a draft before sending it. */
export type DreamDraftRefusal =
  "budget-not-positive" | "budget-too-large" | "note-empty" | "note-too-long" | "queue-full";

/** What the settings area has to say about the last save. */
export type DreamSettingsNotice =
  | { readonly kind: "saved" }
  | { readonly kind: "saved-unconfirmed"; readonly failure: DreamFailureView }
  | { readonly kind: "refused"; readonly reason: DreamDraftRefusal }
  | { readonly kind: "failed"; readonly failure: DreamFailureView };

/** What the notes area has to say about the last action. */
export type DreamNoteNotice =
  | { readonly kind: "added" }
  | { readonly kind: "already-gone" }
  | { readonly kind: "cleared"; readonly removed: number }
  | { readonly kind: "refused"; readonly reason: DreamDraftRefusal }
  | {
      readonly kind: "failed";
      /**
       * Which verb failed. The busy mark is cleared by the time this notice is
       * drawn, so the notice has to carry the answer itself; inferring it from
       * the queue state would report a failed removal as a failed append.
       */
      readonly action: "add" | "remove" | "clear";
      readonly failure: DreamFailureView;
    };

/** What the manual-run area has to say about the last press. */
export type DreamRunView =
  | { readonly kind: "idle" }
  | { readonly kind: "pending" }
  | {
      readonly kind: "started";
      readonly runId: string | null;
      readonly readBackFailures: readonly DreamFailureView[];
    }
  | { readonly kind: "refused"; readonly reason: string }
  | { readonly kind: "invalid"; readonly reason: DreamDraftRefusal }
  | { readonly kind: "failed"; readonly failure: DreamFailureView };

/** Everything the page draws. */
export interface DreamPageState {
  readonly status: DreamReading<DreamStatusView>;
  readonly settings: DreamReading<DreamSettingsView>;
  readonly notes: DreamReading<readonly DreamNoteView[]>;
  /** The editable settings values; `null` until a settings read lands. */
  readonly draft: DreamSettingsDraft | null;
  /** A settings write is in flight. */
  readonly savingSettings: boolean;
  /** A settings write succeeded and the confirming read is outstanding. */
  readonly settingsPendingRead: boolean;
  readonly settingsNotice: DreamSettingsNotice | null;
  /** The note composer's text, verbatim. */
  readonly noteText: string;
  /** A note append is in flight. */
  readonly addingNote: boolean;
  /** A whole-queue clear is in flight. */
  readonly clearingNotes: boolean;
  /** The id of the note being removed, when one is. */
  readonly noteBusyId: string | null;
  readonly noteNotice: DreamNoteNotice | null;
  /** The manual-run budget field as typed; blank asks for the engine's default. */
  readonly runBudgetText: string;
  readonly run: DreamRunView;
}

/** One request a transition asks the host to perform. */
export type DreamEffect =
  | { readonly kind: "read-status" }
  | { readonly kind: "read-settings" }
  | { readonly kind: "read-notes" }
  | { readonly kind: "write-settings"; readonly patch: DreamSettingsPatch }
  | {
      readonly kind: "add-note";
      readonly text: string;
      readonly queuedNotes: number | null;
    }
  | { readonly kind: "remove-note"; readonly noteId: string }
  | { readonly kind: "clear-notes" }
  | { readonly kind: "run-now"; readonly budgetTokens: number | null };

/** A transition's answer: the next state and the requests it implies. */
export interface DreamTransition {
  readonly state: DreamPageState;
  readonly effects: readonly DreamEffect[];
}

/** An empty effect list, shared so most transitions allocate nothing. */
const NO_EFFECTS: readonly DreamEffect[] = Object.freeze([]);

/**
 * Build a transition.
 *
 * @param state the next state
 * @param effects the requests it implies, if any
 * @returns the transition
 */
function transition(
  state: DreamPageState,
  effects: readonly DreamEffect[] = NO_EFFECTS,
): DreamTransition {
  return { state, effects };
}

/**
 * Build a ready reading.
 *
 * @param value the value that was read
 * @returns the ready arm
 */
function ready<T>(value: T): DreamReading<T> {
  return { kind: "ready", value };
}

/* ------------------------------------------------------------------------- */
/* Start and reads                                                           */
/* ------------------------------------------------------------------------- */

/**
 * The state before anything has been read.
 *
 * Every reading is `unknown` rather than an empty value: a page that opened with
 * `enabled: false` would claim a fact nobody observed, and the whole point of the
 * unknown arm is that the page never invents one.
 *
 * @returns the initial state
 */
export function initialDreamPageState(): DreamPageState {
  return {
    status: { kind: "unknown" },
    settings: { kind: "unknown" },
    notes: { kind: "unknown" },
    draft: null,
    savingSettings: false,
    settingsPendingRead: false,
    settingsNotice: null,
    noteText: "",
    addingNote: false,
    clearingNotes: false,
    noteBusyId: null,
    noteNotice: null,
    runBudgetText: "",
    run: { kind: "idle" },
  };
}

/**
 * Ask for everything the page draws.
 *
 * One call rather than three from the component keeps the marks consistent: every
 * reading that is not already loading moves to loading, and one transition carries
 * the three requests. A retry asks for all three again; a single section's retry
 * uses the section-specific function below.
 *
 * @param state the current state
 * @returns the loading state and the three reads
 */
export function dreamBeginLoad(state: DreamPageState): DreamTransition {
  return transition(
    {
      ...state,
      status: { kind: "loading" },
      settings: { kind: "loading" },
      notes: { kind: "loading" },
    },
    [{ kind: "read-status" }, { kind: "read-settings" }, { kind: "read-notes" }],
  );
}

/** Re-read the status, showing that it is being re-read. */
export function dreamRefreshStatus(state: DreamPageState): DreamTransition {
  return transition({ ...state, status: { kind: "loading" } }, [{ kind: "read-status" }]);
}

/** Re-read the settings, showing that they are being re-read. */
export function dreamRefreshSettings(state: DreamPageState): DreamTransition {
  return transition({ ...state, settings: { kind: "loading" } }, [{ kind: "read-settings" }]);
}

/** Re-read the queue, showing that it is being re-read. */
export function dreamRefreshNotes(state: DreamPageState): DreamTransition {
  return transition({ ...state, notes: { kind: "loading" } }, [{ kind: "read-notes" }]);
}

/**
 * Settle one status read.
 *
 * @param state the current state
 * @param outcome what the host's read verb answered
 * @returns the settled state
 */
export function settleStatusRead(
  state: DreamPageState,
  outcome: DreamOutcome<DreamStatusView>,
): DreamTransition {
  if (!outcome.ok) {
    return transition({ ...state, status: { kind: "error", failure: outcome.failure } });
  }
  return transition({ ...state, status: ready(outcome.value) });
}

/**
 * Build the editable draft from a resolved settings reading.
 *
 * The tier keys are sorted so the switches have one order whatever order the
 * engine reported; a record with insertion order would make the form's layout
 * depend on a JSON key order nobody promised.
 *
 * @param settings the resolved settings
 * @returns the draft the form edits
 */
export function dreamDraftFromSettings(settings: DreamSettingsView): DreamSettingsDraft {
  const tiers: Record<string, boolean> = {};

  for (const tier of Object.keys(settings.tiers).sort()) {
    tiers[tier] = settings.tiers[tier] === true;
  }

  return {
    enabled: settings.enabled,
    budgetText: String(settings.maxPerRun),
    tiers,
  };
}

/**
 * Settle one settings read.
 *
 * A read that answers while a save is waiting for confirmation is the proof the
 * save was waiting for: it replaces the draft, clears the pending mark and says
 * "saved". A read that fails then is reported as "saved, but not confirmed"
 * rather than as a failed save, because the write itself succeeded and a reader
 * who saw a failure would press save again for no reason. A plain read (the
 * initial load, a retry, a manual refresh) simply replaces the reading and the
 * draft.
 *
 * @param state the current state
 * @param outcome what the host's read verb answered
 * @returns the settled state
 */
export function settleSettingsRead(
  state: DreamPageState,
  outcome: DreamOutcome<DreamSettingsView>,
): DreamTransition {
  if (!outcome.ok) {
    if (state.settingsPendingRead) {
      return transition({
        ...state,
        settingsPendingRead: false,
        settingsNotice: { kind: "saved-unconfirmed", failure: outcome.failure },
      });
    }
    return transition({ ...state, settings: { kind: "error", failure: outcome.failure } });
  }

  const settled: DreamPageState = {
    ...state,
    settings: ready(outcome.value),
    draft: dreamDraftFromSettings(outcome.value),
    settingsPendingRead: false,
    settingsNotice: state.settingsPendingRead ? { kind: "saved" } : null,
  };

  return transition(settled);
}

/**
 * Settle one queue read.
 *
 * @param state the current state
 * @param outcome what the host's read verb answered
 * @returns the settled state
 */
export function settleNotesRead(
  state: DreamPageState,
  outcome: DreamOutcome<readonly DreamNoteView[]>,
): DreamTransition {
  if (!outcome.ok) {
    return transition({ ...state, notes: { kind: "error", failure: outcome.failure } });
  }
  return transition({ ...state, notes: ready(outcome.value) });
}

/* ------------------------------------------------------------------------- */
/* Settings draft and save                                                   */
/* ------------------------------------------------------------------------- */

/**
 * Parse the budget field.
 *
 * The engine's launcher takes a positive whole number of tokens. A fractional,
 * zero, negative or non-numeric value is refused rather than rounded or clamped:
 * the reader asked for a number, and one they did not type is the kind of silent
 * substitution a settings page must not make. The ceiling above this one belongs
 * to the data surface, which knows the engine's own cap; the page repeats only
 * the rule it can state without that knowledge.
 *
 * @param text the field as typed
 * @returns the token count, or `null` when the text is not a positive whole number
 */
export function parseDreamBudgetDraft(text: string): number | null {
  const trimmed = text.trim();

  if (!/^\d+$/.test(trimmed)) return null;

  const value = Number(trimmed);

  if (!Number.isSafeInteger(value) || value <= 0) return null;

  return value;
}

/**
 * Parse the manual-run budget field.
 *
 * The field is a one-run override, so a blank field is not a refusal: it means
 * "let the engine use the agent's per-run budget" and travels as `null`. Anything
 * typed must be a positive whole number within the ceiling the data surface also
 * enforces; a larger number is refused here rather than clamped or sent to be
 * refused by the engine, because a reader who typed 250,000 tokens must not be
 * shown a run that used 100,000.
 *
 * @param text the field as typed
 * @returns the override (or `null` for the engine default), or why it cannot travel
 */
export function parseDreamRunBudgetDraft(
  text: string,
):
  | { readonly ok: true; readonly tokens: number | null }
  | { readonly ok: false; readonly reason: "budget-not-positive" | "budget-too-large" } {
  const trimmed = text.trim();

  if (trimmed === "") return { ok: true, tokens: null };

  const value = parseDreamBudgetDraft(trimmed);

  if (value === null) return { ok: false, reason: "budget-not-positive" };
  if (value > DREAM_RUN_BUDGET_MAX_TOKENS) return { ok: false, reason: "budget-too-large" };

  return { ok: true, tokens: value };
}

/**
 * Check one note draft against the queue's own rules.
 *
 * The text is trimmed before measuring because the queue trims before storing; a
 * draft of whitespace is empty, and one of 2001 visible characters is over the
 * limit. An over-long note is refused with a reason and the draft is left
 * untouched: shortening it would save a reminder the reader did not write.
 *
 * @param text the composer's text
 * @param queuedNotes how many notes the last read saw, or `null` when unread
 * @returns the text to send, or the reason it cannot be sent
 */
export function checkDreamNoteDraft(
  text: string,
  queuedNotes: number | null,
):
  | { readonly ok: true; readonly text: string }
  | {
      readonly ok: false;
      readonly reason: "note-empty" | "note-too-long" | "queue-full";
    } {
  const trimmed = text.trim();

  if (trimmed.length === 0) return { ok: false, reason: "note-empty" };
  if (trimmed.length > DREAM_NOTE_MAX_CHARS) return { ok: false, reason: "note-too-long" };
  if (queuedNotes !== null && queuedNotes >= DREAM_NOTE_QUEUE_LIMIT) {
    return { ok: false, reason: "queue-full" };
  }

  return { ok: true, text: trimmed };
}

/** Edit the budget field. A no-op until a settings read has produced a draft. */
export function editDreamBudgetText(state: DreamPageState, text: string): DreamPageState {
  if (state.draft === null) return state;

  return {
    ...state,
    draft: { ...state.draft, budgetText: text },
    settingsNotice: null,
  };
}

/** Flip the master switch in the draft. */
export function toggleDreamEnabled(state: DreamPageState, enabled: boolean): DreamPageState {
  if (state.draft === null) return state;

  return {
    ...state,
    draft: { ...state.draft, enabled },
    settingsNotice: null,
  };
}

/** Flip one tier switch in the draft. */
export function toggleDreamTier(state: DreamPageState, tier: string, on: boolean): DreamPageState {
  if (state.draft === null) return state;

  return {
    ...state,
    draft: { ...state.draft, tiers: { ...state.draft.tiers, [tier]: on } },
    settingsNotice: null,
  };
}

/**
 * Start one settings save.
 *
 * An invalid budget is refused here, before a request exists. A valid one sends
 * the whole drawn trio, because a partial patch would let a host apply half of
 * what the form shows.
 *
 * @param state the current state
 * @returns the saving state and the one write, or a refusal
 */
export function beginDreamSettingsSave(state: DreamPageState): DreamTransition {
  if (state.draft === null || state.savingSettings) return transition(state);

  const maxPerRun = parseDreamBudgetDraft(state.draft.budgetText);

  if (maxPerRun === null) {
    return transition({
      ...state,
      settingsNotice: { kind: "refused", reason: "budget-not-positive" },
    });
  }

  const patch: DreamSettingsPatch = {
    enabled: state.draft.enabled,
    maxPerRun,
    tiers: state.draft.tiers,
  };

  return transition(
    { ...state, savingSettings: true, settingsNotice: null, settingsPendingRead: false },
    [{ kind: "write-settings", patch }],
  );
}

/**
 * Settle one settings write.
 *
 * The write's answer is discarded on purpose. It is a receipt, and the resolved
 * snapshot it may carry is not proof that the resolved value took effect for the
 * next read; drawing it would let a host that dropped the patch still show the
 * new numbers. Success therefore asks for a read, and only that read speaks.
 *
 * @param state the current state
 * @param outcome what the host's write verb answered
 * @returns the settled state and, on success, the confirming read
 */
export function settleDreamSettingsWrite(
  state: DreamPageState,
  outcome: DreamOutcome<DreamSettingsView>,
): DreamTransition {
  if (!outcome.ok) {
    return transition({
      ...state,
      savingSettings: false,
      settingsPendingRead: false,
      settingsNotice: { kind: "failed", failure: outcome.failure },
    });
  }

  return transition({ ...state, savingSettings: false, settingsPendingRead: true }, [
    { kind: "read-settings" },
  ]);
}

/* ------------------------------------------------------------------------- */
/* Notes                                                                     */
/* ------------------------------------------------------------------------- */

/** How many notes the last read saw, or `null` when the queue is unread. */
export function dreamQueueCount(state: DreamPageState): number | null {
  return state.notes.kind === "ready" ? state.notes.value.length : null;
}

/** Whether the queue the page last read is at the cap. */
export function dreamQueueFull(state: DreamPageState): boolean {
  const count = dreamQueueCount(state);

  return count !== null && count >= DREAM_NOTE_QUEUE_LIMIT;
}

/** Edit the note composer. */
export function editDreamNoteText(state: DreamPageState, text: string): DreamPageState {
  return { ...state, noteText: text, noteNotice: null };
}

/**
 * Start one note append.
 *
 * The queue count this page last read travels with the request so the data
 * surface can refuse a doomed append without a round trip; `null` means "nobody
 * read the queue", and the engine then decides.
 *
 * @param state the current state
 * @returns the adding state and the one append, or a refusal
 */
export function beginDreamAddNote(state: DreamPageState): DreamTransition {
  if (state.addingNote) return transition(state);

  const queuedNotes = dreamQueueCount(state);
  const checked = checkDreamNoteDraft(state.noteText, queuedNotes);

  if (!checked.ok) {
    return transition({ ...state, noteNotice: { kind: "refused", reason: checked.reason } });
  }

  return transition({ ...state, addingNote: true, noteNotice: null }, [
    { kind: "add-note", text: checked.text, queuedNotes },
  ]);
}

/**
 * Settle one note append.
 *
 * A queued note is followed by a fresh read: the note the reply describes is not
 * the list the queue now holds, and the list is what the page draws. A failed
 * append keeps the draft, because the reader's text is the one thing a failure
 * must not lose.
 *
 * @param state the current state
 * @param outcome what the host's append verb answered
 * @returns the settled state and, on success, the queue re-read
 */
export function settleDreamAddNote(
  state: DreamPageState,
  outcome: DreamOutcome<DreamNoteView>,
): DreamTransition {
  if (!outcome.ok) {
    return transition({
      ...state,
      addingNote: false,
      noteNotice: { kind: "failed", action: "add", failure: outcome.failure },
    });
  }

  return transition({ ...state, addingNote: false, noteText: "", noteNotice: { kind: "added" } }, [
    { kind: "read-notes" },
  ]);
}

/**
 * Start removing one note.
 *
 * @param state the current state
 * @param noteId the note's id
 * @returns the removing state and the one request
 */
export function beginDreamRemoveNote(state: DreamPageState, noteId: string): DreamTransition {
  if (state.noteBusyId !== null) return transition(state);

  return transition({ ...state, noteBusyId: noteId, noteNotice: null }, [
    { kind: "remove-note", noteId },
  ]);
}

/**
 * Settle one note removal.
 *
 * `deleted: false` is a successful answer and is drawn as what it says -- the
 * queue no longer held that note -- not as an error, because a reader who sees a
 * failure would retry a removal that has nothing left to remove. The list is
 * re-read in both cases; only the read can say what the queue holds now.
 *
 * @param state the current state
 * @param outcome what the host's remove verb answered
 * @returns the settled state and the queue re-read
 */
export function settleDreamRemoveNote(
  state: DreamPageState,
  outcome: DreamOutcome<{ readonly deleted: boolean }>,
): DreamTransition {
  if (!outcome.ok) {
    return transition({
      ...state,
      noteBusyId: null,
      noteNotice: { kind: "failed", action: "remove", failure: outcome.failure },
    });
  }

  return transition(
    {
      ...state,
      noteBusyId: null,
      noteNotice: outcome.value.deleted ? null : { kind: "already-gone" },
    },
    [{ kind: "read-notes" }],
  );
}

/* ------------------------------------------------------------------------- */
/* The whole queue                                                            */
/* ------------------------------------------------------------------------- */

/**
 * Whether the queue offers anything for a whole-queue clear to remove.
 *
 * A clear control over an empty queue would be a press that changes nothing, and
 * one over an unread queue would be a press whose target nobody knows. Both are
 * hidden; a host that supplies no clear verb is hidden by the component itself.
 *
 * @param state the current state
 * @returns whether the control has a measured, non-empty queue to act on
 */
export function dreamCanClearNotes(state: DreamPageState): boolean {
  if (state.notes.kind !== "ready" || state.clearingNotes) return false;

  return state.notes.value.length > 0;
}

/**
 * Start one atomic clear of the whole queue.
 *
 * Clearing is one operation, not a loop of removals: the engine rewrites the
 * queue once, so a reader never sees a half-empty list and two writers cannot
 * interleave. The transition only marks the request; it never empties the drawn
 * queue itself, because a local empty list before the engine answered would be a
 * claim the page cannot prove.
 *
 * @param state the current state
 * @returns the clearing state and the one request, or the unchanged state
 */
export function beginDreamClearNotes(state: DreamPageState): DreamTransition {
  if (!dreamCanClearNotes(state)) return transition(state);

  return transition({ ...state, clearingNotes: true, noteNotice: null }, [{ kind: "clear-notes" }]);
}

/**
 * Settle one whole-queue clear.
 *
 * The receipt's count says what the atomic operation removed; it is not the list
 * the page draws. A successful clear asks for a fresh queue read, and only a read
 * that answers an empty queue paints an empty queue. A refused or failed clear is
 * reported as what the engine said and asks for the same read, so the queue on
 * screen stays the queue the engine reports rather than the one the page hoped
 * for.
 *
 * @param state the current state
 * @param outcome what the host's clear verb answered
 * @returns the settled state and the queue re-read
 */
export function settleDreamClearNotes(
  state: DreamPageState,
  outcome: DreamOutcome<{ readonly cleared: number }>,
): DreamTransition {
  if (!outcome.ok) {
    return transition(
      {
        ...state,
        clearingNotes: false,
        noteNotice: { kind: "failed", action: "clear", failure: outcome.failure },
      },
      [{ kind: "read-notes" }],
    );
  }

  return transition(
    {
      ...state,
      clearingNotes: false,
      noteNotice: { kind: "cleared", removed: outcome.value.cleared },
    },
    [{ kind: "read-notes" }],
  );
}

/* ------------------------------------------------------------------------- */
/* Run                                                                       */
/* ------------------------------------------------------------------------- */

/** Why the manual-run control is not usable right now. */
export type DreamRunBlockedReason = "pending" | "running" | "unavailable";

/**
 * Why the run button cannot be pressed, or `null` when it can.
 *
 * A live run is the one state the calendar forbids: a second request would be
 * refused by the engine's lock, and offering the control would be an invitation
 * to test that refusal. A request already in flight is blocked for the same
 * reason from the reader's side. A host with no run verb gets `unavailable`
 * rather than a button that fails on press.
 *
 * @param state the current state
 * @param runAvailable whether the host supplied a run verb
 * @returns the reason, or `null`
 */
export function dreamRunBlockedReason(
  state: DreamPageState,
  runAvailable: boolean,
): DreamRunBlockedReason | null {
  if (!runAvailable) return "unavailable";
  if (state.run.kind === "pending") return "pending";
  if (state.status.kind === "ready" && state.status.value.running !== null) return "running";

  return null;
}

/**
 * Edit the manual-run budget field.
 *
 * A local refusal is cleared as soon as the reader edits the value it refused,
 * so an old "nothing was sent" sentence is not drawn beside a number it was not
 * about. A started, refused or failed answer stays: it is news about a request
 * that really left, and typing in another field does not undo it.
 */
export function editDreamRunBudgetText(state: DreamPageState, text: string): DreamPageState {
  return {
    ...state,
    runBudgetText: text,
    run: state.run.kind === "invalid" ? { kind: "idle" } : state.run,
  };
}

/**
 * Start one manual run.
 *
 * A blank budget asks the engine for the agent's per-run budget; a typed one is
 * parsed and checked here, and an invalid or over-ceiling value is refused with
 * a reason and no request. The engine re-validates either way, but a page that
 * sent a number it had already rejected would be lying about what the reader
 * asked for.
 *
 * @param state the current state
 * @returns the pending state and the one request, or a refusal
 */
export function beginDreamRun(state: DreamPageState): DreamTransition {
  if (dreamRunBlockedReason(state, true) !== null) return transition(state);

  const budget = parseDreamRunBudgetDraft(state.runBudgetText);

  if (!budget.ok) {
    return transition({ ...state, run: { kind: "invalid", reason: budget.reason } });
  }

  return transition({ ...state, run: { kind: "pending" } }, [
    { kind: "run-now", budgetTokens: budget.tokens },
  ]);
}

/** The sentence a refused failure carries, preferring the engine's own words. */
function refusalReason(failure: DreamFailureView): string {
  return failure.engineText ?? failure.message;
}

/**
 * Settle one manual run.
 *
 * The declined cases are read first and never fall through: a `started: false`
 * receipt and a `refused` failure both become {@link DreamRunView} `refused`,
 * which the component draws with its own "no run started" sentence. Everything a
 * refused run did not change is left alone -- no read is implied, because the
 * engine said nothing started.
 *
 * A started run is the opposite: its status and queue readings are what the page
 * draws, and a reading the receipt could not obtain is asked for again rather than
 * invented. A delivery failure is not a refusal -- nobody knows whether a run went
 * live -- so the status is re-read and the failure is reported beside a run that is
 * not claimed to have started.
 *
 * @param state the current state
 * @param outcome what the host's run verb answered
 * @returns the settled state and any re-reads the answer implies
 */
export function settleDreamRun(
  state: DreamPageState,
  outcome: DreamOutcome<DreamRunReceipt>,
): DreamTransition {
  if (!outcome.ok) {
    if (outcome.failure.kind === "refused") {
      return transition({
        ...state,
        run: { kind: "refused", reason: refusalReason(outcome.failure) },
      });
    }

    return transition({ ...state, run: { kind: "failed", failure: outcome.failure } }, [
      { kind: "read-status" },
    ]);
  }

  const receipt = outcome.value;

  if (!receipt.started) {
    return transition({ ...state, run: { kind: "refused", reason: receipt.reason } });
  }

  const effects: DreamEffect[] = [];
  let status = state.status;
  let notes = state.notes;

  if (receipt.status === null) {
    effects.push({ kind: "read-status" });
  } else {
    status = ready(receipt.status);
  }

  if (receipt.notes === null) {
    effects.push({ kind: "read-notes" });
  } else {
    notes = ready(receipt.notes);
  }

  return transition(
    {
      ...state,
      status,
      notes,
      run: {
        kind: "started",
        runId: receipt.runId,
        readBackFailures: receipt.readBackFailures,
      },
    },
    effects,
  );
}
