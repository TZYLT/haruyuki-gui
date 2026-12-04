/**
 * One agent's compaction settings as a value machine: what is being read, what
 * is being saved, and what the save's own re-read proved.
 *
 * ## Why the surface never paints a value it asked for
 *
 * Typing a percentage or picking the mode is not a change. The machine records
 * the change, the host sends the patch and reads the agent back, and only an
 * answer that states the requested fields moves {@link CompactionSettingsState.value}.
 * Everything else rolls the drawn value back to the last confirmed reading and
 * says so: an accepted-but-unconfirmed save, a save that failed, and a
 * save whose re-read never arrived are three different sentences, because a
 * reader who is told "done" over an unobserved change has been told the
 * opposite of what this surface knows.
 *
 * ## Why the target is a value, not a prop read at draw time
 *
 * The settings belong to one agent under one engine connection: the same id
 * names another record in another home, and a generation moves when the engine
 * child restarts. Every request carries the pair the surface captured, and
 * every answer is stamped with the epoch it was issued in. A read or write that
 * comes back after the reader moved to another agent or home is discarded
 * instead of painted, because a late answer is a fact about the target that is
 * no longer on screen.
 *
 * ## Why validation is a pure function here
 *
 * The engine stores what it is given, so an out-of-range percent or a mode the
 * local backend cannot run would be written and then shown unchanged. The only
 * place that can refuse it is the side with a reader looking at the field, so
 * {@link parseCompactionDraft} refuses locally, before the host is called, and
 * the panel disables its save button on the same verdict.
 *
 * ## What this module is not
 *
 * It never sends, never reads a clock and never keeps a failure sentence the
 * host did not hand it. Every transition is a pure function of the state it
 * receives, so the read-write-re-read protocol is testable without React.
 */

/** Identifies this module in diagnostics. */
export const COMPACTION_SETTINGS_STATE_LAYER = "page/settings/compaction-settings-state" as const;

/** The one compaction mode the local backend runs, as the page offers it. */
export const LOCAL_COMPACTION_MODE = "sliding_window" as const;

/** The smallest and largest compression rate this surface accepts. */
export const MIN_COMPACTION_PERCENT = 1;
export const MAX_COMPACTION_PERCENT = 100;

/** The engine home and connection generation a target was captured under. */
export interface CompactionScope {
  /** The engine home token the shell was serving. */
  readonly home: string;
  /** The connection generation, which moves when the engine child restarts. */
  readonly generation: number;
}

/** One agent, plus the connection the surface captured it under. */
export interface CompactionTarget {
  /** The engine's agent id. */
  readonly agentId: string;
  /** The home and generation the id was captured from. */
  readonly scope: CompactionScope;
}

/**
 * The stored compaction settings, projected for drawing.
 *
 * `mode` is the stored word verbatim, so the surface can say that the stored
 * mode is not one this backend runs; it is never rewritten into the supported
 * word by the host. `prompt` and `clipChars` are read-only here: the write verb
 * carries them over and this surface offers no editor for either.
 */
export interface CompactionSettingsValue {
  /** The stored mode word, or `null` when the record states none. */
  readonly mode: string | null;
  /** Whether {@link LOCAL_COMPACTION_MODE} is what is stored. */
  readonly modeSupported: boolean;
  /** The stored rate as a whole percent in 1..100, or `null`. */
  readonly percent: number | null;
  /** The stored summarization prompt, read-only. */
  readonly prompt: string | null;
  /** The stored summary clip length in characters, read-only. */
  readonly clipChars: number | null;
}

/** The fields one save may change; an absent field means "leave it". */
export interface CompactionSettingsChange {
  /** The mode to store, or absent to keep the stored mode. */
  readonly mode?: string;
  /** The whole percent to store, or absent to keep the stored rate. */
  readonly percent?: number;
}

/** A field the read-back disagreed about. */
export type CompactionMismatchedField = "mode" | "percent";

