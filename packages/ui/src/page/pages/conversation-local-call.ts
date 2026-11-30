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
 * Why a missing sentence draws nothing
 *   The receipt is stated in the page's own vocabulary: the window that now
 *   applies, the catalogue's plural, and the one refusal the context page already
 *   words ("upper limit unknown"). A refusal whose own sentence is not in the
 *   catalogue yet draws no line and leaves the reader's text alone, which is a
 *   missing display rather than a claim about a window nobody changed.
 */

import { useCallback, useState } from "react";

import { useT } from "../../i18n/index.js";
import type { LocalCommandAction } from "../conversation-commands.js";
import type {
  ContextLimitTransport,
  ContextLimitWrite,
  ContextLimitWriteResult,
} from "../conversation-transport.js";

import { runLocalAction, type LocalActionOutcome } from "./conversation-local-actions.js";

/** What the page hands one local action. */
export interface LocalActionCallOptions {
  /** The conversation the reader typed into, or `null` before one exists. */
  readonly conversationId: string | null;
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
 * The sentence one local action left, or `null` when this build has none.
 *
 * @param t the page's translator
 * @param outcome what the action did
 * @returns the line to draw, or `null` for nothing to say
 */
function sentenceOf(t: ReturnType<typeof useT>, outcome: LocalActionOutcome): string | null {
  if (outcome.kind === "context-limit-applied") {
    // The window that now applies, not a narration of the act: "applied" and
    // "reset" are two different sentences, and neither key exists in this tree.
    return `${t("page.context.ratio.limit")}: ${t("page.context.unit.tokens", {
      value: outcome.tokens,
    })}`;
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
    default:
      // The floor and the model ceiling have no sentences in this tree yet.
      return null;
  }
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

  const conversationId = options.conversationId;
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
      const held: { settled: Promise<ContextLimitWriteResult> | null } = { settled: null };

      setReceipt(null);

      const outcome = runLocalAction(action, {
        conversationId,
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
      });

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
      conversationId,
      onCompaction,
      openCommandMenu,
      openPage,
      stillHolds,
      t,
    ],
  );

  return { run, receipt };
}
