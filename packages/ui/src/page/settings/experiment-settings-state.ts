/**
 * The device-wide experiment switchboard as a value machine: what is being read,
 * which switch is being written, and what the write's own re-read proved.
 *
 * ## Why the switchboard is not scoped to an agent
 *
 * The engine keeps experiments per device: the read and the write both carry no
 * runtime scope, and every agent on the device sees the same snapshot. A panel
 * that pretended otherwise would show a copy per agent and invite a reader to
 * think one agent could differ. The panel therefore only re-reads when the host
 * reports a different *device* context, and it says in words that the values are
 * device-wide.
 *
 * ## Why a flipped switch is not a saved one
 *
 * The write answers with the whole snapshot, which is the engine's account of
 * itself at the moment of the write. That is a receipt, not the outcome this
 * surface proves: after an accepted write the machine demands a fresh read and
 * compares that read's row for the same experiment with the requested state.
 * Only a read that agrees becomes `confirmed`; a read that disagrees becomes
 * `unconfirmed`, and a read that fails becomes `unconfirmed` too. A surface that
 * drew the reply would show "on" for a switch an environment variable may still
 * be pinning off, and the reader would have no way to tell.
 *
 * ## Why `source` is drawn but never used to lock a switch
 *
 * The snapshot reports where the current value came from (`override`, `env` or
 * the engine default). That is useful context, so it is drawn. It is not a
 * promise that a write will be refused: only the next read can say that, and
 * this module never derives one from the other.
 *
 * ## What this module is not
 *
 * It never sends, never reads a clock, and never holds a promise. Every
 * transition is a pure function of the state it receives.
 */

import type { Settled, SettingsFailure } from "../settings-main/contract.js";

/** Identifies this module in diagnostics. */
export const EXPERIMENT_SETTINGS_STATE_LAYER = "page/settings/experiment-settings-state" as const;

/** Where the engine says one switch's current value came from. */
export type ExperimentSource = "override" | "env" | "default";

/**
 * One experiment, as the panel draws it.
 *
 * These are view shapes rather than engine types: the host decodes one snapshot
 * and hands the panel this record, which keeps the panel testable without a
 * socket and keeps the engine's own type names out of the renderer.
 */
export interface ExperimentRow {
  /** The experiment's stable id. Never empty in a confirmed row. */
  readonly id: string;
  /** The engine's label for the switch. */
  readonly label: string;
  /** The engine's description of what the switch changes. */
  readonly description: string;
  /** The environment variable the engine says it reads, or `null`. */
  readonly envVar: string | null;
  /** The state in force at the moment of the read. */
  readonly enabled: boolean;
  /** Where that state came from, as the read reported it. */
  readonly source: ExperimentSource;
}

/** The two verbs a host injects for this surface. */
export interface ExperimentSettingsActions {
  /** Read the whole switchboard. Device-wide: no agent scope is sent. */
  readonly readExperiments: () => Promise<Settled<readonly ExperimentRow[]>>;
  /**
   * Flip one switch and answer with the snapshot the engine reports afterwards.
   *
   * A host that cannot reach the capability rejects rather than resolves; the
   * caller folds a rejection into a failed phase, and the receipt is still not
   * treated as the proof this machine requires.
   */
  readonly setExperiment: (request: {
    readonly id: string;
    readonly enabled: boolean;
  }) => Promise<Settled<readonly ExperimentRow[]>>;
}

/** What the switchboard read is doing. */
export type ExperimentReadPhase = "idle" | "loading" | "ready" | "failed";

/** The read's phase and, when it failed, why. */
export interface ExperimentReadState {
  /** The phase the surface draws. `rows` survives a re-read. */
  readonly phase: ExperimentReadPhase;
  /** The read failure when `phase` is `failed`; `null` otherwise. */
  readonly failure: SettingsFailure | null;
}

/** One switch the surface is asking the engine to move. */
export interface ExperimentToggle {
  /** The experiment's id. */
  readonly id: string;
  /** The state the reader asked for. */
  readonly enabled: boolean;
}

/** What the write is doing, in the order a save moves through it. */
export type ExperimentWriteState =
  | { readonly kind: "idle" }
  | { readonly kind: "saving"; readonly toggle: ExperimentToggle }
  | { readonly kind: "verifying"; readonly toggle: ExperimentToggle }
  | { readonly kind: "confirmed"; readonly toggle: ExperimentToggle }
  | {
      readonly kind: "unconfirmed";
      readonly toggle: ExperimentToggle;
      readonly mismatched: readonly string[];
      readonly failure: SettingsFailure | null;
    }
  | {
      readonly kind: "failed";
      readonly toggle: ExperimentToggle;
      readonly failure: SettingsFailure;
    };

/** The toggle a verification read is proving, and the epoch it belongs to. */
export interface ExperimentVerification {
  /** The switch the read must agree with. */
  readonly toggle: ExperimentToggle;
  /** The epoch the write was issued in. */
  readonly epoch: number;
}