/** The fields a save asked to change, as they were accepted locally. */
export interface CompactionChange {
  /** The mode the save asked to store, or `null`. */
  readonly mode: string | null;
  /** The whole percent the save asked to store, or `null`. */
  readonly percent: number | null;
}

/** What the host reports for one save. */
export type CompactionWriteOutcome =
  | {
      /** The same agent read back stating what the save asked for. */
      readonly kind: "confirmed";
      /** The authoritative reading the confirmation rests on. */
      readonly value: CompactionSettingsValue;
      /** The fields the save asked to change. */
      readonly changed: CompactionChange;
    }
  | {
      /** A patch travelled and no agreeing read proves it. */
      readonly kind: "unconfirmed";
      /** The last reading, when one arrived; `null` when the re-read failed. */
      readonly value: CompactionSettingsValue | null;
      /** The fields the save asked to change. */
      readonly changed: CompactionChange;
      /** The fields the reading disagreed about; empty when it never arrived. */
      readonly mismatched: readonly CompactionMismatchedField[];
    };

/** Where a failure happened. */
export type CompactionFailurePhase =
  /** The authoritative record could not be read. */
  | "read"
  /** The patch was refused, or could not be sent. */
  | "save"
  /** The patch may have landed and no agreeing read proves it. */
  | "effect";

/**
 * The failure kinds a surface branches on.
 *
 * `NOT_CONNECTED` is the one a reader can act on: it means the command path had
 * no live channel, not that the engine refused the value. `STALE` means the
 * target moved under the page. The rest are folded into one "could not be read /
 * saved" sentence with the host's own detail.
 */
export type CompactionFailureCode =
  "NOT_CONNECTED" | "STALE" | "INVALID" | "REFUSED" | "UNREADABLE" | "UNKNOWN";

/** One failed operation, as the host attributes it. */
export interface CompactionSettingsFailure {
  /** Which step failed. */
  readonly phase: CompactionFailurePhase;
  /** Which kind of failure, so the panel picks its own sentence. */
  readonly code: CompactionFailureCode;
  /** An English sentence written by the host; never the engine's raw body. */
  readonly detail: string | null;
}

/** One injected verb's answer. */
export type CompactionSettled<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly failure: CompactionSettingsFailure };

/** One read request. */
export interface CompactionReadRequest {
  /** The agent whose settings are read. */
  readonly agentId: string;
  /** The connection the agent was captured under. */
  readonly scope: CompactionScope;
}

/** One write request: the target plus the fields to change. */
export type CompactionWriteRequest = CompactionReadRequest & CompactionSettingsChange;

/**
 * The two verbs a host injects.
 *
 * The write verb is transactional on the host side: it patches the record, reads
 * the same agent back and answers with the confirmation. The panel never sends a
 * second request to "check", because a caller that could choose when to verify
 * would eventually choose not to.
 */
export interface CompactionSettingsActions {
  /** Read one agent's settings under the connection it was captured with. */
  readonly readCompactionSettings: (
    request: CompactionReadRequest,
  ) => Promise<CompactionSettled<CompactionSettingsValue>>;
  /** Patch the requested fields and answer with the proven outcome. */
  readonly writeCompactionSettings: (
    request: CompactionWriteRequest,
  ) => Promise<CompactionSettled<CompactionWriteOutcome>>;
}

/** What the read is doing. */
export type CompactionReadPhase = "idle" | "loading" | "ready" | "failed";

/** The read's phase and, when it failed, why. */
export interface CompactionReadState {
  /** The phase the surface draws. `value` survives a re-read. */
  readonly phase: CompactionReadPhase;
  /** The read failure when `phase` is `failed`; `null` otherwise. */
  readonly failure: CompactionSettingsFailure | null;
}

/** The write's state, in the order one save moves through it. */
export type CompactionWriteState =
  | { readonly kind: "idle" }
  | {
      readonly kind: "saving";
      readonly ticket: CompactionWriteTicket;
      readonly change: CompactionChange;
    }
  | { readonly kind: "confirmed"; readonly change: CompactionChange }
  | {
      readonly kind: "unconfirmed";
      readonly change: CompactionChange;
      readonly mismatched: readonly CompactionMismatchedField[];
      readonly couldNotReRead: boolean;
    }
  | {
      readonly kind: "failed";
      readonly change: CompactionChange;
      readonly failure: CompactionSettingsFailure;
    };

