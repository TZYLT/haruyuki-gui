/**
 * Calling one local action, and saying what it did.
 *
 * Why this is its own module
 *   `runLocalAction` answers what an action did; this module is the part that
 *   turns that answer into something the page can draw, and the part that waits
 *   for the one action whose effect is not known when it returns. Both are about
 *   the *call*, not about the conversation: no draft is owned here, no turn is
 *   read here, and no transport verb is called except the one the caller hands
 *   in. Read inside the live hook it competed with the send path for the same
 *   forty lines, which is the split the local-action module already made once.
 *
 * Why the reader's line is cleared here rather than by the action
 *   A context-window write crosses a process boundary and answers later. Clearing
 *   the box when the line is accepted would leave a refusal -- the engine's, or a
 *   shell that could not connect -- with nothing to retype: the reader would read
 *   a sentence about text that is no longer anywhere. So the clear is deferred
 *   until the answer says the engine took the write, and it is skipped when the
 *   box no longer holds what was submitted, because a sentence typed while the
 *   write was in flight is not the one that was spent.
 *
 * Why every answer has a sentence
 *   A command that changes a setting, or asks the engine a question, is not a page
 *   the reader can watch open: the line it leaves is the whole of what they get
 *   back. So every answer is worded -- the act that was performed, the one thing a
 *   refusal asks them to change, and, for the pending report, the difference
 *   between "the engine compared and found nothing", "there is no frozen prefix to
 *   compare" and "nobody answered". A refusal whose sentence is missing leaves the
 *   reader's text in the box with no word about why, which is a display defect
 *   rather than a claim about a setting nobody changed.
 */

import { useCallback, useState } from "react";

import { useT } from "../../i18n/index.js";
import { MIN_CONTEXT_WINDOW_TOKENS, type LocalCommandAction } from "../conversation-commands.js";
import {
  useConversationTransport,
  type ContextLimitTransport,
  type ContextLimitWrite,
  type ContextLimitWriteResult,
} from "../conversation-transport.js";

import {
  runLocalAction,
  type ContextPendingOutcome,
  type LocalActionOutcome,
} from "./conversation-local-actions.js";

/** What the page hands one local action. */
export interface LocalActionCallOptions {
  /** The conversation the reader typed into, or `null` before one exists. */
  readonly conversationId: string | null;
  /**
   * The agent that owns it, when the page can name one.
   *
   * Threaded to the one action that opens a page bound to this conversation: a
   * page that names only the id would be resolved against the window's agent,
   * and two agents' implicit `default` conversations share that id.
   */
  readonly agentId?: string | null;
  /** The context-window write, when the host wired one. */
  readonly contextLimit?: ContextLimitTransport;
  /** Empty the box the command was typed into. */
  readonly clearDraft: () => void;
  /** Open the command list the menu shares. */
  readonly openCommandMenu: () => void;
  /** The page's own `openPage`, when the host wired one. */
  readonly openPage?: (pageId: string, params?: Record<string, unknown>) => void;
  /** Ask the host for a compaction, when that entry is wired. */
  readonly onCompaction?: () => void;
  /** Whether the box still holds the text this command was typed into. */
  readonly stillHolds: (submitted: string) => boolean;
}

/** What the page renders from. */
export interface LocalActionCall {
  /** Run one accepted local action. */
  readonly run: (action: LocalCommandAction, words: readonly string[], submitted: string) => void;
  /** The line the last one left, or `null` for nothing to say. */
  readonly receipt: string | null;
}

/**
 * The sentence one local action left, or `null` for the two actions that say
 * nothing at all.
 *
 * @param t the page's translator
 * @param outcome what the action did
 * @returns the line to draw, or `null` for nothing to say
 */