/** The whole surface state. */
export interface ExperimentSettingsState {
  /** The host's identity for the device context shown. */
  readonly scopeKey: string;
  /** Advanced on every scope change; a ticket from another epoch is stale. */
  readonly epoch: number;
  /** The confirmed switchboard, sorted by id. Survives a re-read. */
  readonly rows: readonly ExperimentRow[];
  /** What the read is doing. */
  readonly read: ExperimentReadState;
  /** What the write is doing. */
  readonly write: ExperimentWriteState;
  /** The toggle waiting for its verification read, or `null`. */
  readonly verification: ExperimentVerification | null;
}

/** One request this surface is waiting for. */
export interface ExperimentTicket {
  /** The device context the request was issued for. */
  readonly scopeKey: string;
  /** The epoch the request was issued in. */
  readonly epoch: number;
  /** Whether the request reads for the board or for a write's proof. */
  readonly purpose: "read" | "verify";
}

/** The sentence a finished write leaves on screen. */
export type ExperimentWriteNotice =
  | { readonly kind: "none" }
  | { readonly kind: "confirmed" }
  | { readonly kind: "unconfirmed"; readonly mismatched: readonly string[] }
  | { readonly kind: "failed"; readonly failure: SettingsFailure };

/**
 * The state before any read.
 *
 * @param scopeKey the host's identity for the device context
 * @returns a fresh state in the `idle` read phase
 */
export function initialExperimentSettingsState(scopeKey: string): ExperimentSettingsState {
  return {
    scopeKey,
    epoch: 0,
    rows: [],
    read: { phase: "idle", failure: null },
    write: { kind: "idle" },
    verification: null,
  };
}

/**
 * Point the state at one device context.
 *
 * A new scope throws away the previous rows and any write in flight, because the
 * snapshot belongs to the context that was read. The epoch advance is what makes
 * a read still travelling for the old context land as stale.
 *
 * @param state the current state
 * @param scopeKey the host's identity for the context now shown
 * @returns the same state for the same context, otherwise a fresh one
 */
export function selectExperimentScope(
  state: ExperimentSettingsState,
  scopeKey: string,
): ExperimentSettingsState {
  if (state.scopeKey === scopeKey) return state;

  const fresh = initialExperimentSettingsState(scopeKey);

  return { ...fresh, epoch: state.epoch + 1 };
}

/**
 * The one request this surface owes the host, if any.
 *
 * @param state the current state
 * @returns the ticket to run, or `null` when nothing is owed
 */
export function experimentPendingRequest(state: ExperimentSettingsState): ExperimentTicket | null {
  if (state.read.phase === "loading") return null;

  if (state.verification !== null) {
    return { scopeKey: state.scopeKey, epoch: state.epoch, purpose: "verify" };
  }

  if (state.read.phase === "idle") {
    return { scopeKey: state.scopeKey, epoch: state.epoch, purpose: "read" };
  }

  return null;
}

/**
 * Ask for the switchboard again after a failed read.
 *
 * A failure is not a request to keep retrying: the machine waits for this call,
 * which is what the panel's retry control makes. Rows already confirmed stay on
 * screen while the new read is out.
 *
 * @param state the current state
 * @returns the state in its `idle` read phase, or the same state when a request
 *   is already in flight
 */
export function retryExperimentRead(state: ExperimentSettingsState): ExperimentSettingsState {
  if (state.read.phase !== "failed") return state;

  return { ...state, read: { phase: "idle", failure: null } };
}

/**
 * Record that one request is in flight.
 *
 * @param state the current state
 * @param ticket the ticket the caller is about to run
 * @returns the state in its loading phase, or the same state for a stale ticket
 */
export function beginExperimentRequest(
  state: ExperimentSettingsState,
  ticket: ExperimentTicket,
): ExperimentSettingsState {
  if (!ticketBelongs(state, ticket)) return state;

  return { ...state, read: { phase: "loading", failure: null } };
}

/**
 * Settle one request with what the host answered.
 *
 * @param state the current state
 * @param ticket the ticket the answer belongs to
 * @param result the host's settled answer
 * @returns the next state; a stale ticket leaves the state untouched
 */
