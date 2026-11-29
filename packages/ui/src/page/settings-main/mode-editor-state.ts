/**
 * The permission-tier editor as a value machine: what the reader picked, and
 * whether that pick still owes its explicit second step.
 *
 * ## Why the allow-everything pick is confirmed every time
 *
 * The tier that answers every tool request without asking is the one switch in
 * the product that removes every later prompt, and there is no control that unsays
 * it: the engine applies it and the next tool call simply runs. Every pick of that
 * tier therefore arms a confirmation of its own, rather than relying on a warning
 * the reader may have already dismissed - the dismissal belongs to the one-time
 * notice, and a notice is not a confirmation.
 *
 * ## Why a pick is not a write
 *
 * `choice` is what the reader is looking at; `confirming` decides whether that pick
 * may be sent yet. Nothing here sends, reads a clock or remembers a confirmed
 * value: the body drops the choice when a write settles or the session moves, so a
 * pick can never outlive the reading it was made against. That is the transition
 * safety the surface needs - while a write travels, the confirmed value stays on
 * screen and the editor is disabled, so no intermediate state is ever drawn as a
 * permission the session has.
 */

import {
  ALLOW_ALL_PERMISSION_MODE,
  type PermissionModeChoice,
  type SessionModeLock,
} from "./contract.js";

/** Identifies this module in diagnostics. */
export const MODE_EDITOR_STATE_LAYER = "page/settings-main/mode-editor-state" as const;

/** The editor's state: nothing picked, or a pick that may (not) be sent yet. */
export interface ModeEditorState {
  /** The tier the reader picked, or `null` before they picked one. */
  readonly choice: PermissionModeChoice | null;
  /** Whether that pick is the allow-everything tier awaiting its confirmation. */
  readonly confirming: boolean;
}

/**
 * The editor before the reader touched it.
 *
 * @returns no pick and nothing to confirm
 */
export function initialModeEditorState(): ModeEditorState {
  return { choice: null, confirming: false };
}

/**
 * Whether only the engine's own `unlocked` permits offering the editor.
 *
 * @param lock the lock the host read
 * @returns whether a control may be drawn at all
 */
export function modeEditorOffered(lock: SessionModeLock): boolean {
  return lock === "unlocked";
}

/**
 * Whether picking this tier owes a confirmation before it is sent.
 *
 * @param choice the tier the reader picked
 * @returns whether the second step is required
 */
export function needsConfirmation(choice: PermissionModeChoice): boolean {
  return choice === ALLOW_ALL_PERMISSION_MODE;
}

/**
 * Take one pick.
 *
 * The allow-everything tier arms its own confirmation here, so the second step is
 * asked on every pick rather than remembered from an earlier one.
 *
 * @param choice the tier the reader picked
 * @returns the state after the pick
 */
export function chooseMode(choice: PermissionModeChoice): ModeEditorState {
  return { choice, confirming: needsConfirmation(choice) };
}

/**
 * The tier an explicit apply would send, or `null` when nothing may be sent.
 *
 * `null` covers every reason the editor has no write to make: nothing picked, the
 * pick is already the confirmed tier, a confirmation is still open, or a write is
 * already travelling. The body treats all of them the same way - the control is
 * disabled - because they all mean "this click must not produce a request".
 *
 * @param state the editor's state
 * @param confirmed the tier the last confirmed reading named
 * @param busy whether a write is travelling
 * @returns the tier to write, or `null`
 */
export function applyableMode(
  state: ModeEditorState,
  confirmed: string | null,
  busy: boolean,
): PermissionModeChoice | null {
  if (busy || state.choice === null || state.confirming) return null;
  if (state.choice === confirmed) return null;

  return state.choice;
}

/**
 * The tier the confirmation would send, or `null` when none is open.
 *
 * @param state the editor's state
 * @param busy whether a write is travelling
 * @returns the tier to write, or `null`
 */
export function confirmableMode(
  state: ModeEditorState,
  busy: boolean,
): PermissionModeChoice | null {
  if (busy || !state.confirming || state.choice === null) return null;

  return state.choice;
}

/**
 * Back out of the pick, confirmed or not.
 *
 * Leaving a confirmation is never a write, so this answers to the tier the
 * session is actually on.
 *
 * @returns the state before any pick
 */
export function cancelMode(): ModeEditorState {
  return initialModeEditorState();
}