function sentenceOf(t: ReturnType<typeof useT>, outcome: LocalActionOutcome): string | null {
  if (outcome.kind === "context-limit-applied") {
    // The act, not only the figure: a window set to a number the reader typed and
    // a window restored to the model's own default are two different things to
    // have done, and the reset is the one they may not have expected.
    return outcome.reset
      ? t("page.composer.slashContextLimitReset", { limit: outcome.tokens })
      : t("page.composer.slashContextLimitApplied", { limit: outcome.tokens });
  }

  if (outcome.kind === "unsupported") {
    // Two absences, each with its own sentence: a build with no write route cannot
    // set a window, and a build with no reader cannot ask what is pending. Neither
    // is a success, and neither may borrow the engine's voice -- the engine was
    // never asked, so it never said whether it offers either.
    return outcome.reason === "context-limit-unwired"
      ? t("page.composer.slashContextLimitUnwired")
      : t("page.composer.slashContextPendingNoRoute");
  }

  if (outcome.kind !== "context-limit-refused") return null;

  switch (outcome.refusal.kind) {
    case "invalid-value":
    case "unknown-option":
    case "too-many-values":
      // The arguments are what was wrong, and this is the sentence the command
      // surface already uses for exactly that.
      return t("page.composer.slashInvalidParams");
    case "no-default-window":
      // The one refusal whose reason is a fact the context page states too:
      // nothing named the model's window, so nothing could reset to it.
      return t("page.context.ratio.limitUnknown");
    case "below-minimum":
      // The floor the request missed, so the reader can see what the number has to
      // clear without opening another page. The count is formatted by the
      // catalogue, like every other token figure this page draws.
      return t("page.composer.slashContextLimitBelowMinimum", {
        minimum: MIN_CONTEXT_WINDOW_TOKENS,
      });
    case "above-model-default":
      return t("page.composer.slashContextLimitAboveDefault", {
        default: outcome.refusal.defaultWindow,
      });
  }
}

/**
 * The sentence one pending-prefix answer deserves.
 *
 * The eight outcomes are kept apart on purpose. "Nothing is registered" is hedged
 * to the last report because the engine renders an unreadable memory delta as a
 * clean one; "there is no frozen prefix" is not that sentence, because a
 * comparison against nothing is not a comparison; and a question nobody answered
 * is never worded as "this engine cannot answer", because a build too old to know
 * the command sends no frame at all rather than saying it does not support it.
 *
 * A page with no route to the report never reaches this function: it says so in
 * its own sentence, because an engine that was never asked has not said anything
 * about what it offers.
 *
 * @param t the page's translator
 * @param outcome what the answer turned out to be
 * @returns the line to draw; never `null`, because every arm is a fact
 */
function pendingSentenceOf(t: ReturnType<typeof useT>, outcome: ContextPendingOutcome): string {
  if (outcome.kind === "context-pending-found") {
    return withUncommitted(t, t("page.composer.slashContextPendingFound"), outcome.facts.dirty);
  }

  if (outcome.kind === "context-pending-no-snapshot") {
    return t("page.composer.slashContextPendingNoSnapshot");
  }

  if (outcome.kind === "context-pending-none") {
    return withUncommitted(t, t("page.composer.slashContextPendingNone"), outcome.facts.dirty);
  }

  switch (outcome.refusal.kind) {
    case "unsupported":
      // The engine said, in its own words, that this backend cannot serve the
      // read. Only that answer may be worded as a missing capability.
      return t("page.composer.slashContextPendingUnavailable");
    case "refused":
      return t("page.composer.slashContextPendingRefused", { reason: outcome.refusal.reason });
    case "no-answer":
      return t("page.composer.slashContextPendingNoAnswer");
    case "unknown":
      return t("page.composer.slashContextPendingUnknown");
  }
}

/**
 * Add the uncommitted-memory sentence when the report carries one.
 *
 * A separate sentence rather than a pending change: the working tree is not
 * applied by anything until it is committed, so it never turns a clean prefix
 * into a pending one -- but a reader who is told the prefix matches and nothing
 * else would miss the edits that are not in it yet.
 *
 * @param t the page's translator
 * @param sentence the report's own sentence
 * @param dirty whether the report says the working tree has edits
 * @returns one line, or two sentences joined
 */
