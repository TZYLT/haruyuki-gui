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

/** A divider to draw above (or below, at the page tail) one message group. */
export interface GroupDivider {
  /** The group this divider sits adjacent to (above by default, below when {@link after} is true). */
  readonly beforeMessageId: string;
  /** True when the marker's anchor is the last message on the page, so the line sits below it. */
  readonly after?: true | undefined;
  /** The topic that ends where this group sits. */
  readonly title: string;
} /**
 * A named topic the engine accepted that no following block has closed yet.
 *
 * This is what a mark looks like the moment it succeeds: the engine has recorded
 * the anchor, and the conversation has produced nothing after it, so there is no
 * boundary for a divider to sit above. The topic has begun and is still open.
 */
export interface CurrentTopic {
  /** The group the topic begins at: the anchor the engine confirmed. */
  readonly atMessageId: string;
  /** The topic's title. */
  readonly title: string;
}

/**
 * Decide which group each named topic ends at, and which topic is still open.
 *
 * Walks the engine's blocks in order and pairs each named block with the *next*
 * block's boundary. A named block with no following block ends the loaded page:
 * its divider has no group to sit above, so it is skipped **as a divider** -- but
 * it is not nothing. That block is the topic the engine accepted most recently,
 * which is the ordinary state right after a successful mark, so it is reported
 * as the open topic instead.
 *
 * The two answers stay separate on purpose. A divider says "a topic ended here";
 * reporting the open topic as a divider would claim the engine closed a topic it
 * has only opened, and moving the end boundary back to the topic's own start
 * would draw a line above a turn that has not finished.
 *
 * @param blocks the engine's blocks, oldest first, as `topic_list` returned them
 * @param groups the page's groups, oldest first
 * @returns one divider per named topic whose end is on this page, and the topic
 *          that is still open when the newest one names itself and has no next
 */
export function dividersFor(
  blocks: readonly TopicBoundary[],
  groups: readonly MessageGroup[],
): readonly GroupDivider[] {
  const indexByMessageId = new Map<string, number>();
  for (let i = 0; i < groups.length; i += 1) {
    const group = groups[i];
    if (group !== undefined) indexByMessageId.set(group.messageId, i);
  }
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
    // In `topic_list`, `block.anchorMessageId` is where the marker that ended
    // `block` was placed (the last message of that topic), whereas
    // `next.boundaryMessageId` is the rewound context cut computed a couple of
    // user turns earlier. Drawing at the cut moves the divider turns backward
    // from where the user tagged; placing it right after `block.anchorMessageId`
    // (before the following message group, or after the turn when no newer
    // message exists yet) matches where the marker was created.
    //
    // Falling back to `next.boundaryMessageId` keeps dividers visible when a
    // block carries no anchor on this page (e.g. summarizer markers or older
    // messages outside the window).
    const blockAnchor = typeof block.anchorMessageId === "string" ? block.anchorMessageId : null;
    let beforeMessageId: string | undefined;
    let after = false;

    if (blockAnchor !== null) {
      const anchorIdx = indexByMessageId.get(blockAnchor);
      if (anchorIdx !== undefined) {
        const followingGroup = groups[anchorIdx + 1];
        if (followingGroup !== undefined) {
          beforeMessageId = followingGroup.messageId;
        } else {
          beforeMessageId = blockAnchor;
          after = true;
        }
      }
    }

    if (beforeMessageId === undefined) {
      if (!indexByMessageId.has(next.boundaryMessageId)) continue;
      beforeMessageId = next.boundaryMessageId;
    }

    const dedupeKey = `${after ? "after" : "before"}:${beforeMessageId}`;

    // Two topics that end at the same message: the first title wins, matching
    // how the engine itself absorbs a clamped marker into the block it ends.
    if (taken.has(dedupeKey)) continue;

    taken.add(dedupeKey);
    dividers.push(after ? { beforeMessageId, after: true, title } : { beforeMessageId, title });
  }

  return dividers;
}