export function settleExperimentRequest(
  state: ExperimentSettingsState,
  ticket: ExperimentTicket,
  result: Settled<readonly ExperimentRow[]>,
): ExperimentSettingsState {
  if (!ticketBelongs(state, ticket)) return state;

  if (ticket.purpose === "read") {
    return result.ok
      ? { ...state, rows: normalizeRows(result.value), read: { phase: "ready", failure: null } }
      : { ...state, read: { phase: "failed", failure: result.failure } };
  }

  const verification = state.verification;

  if (verification === null) {
    return { ...state, read: { phase: "ready", failure: null } };
  }

  if (!result.ok) {
    return {
      ...state,
      verification: null,
      read: { phase: "ready", failure: null },
      write: {
        kind: "unconfirmed",
        toggle: verification.toggle,
        mismatched: [],
        failure: { phase: "effect", detail: result.failure.detail },
      },
    };
  }

  const rows = normalizeRows(result.value);
  const mismatched = compareToggle(verification.toggle, rows);

  if (mismatched.length > 0) {
    return {
      ...state,
      rows,
      verification: null,
      read: { phase: "ready", failure: null },
      write: {
        kind: "unconfirmed",
        toggle: verification.toggle,
        mismatched,
        failure: null,
      },
    };
  }

  return {
    ...state,
    rows,
    verification: null,
    read: { phase: "ready", failure: null },
    write: { kind: "confirmed", toggle: verification.toggle },
  };
}

/**
 * Record one switch the surface is about to ask the engine to move.
 *
 * @param state the current state
 * @param toggle the id and requested state
 * @returns the state in its saving phase, or the same state when it cannot start
 */
export function beginExperimentToggle(
  state: ExperimentSettingsState,
  toggle: ExperimentToggle,
): ExperimentSettingsState {
  if (state.read.phase !== "ready") return state;
  if (state.write.kind === "saving" || state.write.kind === "verifying") return state;
  if (state.verification !== null) return state;
  if (toggle.id === "") return state;

  return { ...state, write: { kind: "saving", toggle } };
}

/**
 * Settle one write with what the host answered.
 *
 * An accepted answer does not become a shown success: it becomes a demand for
 * the verification read, which {@link experimentPendingRequest} then hands out.
 *
 * @param state the current state
 * @param result the host's settled answer
 * @returns the next state; a state not in its saving phase is unchanged
 */
export function settleExperimentToggle(
  state: ExperimentSettingsState,
  result: Settled<readonly ExperimentRow[]>,
): ExperimentSettingsState {
  if (state.write.kind !== "saving") return state;

  const toggle = state.write.toggle;

  if (!result.ok) {
    return { ...state, write: { kind: "failed", toggle, failure: result.failure } };
  }

  return {
    ...state,
    write: { kind: "verifying", toggle },
    verification: { toggle, epoch: state.epoch },
  };
}

/**
 * The confirmed switchboard, for drawing.
 *
 * @param state the current state
 * @returns the last confirmed rows
 */
export function experimentRowsOf(state: ExperimentSettingsState): readonly ExperimentRow[] {
  return state.rows;
}

/**
 * The switch currently being saved or verified, if any.
 *
 * @param state the current state
 * @returns the toggle in flight, or `null`
 */
export function experimentBusyToggle(state: ExperimentSettingsState): ExperimentToggle | null {
  if (state.write.kind === "saving" || state.write.kind === "verifying") return state.write.toggle;

  return null;
}

/**
 * The sentence a finished write leaves on screen.
 *
 * @param state the current state
 * @returns the notice the panel maps to its copy
 */
export function experimentWriteNotice(state: ExperimentSettingsState): ExperimentWriteNotice {
  switch (state.write.kind) {
    case "confirmed":
      return { kind: "confirmed" };
    case "unconfirmed":
      return { kind: "unconfirmed", mismatched: state.write.mismatched };
    case "failed":
      return { kind: "failed", failure: state.write.failure };
    default:
      return { kind: "none" };
  }
}

/**
 * Whether this ticket still belongs to the state.
 *
 * @param state the current state
 * @param ticket the candidate ticket
 * @returns whether the scope key and epoch agree
 */
function ticketBelongs(state: ExperimentSettingsState, ticket: ExperimentTicket): boolean {
  return ticket.scopeKey === state.scopeKey && ticket.epoch === state.epoch;
}

/**
 * Sort and de-duplicate one read's rows by id.
 *
 * @param rows the answer's rows
 * @returns the rows sorted by id, one row per id
 */
function normalizeRows(rows: readonly ExperimentRow[]): readonly ExperimentRow[] {
  const byId = new Map<string, ExperimentRow>();

  for (const row of rows) {
    if (row.id === "") continue;
    byId.set(row.id, row);
  }

  return [...byId.values()].sort((left, right) =>
    left.id < right.id ? -1 : left.id > right.id ? 1 : 0,
  );
}

/**
 * The requested switch as the verification read saw it.
 *
 * @param toggle the requested id and state
 * @param rows the verification read's rows
 * @returns the ids that disagree, in request order (empty when it agrees)
 */
function compareToggle(
  toggle: ExperimentToggle,
  rows: readonly ExperimentRow[],
): readonly string[] {
  const row = rows.find((candidate) => candidate.id === toggle.id);

  if (row === undefined) return [toggle.id];

  return row.enabled === toggle.enabled ? [] : [toggle.id];
}
