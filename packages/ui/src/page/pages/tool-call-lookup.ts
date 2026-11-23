/**
 * Which tool calls the page is holding a card for.
 *
 * An approval bar has to say how the request relates to what the reader can see,
 * and the sentence it may not say is the one that assumes: "this belongs to the
 * call above". The bar asks its host instead, through `isToolCallVisible`, and a
 * host that answered `true` unconditionally would make that assumption for every
 * request -- the "not on screen" sentence would become unreachable and the bar
 * would point at a card that is not there.
 *
 * So this module answers the question from the thing the page actually draws:
 * the block list the feed holds, live turn merged in. A call is "held" when a
 * card for it is in that list.
 *
 * What this answer is, and what it is not
 *   The question the bar documents is whether the page is **drawing a card** for
 *   the call, not whether that card is inside the current viewport. Those differ
 *   for a card the reader has scrolled past: it is still in the list, still in the
 *   DOM, and still reachable by scrolling, so the answer here is `true`. Measuring
 *   the viewport instead would need an observer per card, would answer `false`
 *   for the very card the reader just scrolled to find, and would change while
 *   the reader scrolls without anything in the engine changing.
 *
 *   The consequence is worth stating rather than hiding: a request whose call is
 *   in the list but scrolled out of view is reported as held, and the bar's own
 *   sentence ("shown above") is then stronger than the fact behind it. Fixing
 *   that belongs to the wording in the catalogue, not to this lookup, which must
 *   keep answering the one question it was asked.
 *
 * A pending call has no result and a finished one is folded, but both are drawn,
 * so both count. Neither `status` nor the fold state is consulted here: reading
 * them would be a second, drifting rule about which sessions the page shows.
 */

import type { Block } from "@haruyuki/protocol";

/**
 * Whether one tool call has a card in the list.
 *
 * A predicate rather than a set because that is the shape the bar takes: it asks
 * about one id at a time, and a set handed across would invite a caller to
 * enumerate cards the bar never asks about.
 */
export type ToolCallLookup = (toolCallId: string) => boolean;

/** The empty answer, for a page whose list has no tool call in it at all. */
export const NO_TOOL_CALLS: ToolCallLookup = () => false;

/**
 * Collect the ids of the tool calls the list draws.
 *
 * @param blocks the blocks the page renders, in reading order
 * @returns the ids, as a set the caller may keep
 */
export function toolCallIdsIn(blocks: readonly Block[]): ReadonlySet<string> {
  const ids = new Set<string>();

  for (const block of blocks) {
    // Only `tool_call` blocks become a tool card, so only they can be the card a
    // bar points at. A block claiming another type with a `toolCallId` field is
    // not a card, and counting it would make the bar claim a relationship that
    // has nothing on screen to back it.
    if (block.type !== "tool_call") continue;

    // An empty id is not an id: the bar treats a blank one as "the engine named
    // none" before it asks, and matching it here would answer yes to every
    // unnamed request.
    if (typeof block.toolCallId !== "string" || block.toolCallId.length === 0) continue;

    // `orphan` is deliberately not consulted. It says the result arrived without
    // its call, which is a fact about the assembler's bookkeeping -- the card is
    // still drawn, with this id on it, so it is still a card the bar may point
    // at. Excluding it would report "not on screen" for something the reader can
    // see, which is the same invented claim in the other direction.
    ids.add(block.toolCallId);
  }

  return ids;
}

/**
 * Build the lookup the approval bars are given.
 *
 * @param blocks the blocks the page renders, in reading order
 * @returns a predicate that answers for one tool-call id
 */
export function createToolCallLookup(blocks: readonly Block[]): ToolCallLookup {
  const ids = toolCallIdsIn(blocks);

  return (toolCallId) => ids.has(toolCallId);
}
