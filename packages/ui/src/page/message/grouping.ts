/**
 * Splitting a page of blocks at the topic boundaries the engine named.
 *
 * Why this is a grouping function and not a placement function
 *   The page holds blocks; the engine holds message ids. Several blocks can come
 *   from one message (a message with prose, a tool call and an error is three),
 *   so a divider keyed by *block index* would land in a different place than the
 *   same conversation drawn with a different block split. Grouping by
 *   `messageId` keeps the divider where the engine put it no matter how the
 *   content model later slices a message.
 *
 * Why the divider goes before the *next* group and not after its own
 *   A block's `title` names that block, and its `boundaryMessageId` is that
 *   block's own first message. So the region a title names runs from its own
 *   boundary to the next block's boundary. Drawing the title at its own
 *   boundary would put it on the first message of the context -- which is a page
 *   boundary, not a topic start -- and the label would appear above messages it
 *   does not name.
 *
 * Why a boundary with no loaded group is skipped rather than clamped
 *   A page holds a window of the conversation. An anchor outside that window
 *   says nothing about where in the window a topic began, so the only honest
 *   options are "draw nothing" or "draw at an edge", and the edge is a guess. The
 *   reader gets no divider for that topic until the page that contains it loads.
 *
 * Why this does not use the last block's title
 *   The trailing block is the topic still in progress; the engine always sends
 *   `title: null` for it. There is no boundary after it, so no divider is drawn
 *   for it -- and the code below never needs a special case for that, because a
 *   block's title is only used as the label of the *next* group's divider.
 */

import type { Block } from "@haruyuki/protocol";

/**
 * The two fields this module needs from one topic block.
 *
 * Structural rather than imported from the package that parses the wire. The
 * renderer package does not depend on the Node-side core package, and taking
 * this shape from there would pull that package's whole source tree into the
 * renderer's type program -- which is how a page ends up unable to compile for
 * reasons that have nothing to do with pages. The caller's parsed blocks satisfy
 * this shape; nothing else about them is read here.
 */
export interface TopicBoundary {
  readonly boundaryMessageId: string;
  /**
   * Where the marker was placed, before the engine rewound it.
   *
   * Optional because an engine that created the marker itself names no anchor, and
   * because a host that has not been updated should keep working: absent means
   * "draw at the cut", which is what every caller did before this field existed.
   */
  readonly anchorMessageId?: string | null;
  readonly title: string | null;
}

/** One stretch of the page that belongs to one message, in order. */
export interface MessageGroup {
  /** The source message these blocks came from. */
  readonly messageId: string;
  readonly blocks: readonly Block[];
}

/**
 * Group blocks by the message they were read from, preserving order.
 *
 * A block with an empty `messageId` still gets a group keyed by its position, so
 * no content is dropped: the divider lookup then simply never matches it.
 *
 * @param blocks the page's blocks, oldest first
 * @returns one group per message, oldest first
 */
export function groupByMessage(blocks: readonly Block[]): readonly MessageGroup[] {
  const groups: MessageGroup[] = [];
  const index = new Map<string, number>();

  for (const block of blocks) {
    const messageId = block.messageId;
    const held = index.get(messageId);

    if (held !== undefined) {
      const group = groups[held];

      if (group !== undefined) {
        groups[held] = { messageId, blocks: [...group.blocks, block] };
      }

      continue;
    }

    index.set(messageId, groups.length);
    groups.push({ messageId, blocks: [block] });
  }

  return groups;
}

/** A divider to draw above one message group. */
export interface GroupDivider {
  /** The group this divider sits above. */
  readonly beforeMessageId: string;
  /** The topic that ends where this group starts. */
  readonly title: string;
} /**
 * Decide which group each named topic ends at.
 *
 * Walks the engine's blocks in order and pairs each named block with the *next*
 * block's boundary. A named block with no following block ends the loaded page,
 * so its divider has no group to sit above and is skipped.
 *
 * @param blocks the engine's blocks, oldest first, as `topic_list` returned them
 * @param groups the page's groups, oldest first
 * @returns one divider per named topic whose end is on this page
 */
