/**
 * What a local command does once the grammar has accepted it.
 *
 * Why this is its own module
 *   The live half owns the conversation: the draft, the arriving turn, the
 *   reader's place. A command that opens a page, or a compaction the host owns,
 *   is a different concern with a different failure mode -- nothing is sent, so
 *   the interesting question is what the reader sees *instead*. Read here, the
 *   pair can be followed without the transport; read in the hook, it competed
 *   with the send path for the same twenty lines.
 *
 * Why the menu copy lives beside it
 *   A command and the sentence that describes it are added together. A page that
 *   kept its own map described the rows it remembered and stayed silent about
 *   the rest, which is a drift nobody notices until a menu row has no subtitle.
 */

import { useMemo } from "react";

import { useT } from "../../i18n/index.js";
import {
  pageTargetOf,
  type CommandName,
  type LocalCommandAction,
} from "../conversation-commands.js";

/** What one local action needs from the page it was typed into. */
export interface LocalActionSeams {
  /** The conversation the reader typed it into, or `null` before one exists. */
  readonly conversationId: string | null;
  /** The page's own `openPage`; absent when the host has not wired one. */
  readonly openPage?: (pageId: string, params?: Record<string, unknown>) => void;
  /** Ask the host for a compaction; absent when that entry is not wired. */
  readonly onCompaction?: () => void;
  /** Empty the box the command was typed into. */
  readonly clearDraft: () => void;
  /** Open the command list the menu shares. */
  readonly openCommandMenu: () => void;
}

/**
 * Run one accepted local action.
 *
 * Nothing here sends: a local action either moves the page or opens a panel, so
 * a reader who typed a command never says something they did not mean. A branch
 * whose host verb is missing does nothing at all rather than refusing -- the
 * draft stays exactly where the reader left it, and no line appears to explain a
 * command that was never a request.
 *
 * @param action the local action a matched row carries
 * @param seams the page verbs and the one conversation it knows
 */
export function runLocalAction(action: LocalCommandAction, seams: LocalActionSeams): void {
  if (action === "command-list") {
    seams.clearDraft();
    seams.openCommandMenu();

    return;
  }

  if (action === "compaction") {
    if (seams.onCompaction === undefined || seams.conversationId === null) return;

    seams.onCompaction();
    seams.clearDraft();

    return;
  }

  const target = pageTargetOf(action);

  if (target === null || seams.openPage === undefined) return;

  seams.openPage(target.pageId, destinationParams(target.section, seams.conversationId));
  seams.clearDraft();
}

/**
 * The params a reading command hands the page it opens.
 *
 * The page contract's own channel: `openPage` takes a params record, the frame
 * persists it, and the page reads it back as `props.params`. The conversation id
 * binds the tab to the conversation the reader asked from; the section names the
 * part of the page to put in view and is absent for the page's ordinary first
 * view.
 *
 * @param section the section to put in view, or `null` for the default view
 * @param conversationId the conversation the reader asked from, or `null`
 * @returns the params record, possibly empty
 */
function destinationParams(
  section: string | null,
  conversationId: string | null,
): Record<string, unknown> {
  const params: Record<string, unknown> = {};

  if (conversationId !== null) params.conversationId = conversationId;
  if (section !== null) params.section = section;

  return params;
}

/**
 * The command menu's copy for the rows this build offers.
 *
 * Returned as the map the composer takes, so a row added to the table arrives
 * with its description instead of waiting for a second list to catch up. Stable
 * per locale, because the translator is.
 *
 * @returns one sentence per command, in the reader's language
 */
export function useCommandDescriptions(): Partial<Record<CommandName, string>> {
  const t = useT();

  return useMemo(
    () => ({
      compact: t("page.composer.slashCompactDesc"),
      context: t("page.composer.slashContextDesc"),
      help: t("page.composer.slashHelpDesc"),
      reload: t("page.composer.slashReloadDesc"),
      usage: t("page.composer.slashUsageDesc"),
    }),
    [t],
  );
}
