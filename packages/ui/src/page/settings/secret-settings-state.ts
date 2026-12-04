/**
 * One agent's secret keys as a value machine: what is being read, what is being
 * written, and what the write's own re-read proved.
 *
 * ## Why the panel never holds a value
 *
 * The engine can answer a list with plaintext values, and that answer is the one
 * thing this surface must not carry forward. So the host decodes the answer into
 * key names before this module sees it: {@link SecretKeyRow} has a `key` and
 * nothing else, and every state here is built only from rows. The single value a
 * reader types travels in a {@link SecretApplyBatch} straight into the host's
 * action and is not stored anywhere this module can see. A test in the panel
 * suite asserts that the typed value never appears in the drawn tree after the
 * save, and the absence is structural rather than a redaction step: there is no
 * field here that could hold it.
 *
 * ## Why an accepted write is not a saved one
 *
 * The apply reply names the keys the engine now stores, which is the request's
 * own account of itself. The state still refuses to treat that as the outcome:
 * after an accepted apply the machine demands a fresh list read and compares it
 * with the plan it recorded. Only a read that shows every planned key present and
 * every planned removal gone becomes `confirmed`; a read that disagrees becomes
 * `unconfirmed`, and a read that fails becomes `unconfirmed` too, because "we
 * cannot tell" is not "it worked". This is the whole reason the machine exists:
 * a surface that painted the reply would claim a state it never observed.
 *
 * ## Why a late answer is dropped instead of painted
 *
 * The page is mounted for one agent at a time and a read can outlive that choice.
 * Every request carries the epoch it was issued in, and the epoch advances when
 * the agent changes. An answer whose ticket no longer matches is discarded
 * without touching the drawn rows: a stale list under a new agent's heading would
 * show one agent's key names as another's.
 *
 * ## What this module is not
 *
 * It never sends, never reads a clock, and never keeps a failure message the host
 * did not hand it. Every transition is a pure function of the state it receives,
 * so the whole read-write-re-read protocol is testable without a transport.
 */

import type { SettingsFailure, Settled } from "../settings-main/contract.js";

/** Identifies this module in diagnostics. */
export const SECRET_SETTINGS_STATE_LAYER = "page/settings/secret-settings-state" as const;

/**
 * One stored key, as the page is allowed to know it.
 *
 * There is deliberately no `value` field. The host decodes the engine's plaintext
 * answer and drops the values at that boundary; a shape that could carry one
 * would eventually be rendered, logged or copied into a draft by a later change.
 */
export interface SecretKeyRow {
  /** The key name. Never empty in a confirmed row. */
  readonly key: string;
}

/** The batch the page asks the host to apply, values included exactly once. */
export interface SecretApplyBatch {
  /** The agent whose secrets are patched. */
  readonly agentId: string;
  /** Keys to store, with the typed value. The only place a value travels. */
  readonly set: Readonly<Record<string, string>>;
  /** Keys to remove. */
  readonly unset: readonly string[];
}

/**
 * The key names of one batch, as this module records it.
 *
 * The machine records this instead of the batch because it needs the plan to
 * verify the re-read, and the batch carries values it must not keep. The panel
 * holds both for the length of one call.
 */
export interface SecretApplyPlan {
  /** Keys the apply asked to store, in request order, duplicates removed. */
  readonly setKeys: readonly string[];
  /** Keys the apply asked to remove, in request order, duplicates removed. */
  readonly unsetKeys: readonly string[];
}

/** The two verbs a host injects for this surface. */
export interface SecretSettingsActions {
  /**
   * Read one agent's key names.
   *
   * The host calls the engine's list capability and returns key names only; a
   * value in the answer stops here, at the seam, not in this module.
   */
  readonly readSecrets: (agentId: string) => Promise<Settled<readonly SecretKeyRow[]>>;
  /**
   * Apply one batch and answer with the keys the engine reports afterwards.
   *
   * A host that cannot reach the capability rejects rather than resolves; the
   * caller folds a rejection into a failed phase and this machine never invents
   * a success.
   */
  readonly applySecrets: (batch: SecretApplyBatch) => Promise<Settled<readonly string[]>>;
}

/** What the list read is doing. */
export type SecretReadPhase = "idle" | "loading" | "ready" | "failed";

/** The list read's phase and, when it failed, why. */
export interface SecretReadState {
  /** The phase the surface draws. `rows` survives a re-read. */
  readonly phase: SecretReadPhase;
  /** The read failure when `phase` is `failed`; `null` otherwise. */
  readonly failure: SettingsFailure | null;
}

/** What the apply is doing, in the order a save moves through it. */
export type SecretWriteState =
  | { readonly kind: "idle" }
  | { readonly kind: "saving"; readonly plan: SecretApplyPlan }
  | { readonly kind: "verifying"; readonly plan: SecretApplyPlan }
  | { readonly kind: "confirmed"; readonly plan: SecretApplyPlan }
  | {
      readonly kind: "unconfirmed";
      readonly plan: SecretApplyPlan;
      readonly mismatched: readonly string[];
      readonly failure: SettingsFailure | null;
    }
  | { readonly kind: "failed"; readonly plan: SecretApplyPlan; readonly failure: SettingsFailure };

