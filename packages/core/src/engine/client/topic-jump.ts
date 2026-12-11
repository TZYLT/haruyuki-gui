/**
 * The ids a client needs to land on a topic, taken from the engine's own answer.
 *
 * ## Why the boundary is read, never computed
 *
 * A topic block starts at the message the engine's effective boundary names. That
 * cut is the engine's decision: it clamps a marker onto the block before it, folds
 * a summarizer marker into the next one, and rewrites the series after compaction.
 * A client that derived a start from `start_index`, from a message count, or from
 * "the message after the previous block" would disagree with the transcript the
 * engine actually holds. So this module only *joins* ids the engine already sent:
 * a marker is paired with the block whose `marker_id` names it.
 *
 * ## Why a marker whose block is missing stays `null`
 *
 * A marker can be absorbed into another block, and then no block names it. The
 * honest answer there is "no boundary id was reported", not the nearest block's
 * id: the nearest block by index is a guess about a cut the engine did not state,
 * and a jump built on it would land on a message the reader did not mark. The
 * jump ladder therefore treats a missing boundary as "no fallback", and a surface
 * offers the jump only when at least one id exists.
 *
 * ## Why the join runs at decode time
 *
 * Every reading is built from one topic-list answer: markers and blocks arrive
 * together, and the decoded readings that drop blocks (`context`, and the
 * agent-wide fan-out) would otherwise lose the only source of a boundary. Joining
 * once, where both lists are in hand, keeps every reading carrying the same fact
 * and leaves no shell to rebuild it.
 */

import type { TopicBlockRow, TopicMarkerRow } from "./topic-types.js";

/**
 * One decoded marker before the boundary join.
 *
 * The decoder builds rows first and learns the blocks second, so it holds rows
 * without the joined field for exactly one step. Naming that shape here is what
 * lets both sides state the same type instead of casting.
 */
export type TopicMarkerWithoutBoundary = Omit<TopicMarkerRow, "boundaryMessageId">;

/**
 * The engine's boundary for the topic a marker ended, or `null` when none names it.
 *
 * The match is exact and one-directional: a block's `markerId` is the marker that
 * ended that block, and a marker belongs to at most one such block. Duplicates are
 * impossible in one answer, so the first match is the answer.
 *
 * @param blocks the decoded blocks of the same answer
 * @param markerId the marker's own id
 * @returns the block's `boundary_message_id`, or `null` when no block names it
 */
export function topicBoundaryOfMarker(
  blocks: readonly TopicBlockRow[],
  markerId: string,
): string | null {
  for (const block of blocks) {
    if (block.markerId === markerId) {
      return block.boundaryMessageId;
    }
  }

  return null;
}

/**
 * Attach each marker's boundary id to the marker row.
 *
 * The rows are copied, not edited: a decoded row is a value a caller may still
 * hold, and an in-place write would make the same object mean two things
 * depending on when it was read.
 *
 * @param markers the decoded markers, oldest first
 * @param blocks the decoded blocks of the same answer
 * @returns the same markers, each carrying its block's boundary or `null`
 */
export function attachTopicBoundaries(
  markers: readonly TopicMarkerWithoutBoundary[],
  blocks: readonly TopicBlockRow[],
): TopicMarkerRow[] {
  return markers.map((marker) => ({
    ...marker,
    boundaryMessageId: topicBoundaryOfMarker(blocks, marker.id),
  }));
}
