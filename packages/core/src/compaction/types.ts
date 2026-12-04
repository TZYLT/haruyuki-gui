/**
 * The compaction panel's shared vocabulary: where one compaction is in its
 * life, what a preview offers, what a receipt actually claims, and how a
 * refusal is classified.
 *
 * Why it lives in the core package
 *   Both shells ask the same three questions and receive the same wire answers.
 *   Which row a picker shows, and what a receipt may say, are properties of the
 *   answer rather than of the process that asked, so they are decided here once.
 *   A copy in each shell would be two answers to "what did the engine keep", and
 *   the two would disagree the first time the engine added a field.
 *
 * Why a "not stated" value is always `null`
 *   The engine routinely leaves a topic title and a creator unset on the current
 *   topic, and it may omit a whole fact. An empty string would say
 *   "the engine stated that this is empty", which is a different claim, and a
 *   zero would say "the engine counted zero", which may also be false. Every
 *   field that can be absent therefore carries `null` here, and a consumer that
 *   wants a placeholder chooses one at the point where it renders.
 *
 * Why the receipt is a separate, narrow type
 *   A commit answer describes the whole preview again, including the cut the
 *   engine says it kept. A receipt is only what happened: whether anything was
 *   written, which topics were folded, and how the message count moved. Keeping
 *   the wider answer out of the receipt is what stops a surface from presenting
 *   the engine's cut label as a claim about where retained content begins.
 */

import type { CommandErrorCode } from "../command/types.js";

/**
 * Where one conversation's compaction is, as a surface renders it.
 *
 * The six arms are states, not steps of a state machine owned by this module:
 * the store that shares one preview across instances moves between them, and
 * the parsers here only ever produce `preview`, `receipt`, `idle` and `failed`.
 * `preparing` and `committing` carry no payload because the surface is waiting
 * for the same answer the parsers read. The `failed` arm also carries the two
 * outcomes that leave nothing to show (`nothing-to-compact`, `cancelled`); the
 * failure `kind` is how a surface tells an outcome from a fault.
 */
export type CompactionPhase =
  | { readonly kind: "idle" }
  | { readonly kind: "preparing" }
  | { readonly kind: "preview"; readonly preview: CompactionPreviewView }
  | { readonly kind: "committing"; readonly preview: CompactionPreviewView }
  | { readonly kind: "receipt"; readonly receipt: CompactionReceiptView }
  | { readonly kind: "failed"; readonly failure: CompactionFailure };

/**
 * One cut-point row of a preview.
 *
 * `index` is the row's own number as the engine wrote it, not this module's
 * position in the array. The engine's separate `numbered_blocks` total has been
 * measured to differ from the row count, so a row is identified by the number it
 * carries; a picker that renumbered the rows would send the wrong number back.
 */
export interface CompactionBlockView {
  /** 1-based, stable across renders; the row's own `index`. */
  readonly index: number;
  /** Stable identity for matching a topic selected before the preview was prepared. */
  readonly boundaryMessageId?: string;
  /** The topic that ends at this row; `null` for a topic still open. */
  readonly title: string | null;
  readonly createdBy: "agent" | "user" | "summarizer" | null;
  readonly messageCount: number;
  readonly tokens: number;
  /** ISO timestamp of the row's first message, as the engine wrote it. */
  readonly startsAt: string;
  /**
   * Whether the row holds at most one message.
   *
   * Such a row is still offered: it is thin, not forbidden. A surface greys it
   * without disabling it.
   */
  readonly sparse: boolean;
}

/**
 * A preview ready to be shown and picked from.
 *
 * `model` and `overview` are the engine's own strings and are not rewritten:
 * an empty overview is a real, stated emptiness (a conversation with nothing to
 * summarise yet), not a missing one.
 */
export interface CompactionPreviewView {
  /** The handle the commit and cancel calls must carry back. */
  readonly prepareId: string;
  readonly model: string;
  readonly overview: string;
  readonly blocks: readonly CompactionBlockView[];
  /**
   * The engine's default pick, but only when this preview has that row.
   *
   * A suggestion naming a row the table does not contain is not a usable
   * default, so it becomes `null` rather than a number the picker cannot show.
   */
  readonly suggestionIndex: number | null;
  /**
   * Whether the engine reported a degraded summary, and which kind.
   *
   * `null` means the engine reported none. `"unknown"` means it reported a
   * degraded run but named a kind this build does not recognise: the surface can
   * still warn without claiming which failure happened.
   */
  readonly degraded: "refusal" | "format" | "unknown" | null;
}

