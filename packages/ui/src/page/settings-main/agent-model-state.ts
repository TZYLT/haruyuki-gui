/**
 * One agent's model switch as a value machine.
 *
 * ## Why the pick is not the value on screen
 *
 * The row always draws the handle the engine's record names, never the handle
 * the reader just picked. A pick only becomes the drawn value when the host
 * answers with a reading it took by re-reading the agent after the write, so a
 * refused write leaves the previous handle on screen instead of a value nobody
 * applied, and a normalized handle is drawn in the engine's own spelling.
 *
 * ## Why nothing is preselected
 *
 * A pick is accepted only when the catalogue the reader is looking at lists the
 * handle. When the agent names no model, or names one this catalogue does not
 * offer, no pick is made and the select still shows its placeholder: this page
 * will not answer with a model nobody offered, and "the catalogue has exactly one
 * entry" is not an explicit choice.
 *
 * Nothing here sends, reads a clock or remembers a reading: the body drops the
 * pick when a write settles, so a pick cannot outlive the row it was made
 * against.
 */

import type { AgentModelReading, ModelEntry, SettingsFailure, Settled } from "./contract.js";

/** Identifies this module in diagnostics. */
export const AGENT_MODEL_STATE_LAYER = "page/settings-main/agent-model-state" as const;

/** The switch's state for one agent row. */
export interface AgentModelState {
  /** The catalogue handle the reader picked, or `null` before one is picked. */
  readonly pick: string | null;
  /** Whether a write is travelling. */
  readonly pending: boolean;
  /** Why the last write failed, or `null` when it did not fail. */
  readonly failure: SettingsFailure | null;
  /**
   * Whether the last write was accepted but left the previous handle in force.
   *
   * Set only when the engine answered and the handle it re-read is the one the
   * row already had. That is the "the engine kept the previous value" case, not a
   * refusal, and it is worth saying out loud: the alternative is a reader who
   * picked a model, saw the same handle, and concluded the control ignored them.
   */
  readonly kept: boolean;
}

/**
 * The switch before the reader touched it.
 *
 * @returns nothing picked, nothing travelling, nothing failed
 */
export function initialAgentModelState(): AgentModelState {
  return { pick: null, pending: false, failure: null, kept: false };
}

/**
 * The handle a row draws, from the engine's own reading.
 *
 * An absent or empty value is `null` rather than an empty label: a row that names
 * no model draws no handle at all, which is different from a handle that happens
 * to be blank.
 *
 * @param current the handle the agent record carries, if any
 * @returns the handle to show, or `null`
 */
export function shownAgentModel(current: string | null | undefined): string | null {
  return typeof current === "string" && current !== "" ? current : null;
}

/**
 * Take one pick from the catalogue.
 *
 * A handle the catalogue does not list is ignored, and a pick made while a write
 * travels is ignored too: the row is disabled then, and accepting the click would
 * queue a second write against a reading that has not settled.
 *
 * @param state the switch's state
 * @param handle the handle the reader picked
 * @param entries the catalogue the reader is looking at
 * @returns the state after the pick
 */
export function chooseAgentModel(
  state: AgentModelState,
  handle: string,
  entries: readonly ModelEntry[],
): AgentModelState {
  if (state.pending) return state;
  if (!entries.some((entry) => entry.handle === handle)) return state;

  return { pick: handle, pending: false, failure: null, kept: false };
}

/**
 * The handle an explicit apply would write, or `null` when nothing may be sent.
 *
 * `null` covers every reason this row has no write to make: nothing picked, the
 * pick is already the handle in force, or a write is travelling. The control is
 * disabled in all of them, because they all mean "this click must not produce a
 * request".
 *
 * @param state the switch's state
 * @param current the handle in force, from the engine's reading
 * @returns the handle to write, or `null`
 */
export function applyableAgentModel(state: AgentModelState, current: string | null): string | null {
  if (state.pending || state.pick === null) return null;
  if (state.pick === current) return null;

  return state.pick;
}

/**
 * Mark one settle-proof write as travelling.
 *
 * The pick is kept so the reader can see what they asked for while it travels;
 * the row's drawn value stays the previous handle until the answer arrives.
 *
 * @param handle the handle being written
 * @returns the travelling state
 */
export function beginAgentModelWrite(handle: string): AgentModelState {
  return { pick: handle, pending: true, failure: null, kept: false };
}

/**
 * Fold the host's answer into the switch.
 *
 * The pick is dropped either way: on success the row draws the engine's re-read,
 * and on failure it draws the handle it had before. `kept` is decided by
 * comparing that re-read with the handle the row had before the write, so it can
 * only be true when the engine actually answered.
 *
 * @param previous the handle the row drew before the write
 * @param result the host's answer
 * @returns the settled state
 */
export function settleAgentModelWrite(
  previous: string | null,
  result: Settled<AgentModelReading>,
): AgentModelState {
  if (!result.ok) {
    return { pick: null, pending: false, failure: result.failure, kept: false };
  }

  return {
    pick: null,
    pending: false,
    failure: null,
    kept: shownAgentModel(result.value.model) === previous,
  };
}