export function dividersFor(
  blocks: readonly TopicBoundary[],
  groups: readonly MessageGroup[],
): readonly GroupDivider[] {
  const onPage = new Set(groups.map((group) => group.messageId));
  const dividers: GroupDivider[] = [];
  const taken = new Set<string>();

  for (let position = 0; position < blocks.length - 1; position += 1) {
    const block = blocks[position];
    const next = blocks[position + 1];

    if (block === undefined || next === undefined) continue;

    const title = block.title?.trim() ?? "";

    // A blank title names nothing; the trailing block never reaches here because
    // the loop stops one short.
    if (title.length === 0) continue;

    // Where this divider belongs.
    //
    // The engine cuts the context a couple of user turns *before* the place
    // somebody tagged, so a block carries two positions: the cut it was computed
    // from and the anchor the marker was actually placed at. Drawing the cut is
    // honest about the engine's arithmetic and surprising to the reader, who put
    // the marker somewhere and then saw the line two turns earlier. The anchor is
    // what they did; the cut is what the engine did with it.
    //
    // So the anchor wins when it is on the page. Falling back to the cut keeps a
    // divider visible for a marker placed before the page's first message, where
    // the anchor has no row to sit above.
    // `undefined` and `null` both mean "the engine named no anchor", so the test is
    // on the value rather than on one of the two absences.
    const anchored = typeof next.anchorMessageId === "string" ? next.anchorMessageId : null;
    const before = anchored !== null && onPage.has(anchored) ? anchored : next.boundaryMessageId;

    // Not on this page: the divider has no honest position, so it is not drawn.
    if (!onPage.has(before)) continue;

    // Two topics that end at the same message: the first title wins, matching
    // how the engine itself absorbs a clamped marker into the block it ends.
    if (taken.has(before)) continue;

    taken.add(before);
    dividers.push({ beforeMessageId: before, title });
  }

  return dividers;
}

/**
 * The message type a compaction summary arrives as.
 *
 * The engine writes one row of this type per compaction: the summary it
 * generated, at the position where the folded history used to start. Nothing
 * else in the engine produces the type, which is what makes it a reliable signal
 * rather than a heuristic -- see the derivation in {@link compactionCutsFor}.
 */
const SUMMARY_MESSAGE_TYPE = "summary_message";

/**
 * Where each compaction folded the history, as the blocks already loaded say.
 *
 * Why this reads the content instead of the receipt
 *   The commit answer describes the cut it just made, but it is a one-shot value:
 *   it is gone after a refresh, it is not shared between two panes showing the
 *   same conversation, and a conversation restored from disk has no receipt at
 *   all. The summary row is content, so the mark survives all three -- it moves
 *   with the conversation rather than with the act of compacting it.
 *
 * Why the summary type rather than the first message it is followed by
 *   A compaction summary is the only thing the engine emits as
 *   `summary_message`, and it is emitted at exactly the fold point: it is written
 *   where the removed history began. Reading the row *after* a summary, or the
 *   last summary on the page, would be a guess about ordering; reading the
 *   summary itself is not.
 *
 * Why a summary that is not on the page draws nothing
 *   A page holds a window of the conversation. If the reader has scrolled into
 *   later messages, no summary is loaded and there is no fold point in the
 *   window -- so the honest answer is no mark, not one clamped to the page's
 *   first row. The mark appears when the page that holds the summary loads.
 *
 * @param blocks the page's blocks, oldest first
 * @returns one cut per loaded compaction summary, in reading order
 */
export function compactionCutsFor(
  blocks: readonly Block[],
): readonly { readonly beforeMessageId: string }[] {
  const cuts: { beforeMessageId: string }[] = [];
  const seen = new Set<string>();

  for (const block of blocks) {
    // The parser degrades a type it does not model to an unknown block that
    // still names it, which is how a summary reaches this layer today.
    if (block.type !== "unknown" || block.rawType !== SUMMARY_MESSAGE_TYPE) continue;

    const messageId = block.messageId;

    // The mark sits above the summary: everything from the summary down is what
    // the compaction kept, and the reader meets the summary first.
    if (messageId.length === 0 || seen.has(messageId)) continue;

    seen.add(messageId);
    cuts.push({ beforeMessageId: messageId });
  }

  return cuts;
}
