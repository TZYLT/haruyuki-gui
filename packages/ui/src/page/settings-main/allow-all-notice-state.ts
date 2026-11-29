/**
 * The once-per-agent notice for a session that answers every tool request
 * without asking.
 *
 * ## Why this exists at all
 *
 * The permission level is decided outside this view: this body neither reads nor
 * writes whether a run is in progress, and it cannot change the level. What it
 * *can* do is make sure a reader who is looking at that session sees, once, that
 * the session answers everything. Nothing is claimed about why the level is what
 * it is, and no control here changes it.
 *
 * ## Why "once per agent" is the host's record
 *
 * "Once" has to survive a reload, and a renderer body has nothing durable to keep
 * it in -- the same reason a stored provider row is not a live connection. So the
 * acknowledgement is a small pair of injected actions, one to read the record and
 * one to close it, and the host owns where that record lives. A closed notice
 * draws nothing; an unreadable record draws nothing either, because repeating at
 * the reader is worse than silence and claiming "already seen" would be a fact
 * nobody read. The tier itself is still stated by the section either way, so the
 * silence hides no permission fact -- only the reminder.
 *
 * ## Why the dismissal is not a permission change
 *
 * Closing this notice writes nothing about permissions: it records that the reader
 * has seen the session's level. That is the only write this module has, and a
 * failed one leaves the notice up and says so instead of pretending the reader
 * acknowledged it.
 *
 * ## Why a switch of agent throws the answer away
 *
 * The record is per agent, so an answer that was asked about the previous agent is
 * not an answer about this one. The generation-free guard here is the same idea as
 * the session reading's scope guard: compare the question, not the arrival order.
 */

import { isAllowAllMode } from "./contract.js";
import type { AllowAllNoticeState, SettingsFailure, Settled } from "./contract.js";

/** Identifies this module in diagnostics. */
export const ALLOW_ALL_NOTICE_LAYER = "page/settings-main/allow-all-notice" as const;

/**
 * What the notice component is doing.
 *
 * `idle` is "not asked yet", which draws nothing; it is deliberately not the same
 * as `dismissed`, because a body that has not read the record has not learned that
 * the reader closed it.
 */
export type AllowAllNoticePhase = "idle" | "loading" | "open" | "dismissed" | "unreadable";

/** The notice's state machine, one instance per mounted section. */
export interface AllowAllNoticeModel {
  /** The agent the current phase is about, or `null` before any pick. */
  readonly agentId: string | null;
  /** Where the record read got to. */
  readonly phase: AllowAllNoticePhase;
  /** The dismissal is travelling. */
  readonly dismissing: boolean;
  /** The last dismissal failure; cleared by the next attempt. */
  readonly dismissFailure: SettingsFailure | null;
}

/** The empty state: nothing asked, nothing closed. */
export function initialAllowAllNotice(): AllowAllNoticeModel {
  return { agentId: null, phase: "idle", dismissing: false, dismissFailure: null };
}

/**
 * Point the notice at one agent, resetting when the agent changes.
 *
 * Re-pointing at the same agent keeps the phase, so a re-render after a dismissal
 * does not bring the notice back.
 *
 * @param model the current state
 * @param agentId the agent to describe, or `null` for none
 * @returns the next state
 */
export function pointAtAgent(
  model: AllowAllNoticeModel,
  agentId: string | null,
): AllowAllNoticeModel {
  if (model.agentId === agentId) return model;

  return { ...initialAllowAllNotice(), agentId };
}

/**
 * Mark the record read as travelling.
 *
 * @param model the current state
 * @returns the next state, unchanged without an agent
 */
export function beginNoticeRead(model: AllowAllNoticeModel): AllowAllNoticeModel {
  if (model.agentId === null || model.phase === "loading") return model;

  return { ...model, phase: "loading", dismissFailure: null };
}

/**
 * Apply the record read.
 *
 * An answer for another agent is dropped: it would otherwise let the previous
 * agent's "already closed" hide this agent's notice.
 *
 * @param model the current state
 * @param agentId the agent the answer belongs to
 * @param result what the host answered
 * @returns the next state
 */
export function settleNoticeRead(
  model: AllowAllNoticeModel,
  agentId: string,
  result: Settled<AllowAllNoticeState>,
): AllowAllNoticeModel {
  if (model.agentId !== agentId) return model;

  if (!result.ok) return { ...model, phase: "unreadable", dismissFailure: null };

  return { ...model, phase: result.value, dismissFailure: null };
}

/**
 * Mark the dismissal as travelling.
 *
 * Refused unless the notice is showing: dismissing something the reader cannot see
 * would record an acknowledgement nobody made.
 *
 * @param model the current state
 * @returns the next state
 */
export function beginDismiss(model: AllowAllNoticeModel): AllowAllNoticeModel {
  if (model.phase !== "open" || model.dismissing) return model;

  return { ...model, dismissing: true, dismissFailure: null };
}

/**
 * Apply the dismissal.
 *
 * A recorded dismissal hides the notice. A host that answers `open` recorded
 * nothing, so the notice stays and the surface says the acknowledgement did not
 * take -- the third phase is reported as-is rather than as success or as an error.
 *
 * @param model the current state
 * @param agentId the agent the answer belongs to
 * @param result what the host answered
 * @returns the next state
 */
export function settleDismiss(
  model: AllowAllNoticeModel,
  agentId: string,
  result: Settled<AllowAllNoticeState>,
): AllowAllNoticeModel {
  if (model.agentId !== agentId) return model;

  if (!result.ok) {
    return { ...model, dismissing: false, dismissFailure: result.failure, phase: "open" };
  }

  if (result.value === "dismissed") {
    return { ...model, dismissing: false, dismissFailure: null, phase: "dismissed" };
  }

  return {
    ...model,
    dismissing: false,
    phase: result.value,
    dismissFailure: result.value === "open" ? { phase: "effect", detail: null } : null,
  };
}

/**
 * Whether the notice belongs on screen for this reading.
 *
 * Both halves are required: the session must be at the tier that asks nothing, and
 * the record must say the reader has not closed it. A tier that is not the
 * allow-everything one never produces this notice, which is why it cannot become a
 * general banner.
 *
 * @param model the notice state
 * @param permissionMode the tier the session reported
 * @returns whether to draw the notice
 */
export function noticeVisible(model: AllowAllNoticeModel, permissionMode: string | null): boolean {
  return isAllowAllMode(permissionMode) && model.phase === "open";
}

/**
 * Whether the body should read the record for this reading.
 *
 * Only when the tier is the allow-everything one and nothing has been read for
 * this agent yet: reading it for every session would be a host call per panel for
 * a notice that can never appear.
 *
 * @param model the notice state
 * @param agentId the agent on screen, or `null`
 * @param permissionMode the tier the session reported
 * @returns whether to start a read
 */
export function noticeNeedsRead(
  model: AllowAllNoticeModel,
  agentId: string | null,
  permissionMode: string | null,
): boolean {
  if (agentId === null) return false;
  if (!isAllowAllMode(permissionMode)) return false;
  if (model.agentId !== agentId) return true;

  return model.phase === "idle";
}
