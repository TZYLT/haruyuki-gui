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
  checkContextLimit,
  pageTargetOf,
  parseContextLimitArgs,
  type CommandName,
  type ContextLimitRefusal,
  type LocalCommandAction,
} from "../conversation-commands.js";

/**
 * A context-window change, as the host receives it.
 *
 * `reset` separates "the model's own default" from "a number the reader typed",
 * because the receipt for the two is different and a host that could not tell
 * would report a window the reader never named. `override` says the reader lifted
 * the floor themselves, which the receipt states too.
 */
export interface ContextLimitChange {
  readonly tokens: number;
  readonly reset: boolean;
  readonly override: boolean;
}

/**
 * The context-window write, when the host has one.
 *
 * The model's default window is the host's fact, not the page's: a page has never
 * seen a model catalogue, a listing or an agent record. Absent, the reset and the
 * ceiling are both refused instead of guessed -- a reset to a window nobody can
 * name is a write the reader did not ask for.
 *
 * `apply` owns the engine call *and* the store writeback. That pairing is the
 * whole contract: a host that told the engine and left the store with the old
 * figure would leave the context page dividing by a ceiling the conversation no
 * longer has, which is the one inconsistency a reader notices immediately.
 */
export interface ContextLimitSeam {
  readonly defaultWindow?: number;
  readonly apply: (change: ContextLimitChange) => void;
}

/** The pending-prefix report, when this build can read one at all. */
export interface ContextPendingSeam {
  readonly report: () => void;
}

/** What one local action did, so a caller can say something instead of guessing. */
export type LocalActionOutcome =
  | { readonly kind: "done" }
  | { readonly kind: "none" }
  | {
      readonly kind: "unsupported";
      readonly reason: "context-limit-unwired" | "context-pending-unavailable";
    }
  | {
      readonly kind: "context-limit-applied";
      readonly tokens: number;
      readonly reset: boolean;
      readonly override: boolean;
    }
  | { readonly kind: "context-limit-refused"; readonly refusal: ContextLimitRefusal }
  | { readonly kind: "context-pending-requested" };

/** What one local action needs from the page it was typed into. */
export interface LocalActionSeams {
  /** The conversation the reader typed it into, or `null` before one exists. */
  readonly conversationId: string | null;
  /** The page's own `openPage`; absent when the host has not wired one. */
  readonly openPage?: (pageId: string, params?: Record<string, unknown>) => void;
  /** Ask the host for a compaction; absent when that entry is not wired. */
  readonly onCompaction?: () => void;
  /**
   * The words after the command name, as the reader typed them.
   *
   * Absent when the host's command path knows only the action and not the line.
   * A missing argument list and a deliberately empty one are different requests --
   * the second is a reset -- so the context commands answer "not available here"
   * rather than reading silence as a reset.
   */
  readonly commandWords?: readonly string[];
  /** The context-window write; absent until the host has a settings route for it. */
  readonly contextLimit?: ContextLimitSeam;
  /** The pending-prefix reader; absent because no engine capability offers one. */
  readonly contextPending?: ContextPendingSeam;
  /** Empty the box the command was typed into. */
  readonly clearDraft: () => void;
  /** Open the command list the menu shares. */
  readonly openCommandMenu: () => void;
}

/**
 * Run one accepted local action.
 *
 * Nothing here sends: a local action either moves the page, applies a setting the
 * host was wired for, or opens a panel, so a reader who typed a command never
 * says something they did not mean. A branch whose host verb is missing does
 * nothing at all rather than refusing -- the draft stays exactly where the reader
 * left it, and no line appears to explain a command that was never a request.
 *
 * The two context commands are the exception, and they are why this returns an
 * outcome: a window the reader asked to change is not a page they can see open,
 * so silence would be indistinguishable from success. Each one answers with what
 * it did, and a caller that cannot draw the sentence yet draws nothing -- which
 * is a missing display, not a claim that the change happened.
 *
 * @param action the local action a matched row carries
 * @param seams the page verbs and the one conversation it knows
 * @returns what the action did, for a caller that wants to say so
 */
export function runLocalAction(
  action: LocalCommandAction,
  seams: LocalActionSeams,
): LocalActionOutcome {
  if (action === "command-list") {
    seams.clearDraft();
    seams.openCommandMenu();

    return { kind: "done" };
  }

  if (action === "compaction") {
    if (seams.onCompaction === undefined || seams.conversationId === null) return { kind: "none" };

    seams.onCompaction();
    seams.clearDraft();

    return { kind: "done" };
  }

  if (action === "context-limit") return applyContextLimit(seams);
  if (action === "context-pending") return requestContextPending(seams);

  const target = pageTargetOf(action);

  if (target === null || seams.openPage === undefined) return { kind: "none" };

  seams.openPage(target.pageId, destinationParams(target.section, seams.conversationId));
  seams.clearDraft();

  return { kind: "done" };
}

/**
 * Apply one `/context-limit` request, or say why it was not applied.
 *
 * The policy is the table's, not this module's: the words are read and the floor
 * and the model ceiling are checked by `checkContextLimit`, so the refusal a
 * reader sees here is the same one the engine's own interface would give.
 *
 * A refusal leaves the draft alone. The reason names something the reader can
 * change -- the number, the flag, or the model -- and clearing the line would
 * make them retype it to fix a typo the sentence just quoted back.
 *
 * @param seams the page verbs, the words, and the host's write
 * @returns the change that was applied, or the reason none was
 */
function applyContextLimit(seams: LocalActionSeams): LocalActionOutcome {
  const words = seams.commandWords;
  const seam = seams.contextLimit;

  // Two different absences, one answer: without the words there is no request to
  // judge, and without a write there is nowhere to put one. Neither is a reset.
  if (words === undefined || seam === undefined) {
    return { kind: "unsupported", reason: "context-limit-unwired" };
  }

  const facts: { defaultWindow?: number } = {};

  if (seam.defaultWindow !== undefined) facts.defaultWindow = seam.defaultWindow;

  const verdict = checkContextLimit(parseContextLimitArgs(words), facts);

  if (verdict.kind === "refused") {
    return { kind: "context-limit-refused", refusal: verdict.refusal };
  }

  seam.apply({ tokens: verdict.tokens, reset: verdict.reset, override: verdict.override });
  seams.clearDraft();

  return {
    kind: "context-limit-applied",
    tokens: verdict.tokens,
    reset: verdict.reset,
    override: verdict.override,
  };
}

/**
 * Ask for the pending-prefix report, or say this build cannot produce one.
 *
 * The honest answer is the code `context-pending-unavailable`, not an empty
 * report: no engine capability describes "what prefix changes are registered but
 * not applied", so a list this page made up would be a claim about the frozen
 * prefix that nothing checked. `conversation.recompile` is the only related
 * capability the engine publishes, and it *applies* those changes -- it answers
 * nothing about what is waiting, which is why it is not used to fake a report.
 *
 * @param seams the page verbs and the reader, when this build has one
 * @returns the request that was made, or the reason none could be
 */
function requestContextPending(seams: LocalActionSeams): LocalActionOutcome {
  const seam = seams.contextPending;

  if (seam === undefined) {
    return { kind: "unsupported", reason: "context-pending-unavailable" };
  }

  seam.report();
  seams.clearDraft();

  return { kind: "context-pending-requested" };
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
      // The two context commands are in the table and therefore in the menu, and
      // their sentences wait on their own catalogue keys. The map is partial for
      // exactly this case: a row with no sentence is drawn with none, rather than
      // borrowing the sentence of the page it is not.
    }),
    [t],
  );
}
