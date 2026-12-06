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
 * Why a block already seen is not news
 *   The live feed is a snapshot, not a stream of events: the same failure is in it
 *   on every render. Reporting it again would clear a notice raised later for
 *   something else, so the caller passes the ids it has already reported and this
 *   returns only a block that is new to it.
 */

import type { Block } from "@haruyuki/protocol";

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
    if (block.runId === null) continue;
    if (wrote.has(block.runId)) continue;

    return block.id;
  }

  return null;
}