/** The whole surface state. */
export interface CompactionSettingsState {
  /** The agent and connection this state belongs to; `null` before a binding. */
  readonly target: CompactionTarget | null;
  /** Advanced on every target change; a ticket from another epoch is stale. */
  readonly epoch: number;
  /** The last confirmed reading, or `null` before the first one. */
  readonly value: CompactionSettingsValue | null;
  /** What the read is doing. */
  readonly read: CompactionReadState;
  /** What the save is doing. */
  readonly write: CompactionWriteState;
}

/** One read this surface is waiting for. */
export interface CompactionReadTicket {
  /** The target the read was issued for. */
  readonly target: CompactionTarget;
  /** The epoch the read was issued in. */
  readonly epoch: number;
}

/** One save this surface is waiting for. */
export interface CompactionWriteTicket extends CompactionReadTicket {
  /** The fields the save asked to change. */
  readonly change: CompactionChange;
}

/** The draft a reader edits before saving. */
export interface CompactionDraft {
  /** The mode the reader selected, or `null` when nothing is selected. */
  readonly mode: string | null;
  /** The rate as typed, verbatim. */
  readonly percent: string;
}

/** Why a draft cannot be saved. */
export type CompactionDraftProblem =
  /** The page has no agent or connection to write to. */
  | "no-target"
  /** The confirmed reading has not arrived yet. */
  | "not-ready"
  /** The selected mode is not one this backend runs. */
  | "mode-unavailable"
  /** The rate is not a whole number. */
  | "percent-not-integer"
  /** The rate is outside 1..100. */
  | "percent-out-of-range"
  /** The draft does not differ from the confirmed reading. */
  | "unchanged";

/** The verdict on one draft. */
export type CompactionDraftCheck =
  | { readonly ok: true; readonly change: CompactionChange }
  | { readonly ok: false; readonly problem: CompactionDraftProblem };

/**
 * The state before any read.
 *
 * @param target the agent and connection the surface is mounted for
 * @returns a fresh state in the `idle` read phase
 */
export function initialCompactionSettingsState(
  target: CompactionTarget | null,
): CompactionSettingsState {
  return {
    target,
    epoch: 0,
    value: null,
    read: { phase: "idle", failure: null },
    write: { kind: "idle" },
  };
}

/**
 * Build the target a panel's two props describe.
 *
 * @param agentId the selected agent, or `""` when none is selected
 * @param scope the captured connection, or `null` when the host has none
 * @returns the target, or `null` when neither is bound
 */
export function compactionTargetOf(
  agentId: string,
  scope: CompactionScope | null,
): CompactionTarget | null {
  if (agentId === "" || scope === null) return null;

  return { agentId, scope };
}

/**
 * Point the state at one target.
 *
 * A change of agent or connection throws away the previous target's reading and
 * any save in flight: neither is a fact about the new target, and the epoch
 * advance is what makes an answer still travelling for the old one land stale.
 *
 * @param state the current state
 * @param target the target the surface now shows
 * @returns the same state for the same target, otherwise a fresh one
 */
export function selectCompactionTarget(
  state: CompactionSettingsState,
  target: CompactionTarget | null,
): CompactionSettingsState {
  if (sameCompactionTarget(state.target, target)) return state;

  return { ...initialCompactionSettingsState(target), epoch: state.epoch + 1 };
}

/**
 * The read this surface owes the host, if any.
 *
 * @param state the current state
 * @returns the ticket to run, or `null` when nothing is owed
 */
export function compactionPendingRead(state: CompactionSettingsState): CompactionReadTicket | null {
  if (state.target === null) return null;
  if (state.read.phase !== "idle") return null;

  return { target: state.target, epoch: state.epoch };
}

