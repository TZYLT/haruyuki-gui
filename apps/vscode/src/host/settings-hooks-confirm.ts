/**
 * The editor's consent question before a hook layer is stored.
 *
 * ## Why the host owns this and the page does not
 *
 * A stored hook is an instruction the engine may run later, so whether it is
 * acceptable is a decision only the host user can make. The page's hooks section
 * asks its host before it saves, and this module is the host side of that ask: a
 * native modal, a boolean answer, and nothing stored by the modal itself.
 *
 * ## Why this is its own module
 *
 * The settings link is at the source-file size limit and must stay importable by
 * tests that have no `vscode` module. This module keeps the question, its
 * sentences and the lazy editor import together, and the link keeps one call.
 *
 * ## What a refusal is
 *
 * Declining, dismissing the modal, a loader that cannot find the editor module
 * and a question that throws are all the same answer: no consent. Only the
 * affirmative label stores anything, and the request it describes carries no
 * path and no hook body.
 */

import {
  HOOKS_CONFIRM_SETTINGS_ACTION,
  type SettingsActionName,
} from "../shared/settings-panel.js";

/** The editor module's name, kept in one constant so a test never resolves it. */
const VSCODE_MODULE = "vscode";

/** The affirmative label of the confirmation; the only answer that saves. */
const HOOKS_SAVE_LABEL = "Save Hooks";

/** The three hook layers a confirmation may name. */
const HOOKS_CONFIRM_LAYERS: ReadonlySet<string> = new Set(["user", "project", "project-local"]);

/**
 * One hook layer the host is asked to confirm before it is stored.
 *
 * The numbers are the page's own change summary: they describe what the save
 * would do, not what the engine did. Nothing here names a path or a hook body.
 */
export interface SettingsHooksConfirmation {
  readonly layer: "user" | "project" | "project-local";
  /** Matcher entries the stored layer does not have. */
  readonly added: number;
  /** Matcher entries the draft removes. */
  readonly removed: number;
  /** Whether the layer-wide `disabled` flag flips. */
  readonly disabledChanged: boolean;
}

/** One answer to the consent question: a modal, or a test seam. */
export type HooksSaveConfirmer = (request: SettingsHooksConfirmation) => Promise<boolean>;

/** What the link does with one consent request. */
export type HooksConfirmationAnswer =
  | { readonly kind: "unowned" }
  | { readonly kind: "malformed" }
  | { readonly kind: "answered"; readonly approved: boolean };

/**
 * Read one confirmation request out of the page's parameters.
 *
 * @param params the unread action parameters
 * @returns the request, or `null` when it is not one this host can ask about
 */
export function readHooksConfirmation(params: unknown): SettingsHooksConfirmation | null {
  const record =
    typeof params === "object" && params !== null ? (params as Record<string, unknown>) : null;

  if (record === null) return null;

  const layer = record["layer"];
  const changes =
    typeof record["changes"] === "object" && record["changes"] !== null
      ? (record["changes"] as Record<string, unknown>)
      : null;

  if (changes === null) return null;

  const added = changes["added"];
  const removed = changes["removed"];
  const disabledChanged = changes["disabledChanged"];

  if (typeof layer !== "string" || !HOOKS_CONFIRM_LAYERS.has(layer)) return null;
  if (!Number.isSafeInteger(added) || (added as number) < 0) return null;
  if (!Number.isSafeInteger(removed) || (removed as number) < 0) return null;
  if (typeof disabledChanged !== "boolean") return null;

  return {
    layer: layer as SettingsHooksConfirmation["layer"],
    added: added as number,
    removed: removed as number,
    disabledChanged,
  };
}

/**
 * The sentence under the confirmation's question.
 *
 * @param request what the save would change
 * @returns one sentence naming the counts and what a stored hook means
 */
export function hooksConfirmationDetail(request: SettingsHooksConfirmation): string {
  const parts = [
    `${String(request.added)} added`,
    `${String(request.removed)} removed`,
    request.disabledChanged ? "the layer switch flips" : "the layer switch stays",
  ];

  return `${parts.join(", ")}. A stored hook is an instruction the engine may run later; saving stores configuration and runs nothing.`;
}

/**
 * The default confirmation, over the editor's own modal.
 *
 * The import is lazy so the settings link stays importable by tests with no
 * `vscode` module. A loader failure is a refusal, never an assumption of
 * consent: nothing is stored unless the reader answered the affirmative label.
 *
 * @param request what the save would change
 * @returns whether the reader accepted it
 */
async function nativeHooksConfirmation(request: SettingsHooksConfirmation): Promise<boolean> {
  try {
    const loaded = (await import(/* @vite-ignore */ VSCODE_MODULE)) as typeof import("vscode") & {
      readonly default?: typeof import("vscode");
    };
    const vscode = loaded.default ?? loaded;

    const answer = await vscode.window.showWarningMessage(
      `Save the ${request.layer} hooks layer?`,
      { modal: true, detail: hooksConfirmationDetail(request) },
      HOOKS_SAVE_LABEL,
    );

    return answer === HOOKS_SAVE_LABEL;
  } catch {
    return false;
  }
}

/**
 * Answer one page action when it is the hooks consent question.
 *
 * @param action the closed wire name
 * @param params the action's unread parameters
 * @param confirm the injected confirmer, or `undefined` for the editor's modal
 * @returns whether this module owned the action, and the answer when it did
 */
export async function answerHooksConfirmation(
  action: SettingsActionName,
  params: unknown,
  confirm: HooksSaveConfirmer | undefined,
): Promise<HooksConfirmationAnswer> {
  if (action !== HOOKS_CONFIRM_SETTINGS_ACTION) return { kind: "unowned" };

  const request = readHooksConfirmation(params);

  if (request === null) return { kind: "malformed" };

  let approved = false;

  try {
    approved = await (confirm ?? nativeHooksConfirmation)(request);
  } catch {
    // A consent prompt that throws is not consent.
    approved = false;
  }

  return { kind: "answered", approved };
}
