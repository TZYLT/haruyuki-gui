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
  /** Ask the host for the conversation this page shows. */
  readonly ask: () => Promise<ContextPendingAnswer>;
}

/**
 * One answer to "what prefix changes are registered but not applied".
 *
 * Three arms, and only the third carries facts. `refused` is the engine answering
 * `success: false` (a backend without a frozen prefix, an unknown conversation,
 * an unreadable store); `no-answer` is a question nobody answered (a timeout, a
 * dropped frame, a command reply with no report, a thrown call). Neither is an
 * empty list: a port that turned either into "nothing pending" would claim the
 * prefix is clean when nobody looked.
 */
export type ContextPendingAnswer =
  | { readonly kind: "refused"; readonly reason: string; readonly unsupported: boolean }
  | { readonly kind: "no-answer"; readonly reason: string }
  | { readonly kind: "report"; readonly report: ContextPendingFacts };

/**
 * The part of the engine's report this page reads.
 *
 * Four flags, because "empty" means more than one thing:
 *
 * - `hasSnapshot: false` is "this conversation has no frozen prefix yet", not
 *   "nothing is waiting": there is nothing registered to wait on.
 * - `memoryReachable: false` is the report's own admission that the memory half
 *   could not be read, so the delta is unknown rather than empty.
 * - `memoryReachable` absent means memfs is off, so memory takes no part in the
 *   comparison and the report cannot be read as "the memory matched".
 * - `dirty` is the uncommitted memory working tree. It is deliberately *not* part
 *   of `hasPending` (a working-tree edit is not registered until it is
 *   committed), so it never turns an empty report into a pending one -- but a
 *   renderer that says "nothing to apply" must add the uncommitted sentence.
 *
 * `tools` is carried because `hasPending` can be true while `added` and
 * `removed` are both empty: a declaration can change without any name changing.
 * A renderer that drew only the two lists would draw "nothing changed" over a
 * changed tool set.
 */
export interface ContextPendingFacts {
  /** Whether this conversation has a frozen prefix to compare against at all. */
  readonly hasSnapshot: boolean;
  /** Whether any registered change is waiting to be applied. */
  readonly hasPending: boolean;
  /** Whether the memory delta could be read; `false` means unknown, not empty. */
  readonly memoryReachable?: boolean;
  /** Uncommitted memory working-tree changes; never counted in `hasPending`. */
  readonly dirty: boolean;
  /** The tool-declaration half, names included, so an empty pair is not a lie. */
  readonly tools: {
    /** Whether the live declaration set differs from the frozen one. */
    readonly changed: boolean;
    /** Names only in the live set. */
    readonly added: readonly string[];
    /** Names only in the frozen set. */
    readonly removed: readonly string[];
  };
}

/**
 * Why no usable answer came back.
 *
 * `unsupported` is reserved for the engine saying so in its own words (the
 * `not_supported:` convention, or the transport's "this engine does not
 * implement that capability" code). A timeout is `no-answer`: calling it
 * unsupported would state something nobody measured.
 */
export type ContextPendingUnavailable =
  | { readonly kind: "unsupported"; readonly reason: string }
  | { readonly kind: "refused"; readonly reason: string }
  | { readonly kind: "no-answer"; readonly reason: string }
  | { readonly kind: "unknown"; readonly reason: string };

/**
 * What one pending question produced.
 *
 * Four answers, not two. The engine's own interface draws the same line: a
 * conversation with no frozen prefix, a conversation whose prefix matches, and a
 * conversation nobody could look at are three different things to say.
 *
 * `context-pending-none` is the only arm that may be worded as "no registered
 * change", and only with `dirty === false`. Even then the sentence has to be
 * hedged ("as of the last observed report"), because the engine's own memory read
 * swallows a `git` failure into an empty delta with `reachable: true` -- an empty
 * list is not proof that the two revisions matched.
 */
export type ContextPendingOutcome =
  | { readonly kind: "context-pending-found"; readonly facts: ContextPendingFacts }
  | { readonly kind: "context-pending-none"; readonly facts: ContextPendingFacts }
  | { readonly kind: "context-pending-no-snapshot"; readonly facts: ContextPendingFacts }
  | { readonly kind: "context-pending-unavailable"; readonly refusal: ContextPendingUnavailable };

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
  | {
      readonly kind: "context-pending-requested";
      /** The answer, once the host has asked the engine for it. */
      readonly pending: Promise<ContextPendingOutcome>;
    };

/** What one local action needs from the page it was typed into. */
export interface LocalActionSeams {
  /** The conversation the reader typed it into, or `null` before one exists. */
  readonly conversationId: string | null;
  /**
   * The agent that owns that conversation, when the page can name one.
   *
   * Absent and `null` are the same answer here -- "this page does not know" --
   * and neither means "the window's agent". A page opened for another pane's
   * conversation must carry that conversation's owner with it: the engine gives
   * every agent an implicit conversation called `default`, so the id alone is
   * not unique across owners, and a page that named only the id would be bound
   * to whoever the window happens to show.
   */
  readonly agentId?: string | null;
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
  /** The pending-prefix reader; absent when the host has no route to it. */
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