/**
 * What one commit did, and nothing more.
 *
 * `executed` is kept apart from the other four facts on purpose: an answer that
 * wrote nothing is still an answer, and it must not be rendered with the wording
 * of a completed compaction. The remaining facts may be `null` when the answer
 * did not carry them; an empty list is `[]` and is not the same thing.
 */
export interface CompactionReceiptView {
  /** Whether the engine says it wrote anything. */
  readonly executed: boolean;
  /** The topics it folded; `[]` when it named none, `null` when it did not say. */
  readonly foldedTopics: readonly string[] | null;
  /** The message count before the commit; `null` when the answer omitted it. */
  readonly messagesBefore: number | null;
  /** The message count after the commit; `null` when the answer omitted it. */
  readonly messagesAfter: number | null;
  /**
   * The title of the row the reader picked, when the answer's table still has
   * that row.
   *
   * This names the request, never a claim about where retained content begins:
   * the engine's own kept-topic label has been measured to coincide with a
   * folded topic, so it is not evidence of a retained start and is not carried.
   */
  readonly requestedTitle: string | null;
}

/**
 * The ways a compaction call can end without a preview or a receipt, as a
 * walkable tuple.
 *
 * The tuple is the single source of truth for {@link CompactionFailureKind}, so
 * a switch can be checked exhaustively and a test can iterate the whole set.
 *
 * - `nothing-to-compact` - there is no history to cut. The engine states this in
 *   two ways: a successful prepare with no rows at all, and a sentence that
 *   begins "Nothing to trim:". Both mean the same thing to a reader, so both are
 *   reported under this one kind; a surface shows one state ("nothing to
 *   compact") instead of having to recognise two spellings of it. The first
 *   spelling still names a pending handle on the engine (see
 *   {@link CompactionFailure.pendingPrepareId}), which is why that field exists;
 *   the sentence spelling names none.
 * - `cancelled` - the run stopped on its own and the context is unchanged. The
 *   engine's sentence begins "Cancelled:". This is an outcome, not a fault, and
 *   is kept apart from `unknown` so a surface does not paint it as an error.
 * - `no-row-chosen` - this side declined to send the commit because there was no
 *   row to name: the caller picked none and the preview suggested none. The
 *   engine was never called, so there is no refusal to quote and no state to
 *   recover -- the reader still has to choose a cut point. Kept apart from
 *   `unknown` for the same reason as `cancelled`: nothing failed, so a surface
 *   guides instead of reporting a fault.
 * - `prepare-expired` - the handle names nothing pending any more: it expired,
 *   was cancelled, was already committed, or was replaced by a newer preview.
 * - `block-index-out-of-range` - the commit named a row the preview does not
 *   have.
 * - `backend-unsupported` - the engine's runtime cannot compact at all, which
 *   is a build fact rather than a transient one.
 * - `busy` - a compaction is already running for this conversation.
 * - `unknown` - anything this module could not classify. The engine's words, if
 *   any, travel with the failure so a reader can still see them.
 */
export const COMPACTION_FAILURE_KINDS = [
  "nothing-to-compact",
  "cancelled",
  "no-row-chosen",
  "prepare-expired",
  "block-index-out-of-range",
  "backend-unsupported",
  "busy",
  "unknown",
] as const;

/** The closed set of compaction failure kinds (see above). */
export type CompactionFailureKind = (typeof COMPACTION_FAILURE_KINDS)[number];

/**
 * One classified end that produced no preview or receipt.
 *
 * No sentence is built here: the engine's words are quoted verbatim in
 * `engineText`, and every wording a user reads belongs to the surface that shows
 * it. A caller branches on `kind`; `commandCode` keeps the command layer's own
 * classification so a timeout can still be told apart from an engine refusal.
 */
export interface CompactionFailure {
  readonly kind: CompactionFailureKind;
  /**
   * The command layer's code for the refused call, verbatim; `null` when this
   * side judged the answer itself instead of receiving a refusal.
   */
  readonly commandCode: CommandErrorCode | null;
  /**
   * The engine's own sentence, byte-for-byte, prefixes it wrote included;
   * `null` when the refusal carried no engine sentence.
   */
  readonly engineText: string | null;
  /**
   * The handle this outcome leaves pending, when a prepare produced one it will
   * not use.
   *
   * A prepare whose answer succeeds but carries no row still names a handle in
   * the engine: the preview exists there until its handle expires, and a second
   * prepare for the same conversation is answered as busy while it does. This
   * field is how that handle stays reachable after the answer became an outcome
   * instead of a preview, so the caller can release it with a cancel.
   *
   * The field is absent on every failure that left nothing pending: a refusal
   * names no handle, and a preview whose handle was already spent has none worth
   * releasing. A consumer therefore tests for presence, not for `null`.
   */
  readonly pendingPrepareId?: string;
}
