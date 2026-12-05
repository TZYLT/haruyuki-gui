/**
 * The recall state machine: which of the two state-dependent writes the last
 * decoded status permits.
 *
 * The status collapses into `off`, `idle` (on, no live build) and `building`
 * (running or cancelling). A live build outranks the switch on purpose: a
 * disable writes the switch and leaves the running build alone, so a disabled
 * index can still be building and can still be cancelled.
 *
 * The gate is a pure, total function of a decoded status; the action module
 * hands it the caller's last read and sends nothing when the gate says no. The
 * `enable`/`disable` rows are rendering hints, not enforced gates: those writes
 * are idempotent and the engine owns the switch, so a stale read must not be
 * able to trap the control in one position.
 *
 * `build` is offered whenever the switch is on, including while a build is
 * live: the engine owns the single-build guard and its `started: false` plus
 * `reason` is the honest answer. `cancel` is offered only while a build is live.
 */

import type { RecallStatus } from "./recall.js";

/* The state machine -------------------------------------------------------- */

/** The three states the status collapses into for action gating. */
export type RecallState = "off" | "idle" | "building";

/**
 * The state a decoded status is in. A live build outranks the switch: a disable
 * writes the switch and leaves the running build alone.
 *
 * @param status an already decoded status
 * @returns the state the gate is computed from
 */
export function recallStateOf(status: RecallStatus): RecallState {
  if (status.building) return "building";
  return status.enabled ? "idle" : "off";
}

/** Why an action is not available, as a branchable code. */
export type RecallGateReason =
  "index-disabled" | "no-live-build" | "already-enabled" | "already-disabled";

/** Whether one action is available, and why not when it is not. */
export interface RecallGate {
  readonly allowed: boolean;
  /** `null` exactly when {@link RecallGate.allowed} is `true`. */
  readonly reason: RecallGateReason | null;
}

/** What the last decoded status permits, for every control the page shows. */
export interface RecallActionAvailability {
  readonly enable: RecallGate;
  readonly disable: RecallGate;
  readonly build: RecallGate;
  readonly cancel: RecallGate;
}

/** An available action. */
function available(): RecallGate {
  return { allowed: true, reason: null };
}

/** A blocked action. */
function blocked(reason: RecallGateReason): RecallGate {
  return { allowed: false, reason };
}

/**
 * What the last read makes actionable. Pure and total, so a page can call it on
 * every render.
 *
 * @param status an already decoded status
 * @returns one gate per action
 */
export function recallActionAvailability(status: RecallStatus): RecallActionAvailability {
  return {
    enable: status.enabled ? blocked("already-enabled") : available(),
    disable: status.enabled ? available() : blocked("already-disabled"),
    build: status.enabled ? available() : blocked("index-disabled"),
    cancel: status.building ? available() : blocked("no-live-build"),
  };
}

/* Refusal classification --------------------------------------------------- */

/** One sentence per gate reason. */
const GATE_MESSAGES: Record<RecallGateReason, string> = {
  "index-disabled": "the vector index is off; enable it before starting a build",
  "no-live-build": "no recall build is live, so there is nothing to cancel",
  "already-enabled": "the vector index is already on",
  "already-disabled": "the vector index is already off",
};

/**
 * The sentence for one gate reason, or for a gate that named none.
 *
 * @param reason the branch key the gate returned
 * @returns a display sentence for the state-not-ready refusal
 */
export function gateMessage(reason: RecallGateReason | null): string {
  return reason === null
    ? "the last recall status does not permit this action"
    : GATE_MESSAGES[reason];
}
