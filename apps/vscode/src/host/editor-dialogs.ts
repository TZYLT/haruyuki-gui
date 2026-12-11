/**
 * The modal questions and one picker this shell owns.
 *
 * A dispatcher ships a structural request; the sentence a reader sees is the
 * editor's, because it is the editor's window, its buttons and its language. The
 * functions here turn one request into one modal and read the answer back as a
 * boolean or a value, so every caller treats "the reader said no" and "the reader
 * dismissed the modal" the same way: nothing is sent.
 *
 * They hold no state and start nothing -- one call in, one answer out -- so the
 * entry can stay a composition root instead of carrying four dialog bodies.
 */

import * as vscode from "vscode";

import type { AgentPersonalityPreset, BackgroundProcessStopConfirmation } from "@haruyuki/core";

import type { AgentCommandConfirmation } from "./agent-command-dispatch.js";
import type { MaintenanceCommandConfirmation } from "./maintenance-command-dispatch.js";
import {
  maintenanceRecompileQuestion,
  maintenanceStopQuestion,
} from "./maintenance-command-wiring.js";

/**
 * Ask the reader to confirm one agent write in a modal dialog.
 *
 * The dispatcher ships the structural request and the shell owns the sentence,
 * exactly as it does for the home confirmation. Only the affirmative button
 * answers `true`; dismissing the modal is a cancel.
 *
 * @param request what the reader is being asked to approve
 * @returns whether the reader confirmed
 */
export async function confirmAgentCommand(request: AgentCommandConfirmation): Promise<boolean> {
  const prompt =
    request.kind === "profile-save"
      ? "Save this agent as a profile?"
      : "Rewrite this agent's personality?";

  const detail =
    request.kind === "profile-save"
      ? `The agent will be renamed to "${request.name}" and pinned.`
      : `The agent's memory repository will be rewritten with the "${request.preset}" preset.`;

  const answer = await vscode.window.showWarningMessage(prompt, { modal: true, detail }, "Apply");

  return answer === "Apply";
}

/**
 * Ask the reader to approve one recompile in a modal dialog.
 *
 * The structural request is the dispatcher's; the sentence is this shell's,
 * built by {@link maintenanceRecompileQuestion} so the target, the cost and the
 * two buttons are stated once. Only the accept label answers `true`; dismissing
 * the modal is a cancel, and the dispatcher sends nothing on a cancel.
 *
 * @param request what the reader is being asked to approve
 * @returns whether the reader confirmed
 */
export async function confirmMaintenanceRecompile(
  request: MaintenanceCommandConfirmation,
): Promise<boolean> {
  const question = maintenanceRecompileQuestion(request);
  const answer = await vscode.window.showWarningMessage(
    question.message,
    { modal: true, detail: question.detail },
    question.accept,
  );

  return answer === question.accept;
}

/**
 * Ask the reader before one background process is stopped.
 *
 * The row is the engine's own last statement, and the sentence names the process
 * and what stopping it ends. The dispatcher sends nothing when the reader
 * cancels, so a dismissal is a zero-signal answer rather than a retry.
 *
 * @param request the process the maintenance route is about to stop
 * @returns whether the reader confirmed
 */
export async function confirmMaintenanceStop(
  request: BackgroundProcessStopConfirmation,
): Promise<boolean> {
  const question = maintenanceStopQuestion(request);
  const answer = await vscode.window.showWarningMessage(
    question.message,
    { modal: true, detail: question.detail },
    question.accept,
  );

  return answer === question.accept;
}

/**
 * Offer the personality presets in the editor's own picker.
 *
 * The label is the preset the engine names, so the reader picks the value that
 * is sent rather than a translation of it. Dismissing the picker is `undefined`.
 *
 * @param presets the presets the engine offers
 * @returns the picked preset, or `undefined` when the reader cancelled
 */
export async function pickAgentPreset(
  presets: readonly AgentPersonalityPreset[],
): Promise<AgentPersonalityPreset | undefined> {
  const items = presets.map((preset) => ({ label: preset, preset }));
  const picked = await vscode.window.showQuickPick(items, {
    placeHolder: "Choose an agent personality preset",
  });

  return picked?.preset;
}