/** The plan a verification read is proving, and the epoch it belongs to. */
export interface SecretVerification {
  /** The key names the read must agree with. */
  readonly plan: SecretApplyPlan;
  /** The epoch the apply was issued in. */
  readonly epoch: number;
}

/** The whole surface state. */
export interface SecretSettingsState {
  /** The agent this state belongs to. */
  readonly agentId: string;
  /** Advanced on every agent change; a ticket from another epoch is stale. */
  readonly epoch: number;
  /** The confirmed key list, sorted by name. Survives a re-read. */
  readonly rows: readonly SecretKeyRow[];
  /** What the list read is doing. */
  readonly read: SecretReadState;
  /** What the apply is doing. */
  readonly write: SecretWriteState;
  /** The plan waiting for its verification read, or `null`. */
  readonly verification: SecretVerification | null;
}

/** Why one request was issued. */
export type SecretRequestPurpose = "read" | "verify";

/** One request this surface is waiting for. */
export interface SecretTicket {
  /** The agent the request was issued for. */
  readonly agentId: string;
  /** The epoch the request was issued in. */
  readonly epoch: number;
  /** Whether the request reads for the list or for a write's proof. */
  readonly purpose: SecretRequestPurpose;
}

/**
 * The sentence a finished write leaves on screen.
 *
 * A closed union rather than a string, so the panel's branches are exhaustive and
 * the engine's own failure text stays in one field.
 */
export type SecretWriteNotice =
  | { readonly kind: "none" }
  | { readonly kind: "confirmed" }
  | { readonly kind: "unconfirmed"; readonly mismatched: readonly string[] }
  | { readonly kind: "failed"; readonly failure: SettingsFailure };

/**
 * The state before any read.
 *
 * @param agentId the agent the surface is mounted for
 * @returns a fresh state in the `idle` read phase
 */
export function initialSecretSettingsState(agentId: string): SecretSettingsState {
  return {
    agentId,
    epoch: 0,
    rows: [],
    read: { phase: "idle", failure: null },
    write: { kind: "idle" },
    verification: null,
  };
}

/**
 * Point the state at one agent.
 *
 * A change of agent throws away the previous agent's rows and any write in
 * flight: neither is a fact about the new agent, and the epoch advance is what
 * makes a read still travelling for the old agent land as stale.
 *
 * @param state the current state
 * @param agentId the agent the surface now shows
 * @returns the same state for the same agent, otherwise a fresh one
 */
export function selectSecretAgent(
  state: SecretSettingsState,
  agentId: string,
): SecretSettingsState {
  if (state.agentId === agentId) return state;

  const fresh = initialSecretSettingsState(agentId);

  return { ...fresh, epoch: state.epoch + 1 };
}

/**
 * The one request this surface owes the host, if any.
 *
 * A verification read always outranks a plain read: the write's proof is what
 * turns an accepted save into a shown one, and a pending read must not be
 * restarted while another answer is in flight.
 *
 * @param state the current state
 * @returns the ticket to run, or `null` when nothing is owed
 */
export function secretPendingRequest(state: SecretSettingsState): SecretTicket | null {
  if (state.read.phase === "loading") return null;

  if (state.verification !== null) {
    return { agentId: state.agentId, epoch: state.epoch, purpose: "verify" };
  }

  if (state.read.phase === "idle") {
    return { agentId: state.agentId, epoch: state.epoch, purpose: "read" };
  }

  return null;
}

/**
 * Ask for the list again after a failed read.
 *
 * A failure is not a request to keep retrying: the machine waits for this call,
 * which is what the panel's retry control makes. Rows already confirmed stay on
 * screen while the new read is out, because a failed refresh is not evidence
 * that they are gone.
 *
 * @param state the current state
 * @returns the state in its `idle` read phase, or the same state when a request
 *   is already in flight
 */