/**
 * Record that a read is in flight.
 *
 * @param state the current state
 * @param ticket the ticket the caller is about to run
 * @returns the state in its loading phase, or the same state for a stale ticket
 */
export function beginCompactionRead(
  state: CompactionSettingsState,
  ticket: CompactionReadTicket,
): CompactionSettingsState {
  if (!ticketMatches(state, ticket)) return state;

  return { ...state, read: { phase: "loading", failure: null } };
}

/**
 * Settle a read with what the host answered.
 *
 * A failed re-read keeps the last confirmed reading on screen: a failure to
 * refresh is not evidence that the stored value changed.
 *
 * @param state the current state
 * @param ticket the ticket the answer belongs to
 * @param result the host's settled answer
 * @returns the next state; a stale ticket leaves the state untouched
 */
export function settleCompactionRead(
  state: CompactionSettingsState,
  ticket: CompactionReadTicket,
  result: CompactionSettled<CompactionSettingsValue>,
): CompactionSettingsState {
  if (!ticketMatches(state, ticket)) return state;

  if (!result.ok) {
    return { ...state, read: { phase: "failed", failure: result.failure } };
  }

  return {
    ...state,
    value: result.value,
    read: { phase: "ready", failure: null },
  };
}

/**
 * Ask for the settings again after a failed read.
 *
 * @param state the current state
 * @returns the state in its `idle` read phase, or the same state when a request
 *   is already in flight
 */
export function retryCompactionRead(state: CompactionSettingsState): CompactionSettingsState {
  if (state.read.phase !== "failed") return state;

  return { ...state, read: { phase: "idle", failure: null } };
}

/**
 * Record the change a save is about to send.
 *
 * The save may only start from a confirmed reading: a patch built against a
 * value nobody proved would be a guess about the fields it leaves alone.
 *
 * @param state the current state
 * @param change the accepted change
 * @returns the state in its saving phase, or the same state when it cannot start
 */
export function beginCompactionWrite(
  state: CompactionSettingsState,
  change: CompactionChange,
): CompactionSettingsState {
  if (state.read.phase !== "ready") return state;
  if (state.target === null) return state;
  if (state.write.kind === "saving") return state;
  if (change.mode === null && change.percent === null) return state;

  return {
    ...state,
    write: {
      kind: "saving",
      ticket: { target: state.target, epoch: state.epoch, change },
      change,
    },
  };
}

/**
 * Settle a save with what the host proved.
 *
 * Only `confirmed` adopts a new reading. An unconfirmed save keeps the previous
 * confirmed reading and records what disagreed, which is the draw-time rollback:
 * the surface never showed the requested value, and it keeps not showing it.
 *
 * @param state the current state
 * @param result the host's settled answer
 * @returns the next state; a state not in its saving phase is unchanged
 */
export function settleCompactionWrite(
  state: CompactionSettingsState,
  result: CompactionSettled<CompactionWriteOutcome>,
): CompactionSettingsState {
  if (state.write.kind !== "saving") return state;
  if (!ticketMatches(state, state.write.ticket)) return state;

  const change = state.write.change;

  if (!result.ok) {
    return { ...state, write: { kind: "failed", change, failure: result.failure } };
  }

  if (result.value.kind === "confirmed") {
    return {
      ...state,
      value: result.value.value,
      write: { kind: "confirmed", change },
    };
  }

  return {
    ...state,
    write: {
      kind: "unconfirmed",
      change,
      mismatched: result.value.mismatched,
      couldNotReRead: result.value.mismatched.length === 0,
    },
  };
}

/**
 * Drop a finished save's notice.
 *
 * A confirmation or a failure is a sentence about the last save; the reader's
 * next edit, or the cancel control, clears it.
 *
 * @param state the current state
 * @returns the state with no save notice, unless a save is travelling
 */
export function dismissCompactionWrite(state: CompactionSettingsState): CompactionSettingsState {
  if (state.write.kind === "saving") return state;

  return { ...state, write: { kind: "idle" } };
}

