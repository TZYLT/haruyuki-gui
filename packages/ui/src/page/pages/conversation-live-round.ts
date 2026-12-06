/**
 * The failure of the round a queued acknowledgement promised, read off the live
 * feed.
 *
 * Why this is its own reading
 *   The queued notice claims the engine has this message and a round is starting.
 *   The queue emptying is one thing that falsifies it. The other is that the round
 *   ran and died before it wrote anything: one error block, no text, and a queue
 *   reading that never held the message. Only the second needs reading the blocks,
 *   and only this module does it.
 *
 * What makes a failure this send's
 *   Nothing in an error block names the send that caused it, so this module does
 *   not try to settle that question -- the composer does, from the notice's
 *   conversation and the queue reading it already tracks. What this module can
 *   say, and the composer cannot, is whether the round *wrote* before it failed:
 *   a run that already produced text did not die "before any text", and a turn
 *   like that has already taken the notice down through its streaming start.
 *
 *   So the answer is an error block that names a run which produced no text. A
 *   block that names no run is left alone: with no run to compare against, the
 *   claim "this run wrote nothing" cannot be checked, and a guess is worse than
 *   silence.
 *
 * The one block that answers without a run
 *   A terminal loop error is the engine's own statement that the turn ended, and
 *   it is self-certifying: nothing has to be inferred from a run comparison, so a
 *   missing run id costs it nothing. The engine omits `run_id` exactly when the
 *   turn died before the id was established -- the early failure this reading
 *   exists for -- so requiring one would drop the case it was written to catch.
 *
 *   It is recognised by the marker the content model writes onto it, not by its
 *   stop reason or its type: an ordinary error message can carry the same
 *   `"error"` string, and treating those as terminal is the guess this module
 *   refuses to make. A plain error block with no run id therefore stays silent,
 *   and the marker is the only way in.
 *
 * Why a block already seen is not news
 *   The live feed is a snapshot, not a stream of events: the same failure is in it
 *   on every render. Reporting it again would clear a notice raised later for
 *   something else, so the caller passes the ids it has already reported and this
 *   returns only a block that is new to it.
 */

import type { Block } from "@haruyuki/protocol";

/**
 * The marker the content model writes on a terminal loop error block.
 *
 * Mirrors the value the content model exports, and cannot be imported from it: a
 * page layer may only type-import from the core package, so the literal is
 * repeated here and pinned by a test on both sides. Deliberately not "any error
 * block": a marker that also matched ordinary errors would let a failure from
 * somebody else's turn withdraw this send's notice.
 *
 * Carried on the block as `source` -- the field the protocol documents for
 * provenance a stop reason cannot express.
 */
const TERMINAL_LOOP_ERROR_SOURCE = "terminal-loop-error";

/**
 * Whether one block is the engine's statement that a turn ended.
 *
 * @param block the block to read
 * @returns whether the content model marked it a terminal loop error
 */
function isTerminalLoopError(block: Block): boolean {
  return block.type === "error" && block.source === TERMINAL_LOOP_ERROR_SOURCE;
}

/**
 * Find an error block that is new to the caller and whose run wrote no text.
 *
 * @param blocks the blocks on the page, live half only
 * @param seen the ids the caller has already reported
 * @returns the block id to report, or `null` when there is no news
 */
export function lostRound(blocks: readonly Block[], seen: ReadonlySet<string>): string | null {
  /** The runs that wrote something; an error in one of them is not an early death. */
  const wrote = new Set<string>();

  for (const block of blocks) {
    if (block.type !== "text" && block.type !== "code") continue;
    if (block.runId !== null) wrote.add(block.runId);
  }

  for (const block of blocks) {
    if (block.type !== "error") continue;
    if (seen.has(block.id)) continue;

    // The engine's own ending: it needs no run to be attributable, and it is the
    // only account of why the turn stopped when the failure came before the run
    // id existed.
    if (isTerminalLoopError(block)) return block.id;

    if (block.runId === null) continue;
    if (wrote.has(block.runId)) continue;

    return block.id;
  }

  return null;
}