  if (target.pageId === "settings") seams.openPage(target.pageId);
  else {
    seams.openPage(
      target.pageId,
      destinationParams(target.section, seams.conversationId, seams.agentId ?? null),
    );
  }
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
 * report: a list this page made up would be a claim about the frozen prefix that
 * nothing checked.
 *
 * The question is answered later, so the outcome carries the promise rather than
 * a sentence: the caller draws "asked" immediately and then draws what the answer
 * means, which may be a refusal the reader has to see.
 *
 * @param seams the page verbs and the reader, when this build has one
 * @returns the request that was made, and the answer it will produce
 */
function requestContextPending(seams: LocalActionSeams): LocalActionOutcome {
  const seam = seams.contextPending;

  if (seam === undefined) {
    return { kind: "unsupported", reason: "context-pending-unavailable" };
  }

  seams.clearDraft();

  return { kind: "context-pending-requested", pending: askContextPending(seam) };
}

/**
 * Turn one pending question into the outcome a caller can draw.
 *
 * Every way the question can fail arrives here as `unavailable`, never as
 * `none`: a seam that throws, a promise that rejects, and a host that says it
 * refused are all "nobody answered", and only a report the engine actually
 * produced may be read as an answer.
 *
 * @param seam the host's reader
 * @returns the answer, or the reason none came
 */
export function askContextPending(seam: ContextPendingSeam): Promise<ContextPendingOutcome> {
  let asked: Promise<ContextPendingAnswer>;

  try {
    asked = seam.ask();
  } catch (error) {
    return Promise.resolve(unavailable({ kind: "no-answer", reason: reasonOf(error) }));
  }

  return asked.then(classifyContextPending, (error: unknown) =>
    unavailable({ kind: "no-answer", reason: reasonOf(error) }),
  );
}

/**
 * Read one answer to the pending question.
 *
 * The two empties are separated here, and that separation is the whole point of
 * this module. In order:
 *
 * 1. a refusal or a silent question is `context-pending-unavailable`;
 * 2. a report that says a change is waiting is `context-pending-found`, even
 *    when its memory half was unreadable -- something is definitely waiting;
 * 3. a report with no frozen prefix is `context-pending-no-snapshot`, because
 *    "nothing is registered" is a fact about a prefix that does not exist yet;
 * 4. a report whose memory half could not be read is unavailable, because its
 *    `hasPending: false` only covers the halves that were read;
 * 5. only what is left -- a prefix that matches, a memory delta that was read or
 *    is not in play, and no uncommitted edits -- is `context-pending-none`.
 *
 * @param answer the host's answer
 * @returns what the reader may be told
 */
export function classifyContextPending(answer: ContextPendingAnswer): ContextPendingOutcome {
  if (answer.kind === "no-answer") {
    return unavailable({ kind: "no-answer", reason: answer.reason });
  }

  if (answer.kind === "refused") {
    return unavailable({
      kind: answer.unsupported ? "unsupported" : "refused",
      reason: answer.reason,
    });
  }

  const facts = answer.report;

  if (facts.hasPending) return { kind: "context-pending-found", facts };

  if (!facts.hasSnapshot) return { kind: "context-pending-no-snapshot", facts };

  if (facts.memoryReachable === false) {
    return unavailable({ kind: "unknown", reason: "the memory delta could not be read" });
  }

  // `dirty` is a separate sentence, not a pending change: the uncommitted edits
  // are not applied by anything until they are committed. It travels on the
  // outcome so a renderer cannot draw "nothing to apply" over them by accident.
  return { kind: "context-pending-none", facts };
}

/** One refusal in the one shape the outcome has. */
function unavailable(refusal: ContextPendingUnavailable): ContextPendingOutcome {
  return { kind: "context-pending-unavailable", refusal };
}

/** The message of a caught value, or a fallback when it carries none. */
function reasonOf(error: unknown): string {
  return error instanceof Error && error.message !== ""
    ? error.message
    : "the pending report could not be read";
}

/**
 * The params a context page is opened with: the pair, when the opener knows it.
 *
 * One shape for both openers -- the chip beside the reading and the reading
 * commands -- so a host can never receive one of them with a pair and the other
 * without. A conversation with no known owner travels as its id alone, which is
 * the params shape this page had before the pair existed; the host resolves it
 * as a legacy scope and does not fill the owner in from the window.
 *
 * @param conversationId the conversation to read, or `null` for the window's
 * @param agentId the agent that owns it, or `null` when the opener cannot say
 * @returns the params record, possibly empty
 */
export function contextPageParams(
  conversationId: string | null,
  agentId: string | null,
): Record<string, unknown> {
  const params: Record<string, unknown> = {};

  if (conversationId === null) return params;

  // The id first, so the pair reads as a pair. Both halves are required: an
  // owner without a conversation names no page, and the window's pair is not
  // this opener's to name.
  params.conversationId = conversationId;

  if (agentId !== null) params.agentId = agentId;

  return params;
}

/**
 * The params a reading command hands the page it opens.
 *
 * The page contract's own channel: `openPage` takes a params record, the frame
 * persists it, and the page reads it back as `props.params`. The conversation id
 * and its owner bind the tab to the conversation the reader asked from; the
 * section names the part of the page to put in view and is absent for the page's
 * ordinary first view.
 *
 * @param section the section to put in view, or `null` for the default view
 * @param conversationId the conversation the reader asked from, or `null`
 * @param agentId the agent that owns it, or `null` when the page cannot say
 * @returns the params record, possibly empty
 */
function destinationParams(
  section: string | null,
  conversationId: string | null,
  agentId: string | null,
): Record<string, unknown> {
  const params = contextPageParams(conversationId, agentId);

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
      // The two context commands are not a page: they change a window and ask the
      // engine a question, so each sentence has to say which act it performs
      // rather than borrow the sentence of a page it never opens.
      "context-limit": t("page.composer.slashContextLimitDesc"),
      "context-pending": t("page.composer.slashContextPendingDesc"),
      help: t("page.composer.slashHelpDesc"),
      reload: t("page.composer.slashReloadDesc"),
      settings: t("page.composer.slashSettingsDesc"),
      usage: t("page.composer.slashUsageDesc"),
    }),
    [t],
  );
}
