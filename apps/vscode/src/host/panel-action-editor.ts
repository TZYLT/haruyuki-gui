/**
 * The editor surfaces the controller's panel actions reach.
 *
 * Why this is its own module
 *   The controller deliberately imports no editor API, so the dialogs it needs are
 *   bound once by the entry and handed to it. That binding had grown into a
 *   hundred-line object inside the activation file, which is the file every new
 *   command also grows; a separate module keeps the editor's own surfaces together
 *   and lets the activation file stay a composition root rather than a drawer of
 *   dialogs.
 *
 * What lives here
 *   Only the editor surfaces: the two folder pickers, the settings page's command,
 *   opening a folder, and the two modal confirmations. The log and the settings
 *   page are reachable without a dialog and are not this module's business.
 *
 * What a confirmation promises
 *   A modal question, not a notification: dismissing it must not be possible by
 *   clicking elsewhere, and the affirmative label is the only yes. A `false` answer
 *   is a refusal, never an error, and no action may proceed without a `true`.
 */

import * as vscode from "vscode";

import { isNativeSettingKey } from "../shared/settings-panel.js";
import type { ControllerEditor } from "./controller-contract.js";

/** The sentence a home switch shows under its question. */
const HOME_SWITCH_DETAIL =
  "The engine will restart in this directory. Sessions and settings from the current home will no longer be shown until you switch back.";

/** The label that is the only affirmative answer to a home switch. */
const HOME_SWITCH_LABEL = "Use This Home";

/** The label that is the only affirmative answer to opening a search result. */
const SEARCH_HIT_LABEL = "Open";

/** The label that is the only affirmative answer to widening one search. */
const SEARCH_SCOPE_LABEL = "Search Every Agent";

/**
 * The editor surfaces one controller is handed.
 *
 * @returns the editor port the controller's options carry
 */
export function createPanelActionEditor(): ControllerEditor {
  return {
    async pickEngineDirectory(): Promise<string | undefined> {
      const picked = await vscode.window.showOpenDialog({
        canSelectFiles: false,
        canSelectFolders: true,
        canSelectMany: false,
        // No `openLabel`: the editor's own label is already in the user's language,
        // and a literal here would be the one English word in a translated dialog.
        // The setting's description says which directory this is for.
      });

      return picked?.[0]?.fsPath;
    },

    openSettings(): void {
      void vscode.commands.executeCommand("workbench.action.openSettings", "haruyuki.enginePath");
    },

    openNativeSetting(key): void {
      // The closed union already limits this to the two static settings this page
      // owns; the runtime check is the entry's own, because the command string is
      // built here and must never accept an arbitrary key from a document.
      if (!isNativeSettingKey(key)) return;

      void vscode.commands.executeCommand("workbench.action.openSettings", `haruyuki.${key}`);
    },

    openFolder(): void {
      // The editor's own command, so the folder opened is the one the workspace
      // then reports and the run that follows reads it back from there.
      void vscode.commands.executeCommand("vscode.openFolder");
    },

    async pickHomeDirectory(): Promise<string | undefined> {
      const picked = await vscode.window.showOpenDialog({
        canSelectFiles: false,
        canSelectFolders: true,
        canSelectMany: false,
      });

      return picked?.[0]?.fsPath;
    },

    async confirmHome(home: string): Promise<boolean> {
      const answer = await vscode.window.showWarningMessage(
        `Use ${home} as the Haruyuki engine home?`,
        { modal: true, detail: HOME_SWITCH_DETAIL },
        HOME_SWITCH_LABEL,
      );

      return answer === HOME_SWITCH_LABEL;
    },

    async confirmSearchHit(text: string): Promise<boolean> {
      // The text already names the target agent, conversation and message; this
      // surface only shows the question and reports which label was chosen.
      const answer = await vscode.window.showWarningMessage(
        text,
        { modal: true },
        SEARCH_HIT_LABEL,
      );

      return answer === SEARCH_HIT_LABEL;
    },

    async confirmSearchScope(text: string): Promise<boolean> {
      // The text already names every agent the widened scope would cover; this
      // surface shows it and reports which label was chosen.
      const answer = await vscode.window.showWarningMessage(
        text,
        { modal: true },
        SEARCH_SCOPE_LABEL,
      );

      return answer === SEARCH_SCOPE_LABEL;
    },
  };
}
