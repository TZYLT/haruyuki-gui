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
import {
  createHomeTakeoverFlow,
  type HomeTakeoverChoice,
  type HomeTakeoverConfirmation,
  type HomeTakeoverEvent,
  type HomeTakeoverFlow,
  type HomeTakeoverPrompt,
  type HomeTakeoverTranslate,
  type StaleRecoveryNotice,
} from "./takeover-home.js";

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

/**
 * Ask what to do about a home another window holds.
 *
 * The facts and the consequence are in the prompt the takeover module built, so
 * this function only shows them and reads the answer back. A claim no process may
 * be stopped for does not offer the takeover button at all: a disabled button is
 * not a thing a modal warning can show, so withholding the answer is how the
 * refusal is expressed there, and the reason is already in the detail text.
 *
 * Dismissing the modal is a cancel: nothing is sent and nothing is stopped.
 *
 * @param prompt the conflict question and its resolved labels
 * @returns the answer, mapped to the takeover vocabulary
 */
export async function askHomeTakeover(prompt: HomeTakeoverPrompt): Promise<HomeTakeoverChoice> {
  const items = prompt.takeOverEnabled
    ? [prompt.buttons.takeOver, prompt.buttons.choose, prompt.buttons.cancel]
    : [prompt.buttons.choose, prompt.buttons.cancel];

  const answer = await vscode.window.showWarningMessage(
    prompt.title,
    { modal: true, detail: prompt.detail },
    ...items,
  );

  if (prompt.takeOverEnabled && answer === prompt.buttons.takeOver) return "take-over";
  if (answer === prompt.buttons.choose) return "choose-directory";

  return "cancel";
}

/**
 * Ask a second time before one engine is stopped.
 *
 * The takeover module asks this only after the conflict question was answered
 * with "take over", and the question names the process about to be stopped. Only
 * the accept label answers `true`; dismissing the modal is a cancel.
 *
 * @param confirmation the process and the consequence
 * @returns whether the reader confirmed
 */
export async function confirmHomeTakeover(
  confirmation: HomeTakeoverConfirmation,
): Promise<boolean> {
  const answer = await vscode.window.showWarningMessage(
    confirmation.title,
    { modal: true, detail: confirmation.detail },
    confirmation.accept,
    confirmation.cancel,
  );

  return answer === confirmation.accept;
}

/** What the takeover flow needs from the entry that owns the surfaces. */
export interface EditorHomeTakeoverOptions {
  /** Show one stale-recovery notice. */
  readonly notify: (notice: StaleRecoveryNotice) => void;
  /** Restart the engine after the home is free. */
  readonly afterTakeOver: (event: HomeTakeoverEvent) => void | Promise<void>;
  /** Structured diagnostics; never user-facing. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
  /** Resolved copy; absent means the module's English defaults. */
  readonly translate?: HomeTakeoverTranslate;
}

/** The catalogue's raw message map for one locale. */
type MessageTable = Readonly<Record<string, string | undefined>>;

/**
 * Resolve the takeover module's copy from the catalogue's raw sentences.
 *
 * The module declares its own closed key set and its English defaults, exactly
 * as the desktop shell's takeover page does, and accepts one override per key.
 * A host with a locale translates by projecting the raw table here: a key the
 * catalogue carries is used, and a key it does not carry falls back to the
 * module's English default rather than to a half-translated dialog. The raw
 * template is handed over rather than a formatted sentence because the module
 * owns the one placeholder it fills (`{enginePid}`).
 *
 * @param input the resolved locale's table and the English one
 * @returns a translator over the module's keys
 */
export function createCatalogueTakeoverTranslate(input: {
  readonly locale: MessageTable;
  readonly fallback: MessageTable;
}): HomeTakeoverTranslate {
  return (key) => input.locale[key] ?? input.fallback[key];
}

/**
 * Build the takeover flow over this editor's modals.
 *
 * The question and the confirmation are the two functions above; the claim read
 * and the evidence-gated stop are the core primitives the flow already defaults
 * to. The entry only has to say where the notice goes and what to do after the
 * home is free.
 *
 * @param options notice sink, restart callback, diagnostics and copy
 * @returns the flow the home cursor takes as its takeover port
 */
export function createEditorHomeTakeoverFlow(options: EditorHomeTakeoverOptions): HomeTakeoverFlow {
  return createHomeTakeoverFlow({
    ask: askHomeTakeover,
    confirm: confirmHomeTakeover,
    notify: options.notify,
    afterTakeOver: options.afterTakeOver,
    ...(options.log === undefined ? {} : { log: options.log }),
    ...(options.translate === undefined ? {} : { translate: options.translate }),
  });
}