/**
 * Whether a control must wait for an answer.
 *
 * @param state the current state
 * @returns whether a read or a save is travelling
 */
export function compactionBusy(state: CompactionSettingsState): boolean {
  return state.read.phase === "loading" || state.write.kind === "saving";
}

/**
 * The draft that shows one confirmed reading.
 *
 * A stored mode this backend cannot run selects nothing: the offered choice is
 * a change the reader has to make, not a value to pretend is current.
 *
 * @param value the confirmed reading, or `null`
 * @returns the draft the form starts from
 */
export function compactionDraftOf(value: CompactionSettingsValue | null): CompactionDraft {
  const mode = value?.mode;

  return {
    mode: mode === LOCAL_COMPACTION_MODE ? LOCAL_COMPACTION_MODE : null,
    percent: value?.percent === null || value?.percent === undefined ? "" : String(value.percent),
  };
}

/**
 * Refuse a draft locally, before the host is called.
 *
 * @param value the confirmed reading the draft is compared against
 * @param draft what the reader typed and selected
 * @returns the change to send, or the problem that refuses it
 */
export function parseCompactionDraft(
  value: CompactionSettingsValue | null,
  draft: CompactionDraft,
): CompactionDraftCheck {
  if (value === null) return { ok: false, problem: "not-ready" };

  if (draft.mode !== null && draft.mode !== LOCAL_COMPACTION_MODE) {
    return { ok: false, problem: "mode-unavailable" };
  }

  const typedPercent = parsePercentDraft(draft.percent);

  if (typedPercent === "not-integer") return { ok: false, problem: "percent-not-integer" };
  if (typedPercent === "out-of-range") return { ok: false, problem: "percent-out-of-range" };

  const modeChanged = draft.mode !== null && draft.mode !== value.mode;
  const percentChanged = typedPercent !== null && typedPercent !== value.percent;

  if (!modeChanged && !percentChanged) return { ok: false, problem: "unchanged" };

  return {
    ok: true,
    change: {
      mode: modeChanged ? LOCAL_COMPACTION_MODE : null,
      percent: percentChanged ? typedPercent : null,
    },
  };
}

/**
 * Read the typed rate.
 *
 * An empty field is "leave the stored rate alone"; anything else must be a
 * whole number in range, because the engine would store an out-of-range value
 * verbatim and the next read would show the reader a setting they did not ask
 * for.
 *
 * @param typed the field's text, verbatim
 * @returns the whole percent, `null` for an empty field, or the problem
 */
function parsePercentDraft(typed: string): number | null | "not-integer" | "out-of-range" {
  const trimmed = typed.trim();

  if (trimmed === "") return null;
  if (!/^[0-9]+$/.test(trimmed)) return "not-integer";

  const percent = Number(trimmed);

  if (!Number.isInteger(percent)) return "not-integer";
  if (percent < MIN_COMPACTION_PERCENT || percent > MAX_COMPACTION_PERCENT) {
    return "out-of-range";
  }

  return percent;
}

/**
 * Whether a ticket still belongs to the state's current target.
 *
 * @param state the current state
 * @param ticket the ticket an answer was stamped with
 * @returns whether the answer may be painted
 */
function ticketMatches(state: CompactionSettingsState, ticket: CompactionReadTicket): boolean {
  return state.epoch === ticket.epoch && sameCompactionTarget(state.target, ticket.target);
}

/**
 * Whether two targets name the same agent under the same connection.
 *
 * Exported so a panel can notice a target change during render without holding
 * a second spelling of what "same" means.
 *
 * @param left one target, or `null`
 * @param right the other, or `null`
 * @returns whether they are the same target
 */
export function sameCompactionTarget(
  left: CompactionTarget | null,
  right: CompactionTarget | null,
): boolean {
  if (left === null || right === null) return left === right;

  return (
    left.agentId === right.agentId &&
    left.scope.home === right.scope.home &&
    left.scope.generation === right.scope.generation
  );
}