function withUncommitted(t: ReturnType<typeof useT>, sentence: string, dirty: boolean): string {
  return dirty ? `${sentence} ${t("page.composer.slashContextPendingDirty")}` : sentence;
}

/**
 * Build the caller one conversation page uses for its local commands.
 *
 * @param options the page verbs and the one conversation it knows
 * @returns the verb, and the line the last call left
 */
export function useLocalActionCall(options: LocalActionCallOptions): LocalActionCall {
  const t = useT();
  const [receipt, setReceipt] = useState<string | null>(null);

  // The pending question is asked of the host, and the host is the transport
  // context: the live half that calls this hook has no field to thread a fourth
  // verb through, and a page-level hook reading the page's own transport is what
  // that context is for. Absent means this build has no route, which the action
  // reports as "cannot answer here" rather than as an empty list.
  const pendingTransport = useConversationTransport().contextPending;

  const conversationId = options.conversationId;
  const agentId = options.agentId ?? null;
  const contextLimit = options.contextLimit;
  const clearDraft = options.clearDraft;
  const openCommandMenu = options.openCommandMenu;
  const openPage = options.openPage;
  const onCompaction = options.onCompaction;
  const stillHolds = options.stillHolds;

  const run = useCallback(
    (action: LocalCommandAction, words: readonly string[], submitted: string): void => {
      // No conversation means nowhere to write a window; the action then reports
      // that it is not wired here rather than writing into the default one.
      // Both are read into locals so the narrowing survives into the callback
      // below: a `null` conversation has no window to write and no seam is built.
      const target = conversationId;
      const seam = target === null ? undefined : contextLimit;
      const pending = target === null ? undefined : pendingTransport;
      const held: { settled: Promise<ContextLimitWriteResult> | null } = { settled: null };

      setReceipt(null);

      // Nothing to ask with: this page has no route to the pending report, so the
      // question is never put to the engine. That is a third answer, and it is
      // neither "the engine said it cannot" nor "the engine did not reply" --
      // both of those are things an engine did, and this one it never heard.
      if (action === "context-pending" && pending === undefined) {
        setReceipt(t("page.composer.slashContextPendingNoRoute"));
        return;
      }

      const outcome = runLocalAction(action, {
        conversationId,
        agentId,
        commandWords: words,
        // Deferred for the one action that answers later: see the header.
        clearDraft: () => {
          if (held.settled === null) clearDraft();
        },
        openCommandMenu,
        ...(openPage === undefined ? {} : { openPage }),
        ...(onCompaction === undefined ? {} : { onCompaction }),
        ...(seam === undefined || target === null
          ? {}
          : {
              contextLimit: {
                ...(seam.defaultWindow === undefined ? {} : { defaultWindow: seam.defaultWindow }),
                apply: (change: ContextLimitWrite) => {
                  held.settled = seam.write(target, change);
                },
              },
            }),
        ...(pending === undefined || target === null
          ? {}
          : { contextPending: { ask: () => pending.ask(target) } }),
      });

      if (outcome.kind === "context-pending-requested") {
        // The answer crosses a process boundary, so nothing is drawn before it
        // arrives: "asked" is not a fact about the prefix, and a placeholder would
        // be a sentence the reader has to unlearn.
        void outcome.pending.then((answer) => {
          setReceipt(pendingSentenceOf(t, answer));
        });
        return;
      }

      const settled = held.settled;

      if (settled === null) {
        setReceipt(sentenceOf(t, outcome));
        return;
      }

      void settled.then(
        (result) => {
          if (result.kind === "refused") {
            setReceipt(result.reason);
            return;
          }

          if (stillHolds(submitted)) clearDraft();
          setReceipt(sentenceOf(t, outcome));
        },
        (thrown: unknown) => {
          setReceipt(thrown instanceof Error ? thrown.message : String(thrown));
        },
      );
    },
    [
      clearDraft,
      contextLimit,
      agentId,
      conversationId,
      onCompaction,
      openCommandMenu,
      openPage,
      pendingTransport,
      stillHolds,
      t,
    ],
  );

  return { run, receipt };
}
