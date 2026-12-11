/**
 * Asking before one search result opens into another agent's conversation.
 *
 * ## Why a result needs a question at all
 *
 * A result row can belong to an agent other than the one this pane is bound to:
 * a reader-confirmed set covers several agents, and opening a row shows that
 * agent's conversation in a pane that was showing another's. That is the same
 * kind of act a widening is -- crossing agents -- so it asks in the same way: the
 * sentence names both agents and the row, and a dismissal opens nothing rather
 * than falling back to the pane's own agent.
 *
 * ## Why the question is a port
 *
 * The shell that owns the window draws the dialog; this module only states the
 * sentence and reads the answer. A test passes a fake, production passes the
 * native dialog, and a dialog that cannot be shown reads as a dismissal: an
 * unanswerable host must never be read as consent.
 *
 * ## Why the re-check belongs to the caller
 *
 * The confirmation can outlive the facts it was asked under -- the pane, the
 * engine or the applied scope may move while the dialog is up. Re-asking the
 * whole scope question is the caller's job, because only the caller holds the
 * settled facts; this module answers one sentence and one refusal mapping.
 */

import { dialog } from "electron";

import {
  searchHitConfirmationText,
  type SearchHitTarget,
  type SearchHitVerdict,
} from "./search-scope.js";

/** The app-modal title for opening a result that belongs to another agent. */
const OPEN_DIALOG_TITLE = "Open result";

/** The open confirmation's apply button; a dismissal is the cancel button. */
const OPEN_APPLY_LABEL = "Open message";

/** The dialog's cancel label, first in the button array. */
const OPEN_CANCEL_LABEL = "Cancel";

/** The refusal for a cross-agent open the reader dismissed. */
export const OPEN_CANCELLED_TEXT =
  "Opening another agent's message was cancelled, so nothing was opened.";

/** How one host asks a yes/no question about an open. */
export type OpenConfirmationPort = (text: string) => Promise<boolean>;

/**
 * Ask before opening a result that belongs to another agent.
 *
 * @param confirm the host's dialog port
 * @param target the row to open
 * @param boundAgentId the agent this pane is bound to
 * @returns whether the reader pressed open; a throwing dialog reads as no
 */
export async function askOpenConfirmation(
  confirm: OpenConfirmationPort,
  target: SearchHitTarget,
  boundAgentId: string,
): Promise<boolean> {
  try {
    return (await confirm(searchHitConfirmationText(target, boundAgentId))) === true;
  } catch {
    return false;
  }
}

/**
 * Map one failed open re-check to the frame's refusal.
 *
 * @param verdict the failed re-check
 * @returns the answer the page reads
 */
export function openRefusalOf(verdict: Extract<SearchHitVerdict, { readonly ok: false }>): unknown {
  return {
    ok: false,
    code:
      verdict.reason === "unreadable"
        ? "invalid-request"
        : verdict.reason === "out-of-scope"
          ? "refused"
          : "stale",
    message: verdict.message,
  };
}

/**
 * Ask the reader to confirm one cross-agent open in a native dialog.
 *
 * A dialog that throws, or a dismissal, answers `false`: an unanswerable host
 * must never read as consent, because opening means showing another agent's
 * conversation in this pane.
 *
 * @param text the sentence naming the result and its owning agent
 * @returns whether the reader pressed open
 */
export async function confirmOpenWithNativeDialog(text: string): Promise<boolean> {
  try {
    const { response } = await dialog.showMessageBox({
      type: "question",
      title: OPEN_DIALOG_TITLE,
      message: text,
      buttons: [OPEN_CANCEL_LABEL, OPEN_APPLY_LABEL],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });

    return response === 1;
  } catch {
    return false;
  }
}