export function retrySecretRead(state: SecretSettingsState): SecretSettingsState {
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
export function beginSecretRequest(
  state: SecretSettingsState,
  ticket: SecretTicket,
): SecretSettingsState {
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
export function settleSecretRequest(
  state: SecretSettingsState,
  ticket: SecretTicket,
  result: Settled<readonly SecretKeyRow[]>,
): SecretSettingsState {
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
        plan: verification.plan,
        mismatched: [],
        failure: { phase: "effect", detail: result.failure.detail },
      },
    };
  }

  const rows = normalizeRows(result.value);
  const mismatched = comparePlan(verification.plan, rows);

  if (mismatched.length > 0) {
    return {
      ...state,
      rows,
      verification: null,
      read: { phase: "ready", failure: null },
      write: {
        kind: "unconfirmed",
        plan: verification.plan,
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
    write: { kind: "confirmed", plan: verification.plan },
  };
}

/**
 * Record the plan of a batch the surface is about to send.
 *
 * The batch itself is not taken: it carries values, and this state must not keep
 * one. The caller already holds the batch for the length of the call.
 *
 * @param state the current state
 * @param plan the key names the batch touches
 * @returns the state in its saving phase, or the same state when it cannot start
 */
export function beginSecretApply(
  state: SecretSettingsState,
  plan: SecretApplyPlan,
): SecretSettingsState {
  if (state.read.phase !== "ready") return state;
  if (state.write.kind === "saving" || state.write.kind === "verifying") return state;
  if (state.verification !== null) return state;

  const normalized = normalizePlan(plan);

  if (normalized === null) return state;

  return { ...state, write: { kind: "saving", plan: normalized } };
}

/**
 * Settle one apply with what the host answered.
 *
 * An accepted answer does not become a shown success: it becomes a demand for
 * the verification read, which {@link secretPendingRequest} then hands out.
 *
 * @param state the current state
 * @param result the host's settled answer
 * @returns the next state; a state not in its saving phase is unchanged
 */
export function settleSecretApply(
  state: SecretSettingsState,
  result: Settled<readonly string[]>,
): SecretSettingsState {
  if (state.write.kind !== "saving") return state;

  const plan = state.write.plan;

  if (!result.ok) {
    return { ...state, write: { kind: "failed", plan, failure: result.failure } };
  }

  return {
    ...state,
    write: { kind: "verifying", plan },
    verification: { plan, epoch: state.epoch },
  };
}

/**
 * The confirmed rows, for drawing.
 *
 * @param state the current state
 * @returns the last confirmed key list
 */
export function secretRowsOf(state: SecretSettingsState): readonly SecretKeyRow[] {
  return state.rows;
}

/**
 * Whether a save is in flight for a given key.
 *
 * @param state the current state
 * @returns the plan being saved or verified, or `null`
 */
export function secretBusyPlan(state: SecretSettingsState): SecretApplyPlan | null {
  if (state.write.kind === "saving" || state.write.kind === "verifying") return state.write.plan;

  return null;
}

/**
 * The sentence a finished write leaves on screen.
 *
 * @param state the current state
 * @returns the notice the panel maps to its copy
 */
export function secretWriteNotice(state: SecretSettingsState): SecretWriteNotice {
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
 * @returns whether the agent and epoch agree
 */
function ticketBelongs(state: SecretSettingsState, ticket: SecretTicket): boolean {
  return ticket.agentId === state.agentId && ticket.epoch === state.epoch;
}

/**
 * Sort and de-duplicate one read's rows by key name.
 *
 * The engine answers sorted already, but a host that merges two answers, or a
 * test that hands rows out of order, must not make the drawn list depend on
 * arrival order.
 *
 * @param rows the answer's rows
 * @returns the rows sorted by key, one row per key
 */
function normalizeRows(rows: readonly SecretKeyRow[]): readonly SecretKeyRow[] {
  const byKey = new Map<string, SecretKeyRow>();

  for (const row of rows) {
    if (row.key === "") continue;
    byKey.set(row.key, row);
  }

  return [...byKey.values()].sort((left, right) =>
    left.key < right.key ? -1 : left.key > right.key ? 1 : 0,
  );
}

/**
 * Trim, drop empties and remove duplicates from one plan, keeping order.
 *
 * A key asked for in both halves of one batch is a contradiction; the set side
 * wins because storing a value is the reader's more specific act, and the
 * verification then checks the key is present.
 *
 * @param plan the raw key names
 * @returns the normalized plan, or `null` when it touches nothing
 */
function normalizePlan(plan: SecretApplyPlan): SecretApplyPlan | null {
  const seen = new Set<string>();
  const setKeys: string[] = [];

  for (const raw of plan.setKeys) {
    const key = raw.trim();
    if (key === "" || seen.has(key)) continue;
    seen.add(key);
    setKeys.push(key);
  }

  const unsetKeys: string[] = [];

  for (const raw of plan.unsetKeys) {
    const key = raw.trim();
    if (key === "" || seen.has(key)) continue;
    seen.add(key);
    unsetKeys.push(key);
  }

  if (setKeys.length === 0 && unsetKeys.length === 0) return null;

  return { setKeys, unsetKeys };
}

/**
 * The planned keys the re-read disagreed with.
 *
 * @param plan the plan the apply recorded
 * @param rows the verification read's rows
 * @returns the key names that are missing or still present, in plan order
 */
function comparePlan(plan: SecretApplyPlan, rows: readonly SecretKeyRow[]): readonly string[] {
  const present = new Set(rows.map((row) => row.key));
  const mismatched: string[] = [];

  for (const key of plan.setKeys) {
    if (!present.has(key)) mismatched.push(key);
  }

  for (const key of plan.unsetKeys) {
    if (present.has(key)) mismatched.push(key);
  }

  return mismatched;
}