/**
 * The topic that is still open at the end of the loaded page, if there is one.
 *
 * What makes a topic current
 *   Nothing has closed it. A block is closed when a later block exists to carry
 *   the divider that its title names, so the open topic is the newest block with
 *   a title and no block after it. The engine appends one **unnamed** block for
 *   the conversation's own open edge, and that block says nothing about any
 *   topic, so it must be skipped rather than treated as the answer: the newest
 *   named block is the topic, whichever side of that edge it sits on.
 *
 *   A named block that does have a following block is not current -- it is
 *   closed, and `dividersFor` already reports it.
 *
 * Why the anchor and not the boundary
 *   The block's `boundaryMessageId` is where its own content starts and the
 *   anchor is where the reader placed the marker; when both are present the page
 *   already treats the anchor as the honest position. Falling back to the
 *   boundary keeps a topic visible for a marker whose anchor is not on this page.
 *
 * Why this is not a divider
 *   A divider means the engine closed a topic. This one has only been opened, so
 *   it is reported separately and drawn as a different thing.
 *
 * What "closed" means, and why it is read from the data rather than assumed
 *   The index carries no explicit "this topic is finished" flag. The honest
 *   signal is a following block whose position is on the page: later content
 *   exists, so `dividersFor` draws that topic's divider and it is a past topic.
 *   A candidate with no such follower -- the newest named block, or one followed
 *   only by the unnamed edge -- has nothing after it and is still open.
 *
 * @param blocks the engine's blocks, oldest first, as `topic_list` returned them
 * @param groups the page's groups, oldest first
 * @returns the newest named topic that nothing has closed, or `null`
 */
export function currentTopicFor(
  blocks: readonly TopicBoundary[],
  groups: readonly MessageGroup[],
): CurrentTopic | null {
  // The newest *named* block, not simply the newest block: the engine trails an
  // unnamed block standing for the conversation's open edge, and reading that
  // one would report "no current topic" in exactly the state a mark leaves
  // behind -- a mark that succeeded and then drew nothing.
  let candidate: TopicBoundary | undefined;

  for (let position = blocks.length - 1; position >= 0; position -= 1) {
    const block = blocks[position];

    if (block === undefined) continue;
    if ((block.title?.trim() ?? "").length > 0) {
      candidate = block;

      break;
    }
  }

  if (candidate === undefined) return null;

  const onPage = new Set(groups.map((group) => group.messageId));

  // Closed means a divider for this title was drawn, and `dividersFor` draws one
  // only when the block that follows has a position on this page. So the mirror
  // of that rule is what decides this: a follower whose position is on the page
  // ended the topic, and a follower that is the unnamed open edge never did.
  const follower = blocks[blocks.indexOf(candidate) + 1];

  if (follower !== undefined) {
    const followerAnchor =
      typeof follower.anchorMessageId === "string" ? follower.anchorMessageId : null;
    const followerAt =
      followerAnchor !== null && onPage.has(followerAnchor)
        ? followerAnchor
        : follower.boundaryMessageId;

    if (onPage.has(followerAt)) return null;
  }

  const title = candidate.title?.trim() ?? "";
  const anchored = typeof candidate.anchorMessageId === "string" ? candidate.anchorMessageId : null;
  const at = anchored !== null && onPage.has(anchored) ? anchored : candidate.boundaryMessageId;

  // Not on this page: the topic begins somewhere the reader cannot see, which is
  // a divider's problem rather than a current-topic one.
  if (!onPage.has(at)) return null;

  return { atMessageId: at, title };
}

/**
 * Where each compaction folded the history, as the blocks already loaded say.
 *
 * Why this reads the content instead of the receipt
 *   The commit answer describes the cut it just made, but it is a one-shot value:
 *   it is gone after a refresh, it is not shared between two panes showing the
 *   same conversation, and a conversation restored from disk has no receipt at
 *   all. The summary block is content, so the mark survives all three -- it moves
 *   with the conversation rather than with the act of compacting it.
 *
 * Why the summary block rather than the first message it is followed by
 *   A compaction writes exactly one summary where the removed history began, so
 *   the block's own position is the fold point. Reading the message *after* a
 *   summary, or the last summary on the page, would be a guess about ordering;
 *   reading the summary itself is not.
 *
 * Why the block type and nothing else
 *   A summary has its own type, so the discriminator is the whole test. Matching
 *   a preserved payload by its original type name as well would be a second
 *   judgement about the same fact, and the two would drift: one edit would have
 *   to be made in both places or the mark would be drawn twice or not at all.
 *
 * Why a summary that is not on the page draws nothing
 *   A page holds a window of the conversation. If the reader has scrolled into
 *   later messages, no summary is loaded and there is no fold point in the
 *   window -- so the honest answer is no mark, not one clamped to the page's
 *   first row.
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
    if (block.type !== "summary") continue;

    const messageId = block.messageId;

    // The mark sits above the summary: everything from the summary down is what
    // the compaction kept, and the reader meets the summary first.
    if (messageId.length === 0 || seen.has(messageId)) continue;

    seen.add(messageId);
    cuts.push({ beforeMessageId: messageId });
  }

  return cuts;
}
