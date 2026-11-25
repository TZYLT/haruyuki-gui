/**
 * One conversation's topic index, read off the engine's `topic_list` answer.
 *
 * Why the reading lives in the core package
 *   Both shells ask the same question and get the same answer shape. Which
 *   block a divider belongs to is a property of the wire, not of the process
 *   that asked, so it is decided here once. A copy in each shell would be two
 *   answers to "where does this topic begin", and they would disagree the first
 *   time the engine added a field.
 *
 * Why the blocks are kept whole and not reduced to cut points
 *   A caller may want the count, the token estimate or the summary later, and a
 *   second request to get them back would be a second round trip for data this
 *   answer already carries. What this module *does* decide is the two fields a
 *   divider reads, so no caller has to re-derive them.
 *
 * Why the first block is not special-cased here
 *   The engine's first block boundary is the first message of the context, not
 *   a point where a topic began. Placement is the UI's decision (it is the one
 *   that knows which messages the page holds), so this module reports what the
 *   engine said and refuses to invent a cut. The UI layer reads
 *   `boundaryMessageId` and `title` and applies its own rule.
 *
 * Why a malformed answer throws
 *   An empty topic index and an answer this side could not read are different
 *   facts, and only the caller knows which one its surface can explain. A
 *   `TypeError` naming the missing field lets it say "could not read"; an empty
 *   list would quietly render a conversation with no topics, which looks like a
 *   real absence.
 */

/** One topic block, narrowed to what a client reads. */
export interface TopicBlockView {
  /** 1-based, oldest to newest, as the engine numbered it. */
  readonly index: number;
  /** The topic that ends here; `null` for the trailing, still-open topic. */
  readonly title: string | null;
  /** The marker that ended this block; `null` for the trailing block. */
  readonly markerId: string | null;
  /**
   * The first message of this block.
   *
   * For the first block this is the first message of the context, which is a
   * page boundary rather than a topic start; a divider is drawn before the
   * *next* block's boundary, using this block's title.
   */
  readonly boundaryMessageId: string;
  /**
   * Where the marker for this block was placed, before the engine rewound it.
   *
   * The engine moves a boundary back by a couple of user turns when it computes
   * where the context is actually cut, so `boundaryMessageId` is the cut point
   * rather than the place somebody tagged. A surface that draws the tag where the
   * reader clicked reads this; one that draws the cut reads the field above.
   *
   * `null` for a marker the engine created itself (a summariser marker carries no
   * anchor), and for a marker whose anchor is no longer in the conversation.
   */
  readonly anchorMessageId: string | null;
  readonly startIndex: number;
  readonly endIndex: number;
  readonly messageCount: number;
  readonly tokens: number;
  readonly startsAt: string;
}

/** One marker, narrowed to what a client reads. */
export interface TopicMarkerView {
  readonly id: string;
  readonly title: string;
  readonly createdAt: string;
  readonly anchorMessageId: string | null;
}

/** One conversation's topic index, as read off the wire. */
export interface ParsedTopicIndex {
  readonly markers: readonly TopicMarkerView[];
  readonly blocks: readonly TopicBlockView[];
  /** How many messages the engine counts in context, its own number. */
  readonly contextMessageCount: number;
}

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value any value @returns the string, or `null` when it is not one */
function textOf(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** @param value any value @param fallback used when the field is not a number */
function numberOf(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/**
 * Read one `topic_list` answer.
 *
 * Accepts either the whole response frame as the recorder wrote it or the bare
 * payload the command layer hands back: both carry the three top-level fields
 * read here, and `type`/`request_id`/`success` are transport facts this mapping
 * does not need.
 *
 * An answer the engine marked `success: false` throws with the engine's own
 * sentence, because a failed read and an empty index are different facts and
 * collapsing them would hide a working feature's absence.
 *
 * @param value the frame or payload
 * @returns the parsed index
 */
export function parseTopicIndex(value: unknown): ParsedTopicIndex {
  if (!isRecord(value)) {
    throw new TypeError("a topic index answer must be an object");
  }

  if (value["success"] === false) {
    const reason = textOf(value["error"]) ?? "the engine refused the request";
    throw new TypeError(`the engine declined to list topics: ${reason}`);
  }

  const rawBlocks = value["blocks"];
  const rawMarkers = value["markers"];

  if (!Array.isArray(rawBlocks)) {
    throw new TypeError("a topic index answer must carry a blocks array");
  }

  if (!Array.isArray(rawMarkers)) {
    throw new TypeError("a topic index answer must carry a markers array");
  }

  const blocks: TopicBlockView[] = [];

  for (const raw of rawBlocks) {
    if (!isRecord(raw)) {
      throw new TypeError("a topic block must be an object");
    }

    const boundaryMessageId = textOf(raw["boundary_message_id"]);

    if (boundaryMessageId === null) {
      throw new TypeError("a topic block must name its boundary_message_id");
    }

    blocks.push({
      index: numberOf(raw["index"], blocks.length + 1),
      title: textOf(raw["title"]),
      markerId: textOf(raw["marker_id"]),
      boundaryMessageId,
      anchorMessageId: textOf(raw["anchor_message_id"]),
      startIndex: numberOf(raw["start_index"], 0),
      endIndex: numberOf(raw["end_index"], 0),
      messageCount: numberOf(raw["message_count"], 0),
      tokens: numberOf(raw["tokens"], 0),
      startsAt: textOf(raw["starts_at"]) ?? "",
    });
  }

  const markers: TopicMarkerView[] = [];

  for (const raw of rawMarkers) {
    if (!isRecord(raw)) continue;

    const id = textOf(raw["id"]);

    if (id === null) continue;

    markers.push({
      id,
      title: textOf(raw["title"]) ?? "",
      createdAt: textOf(raw["created_at"]) ?? "",
      anchorMessageId: textOf(raw["anchor_message_id"]),
    });
  }

  return {
    markers,
    blocks,
    contextMessageCount: numberOf(value["context_message_count"], 0),
  };
}
