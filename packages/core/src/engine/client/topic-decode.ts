/**
 * Decoding the topic family's wire replies: markers, blocks and the write
 * receipt.
 *
 * This module owns the untrusted-data half of the topic plane. It turns the
 * engine's reply payloads into the rows a surface paints, and it refuses a
 * reply it cannot read as a whole rather than trimming it: a dropped block or
 * marker row would read as a list that never had it.
 *
 * ## Numbering is assigned here, from the array position
 *
 * `markers` arrives in write order, so the row at position `i` is `#(i + 1)`.
 * That number is what `/topic show` takes and the one the terminal's marker
 * list prints. It is *not* a block number: `blocks` is a separate series over
 * `block.index`, and `/compact` takes that one.
 *
 * ## Optional display members
 *
 * `tagged_at`, `summary` and `sparse` are ornaments. When one is absent or
 * unreadable it decodes to a default instead of failing the list, because a
 * list that still answers "which block" is more useful than no list at all.
 * Required members are checked as a whole.
 *
 * ## A refusal is an answer, not a broken reply
 *
 * Both replies carry `success` and an `error` sentence in their refusal case,
 * so a refusal is decoded as its own arm; a success with a missing marker id is
 * the opposite — an unreadable receipt, because a write this layer cannot name
 * is a write it cannot report. Neither arm ever throws.
 */

import {
  TOPIC_MARK_SUMMARY_MAX_CHARS,
  TOPIC_MAX_ID_CHARS,
  TOPIC_MAX_TIMESTAMP_CHARS,
} from "./topic-types.js";
import type {
  TopicAuthor,
  TopicBlockRow,
  TopicListDecoded,
  TopicListPayload,
  TopicMarkerRow,
  TopicMarkDecoded,
  TopicMarkReceipt,
} from "./topic-types.js";

/* ------------------------------------------------------------------------- */
/* Narrowing helpers                                                         */
/* ------------------------------------------------------------------------- */

/** A plain record, or `null`. An untrusted reply is never assumed to be one. */
export function readRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** A non-empty string of at most `max` characters, or `null`. */
export function readText(value: unknown, max: number): string | null {
  return typeof value === "string" && value.trim() !== "" && value.length <= max ? value : null;
}

/** A display-only optional string; absent and unreadable both become `null`. */
function readOptionalText(value: unknown, max: number): string | null {
  return typeof value === "string" && value.trim() !== "" && value.length <= max ? value : null;
}

/** A finite, non-negative number, or `null`. Zero is a value, not a miss. */
function readAmount(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/** A non-negative integer index, or `null`. */
function readIndex(value: unknown): number | null {
  const amount = readAmount(value);
  return amount !== null && Number.isInteger(amount) ? amount : null;
}

/** A nullable read: `{ok:true,value:null}` when absent, `{ok:false}` when wrong. */
type NullableRead<T> = { readonly ok: true; readonly value: T } | { readonly ok: false };

function readNullableId(value: unknown): NullableRead<string | null> {
  if (value === undefined || value === null) {
    return { ok: true, value: null };
  }
  return typeof value === "string" && value.length > 0 && value.length <= TOPIC_MAX_ID_CHARS
    ? { ok: true, value }
    : { ok: false };
}

function readNullableIndex(value: unknown): NullableRead<number | null> {
  if (value === undefined || value === null) {
    return { ok: true, value: null };
  }
  const index = readIndex(value);
  return index === null ? { ok: false } : { ok: true, value: index };
}

/** The marker author, with an unrecognised word kept as `unknown`. */
function readAuthor(value: unknown): TopicAuthor {
  return value === "agent" || value === "user" || value === "summarizer" ? value : "unknown";
}

/** A list of strings, or `null` when the member is not a list at all. */
function readTitles(value: unknown): readonly string[] | null {
  return Array.isArray(value) && value.every((item) => typeof item === "string") ? value : null;
}

/** The refusal sentence a payload carries, when it carries one. */
function refusalSentence(value: unknown): string | null {
  const reply = readRecord(value);
  if (reply === null || reply["success"] !== false) {
    return null;
  }
  const text = reply["error"];
  return typeof text === "string" && text !== "" ? text : null;
}

/* ------------------------------------------------------------------------- */
/* Rows                                                                      */
/* ------------------------------------------------------------------------- */

/** One marker row; the number comes from the array position, not the payload. */
function readMarker(value: unknown, number: number): TopicMarkerRow | null {
  const marker = readRecord(value);
  if (marker === null) {
    return null;
  }

  const id = readText(marker["id"], TOPIC_MAX_ID_CHARS);
  const title = marker["title"];
  const createdAt = readText(marker["created_at"], TOPIC_MAX_TIMESTAMP_CHARS);
  const anchorMessageId = readNullableId(marker["anchor_message_id"]);
  const anchorIndex = readNullableIndex(marker["anchor_index"]);

  if (
    id === null ||
    typeof title !== "string" ||
    createdAt === null ||
    !anchorMessageId.ok ||
    !anchorIndex.ok
  ) {
    return null;
  }

  const summary = readOptionalText(marker["summary"], TOPIC_MARK_SUMMARY_MAX_CHARS);

  return {
    number,
    id,
    title,
    createdBy: readAuthor(marker["created_by"]),
    anchorMessageId: anchorMessageId.value,
    anchorIndex: anchorIndex.value,
    createdAt,
    ...(summary === null ? {} : { summary }),
  };
}

/** One block row. */
function readBlock(value: unknown): TopicBlockRow | null {
  const block = readRecord(value);
  if (block === null) {
    return null;
  }

  const index = readIndex(block["index"]);
  const title = block["title"];
  const markerId = readNullableId(block["marker_id"]);
  const anchorMessageId = readNullableId(block["anchor_message_id"]);
  const startMarkerAnchorMessageId = readNullableId(block["start_marker_anchor_message_id"]);
  const boundaryMessageId = readText(block["boundary_message_id"], TOPIC_MAX_ID_CHARS);
  const startIndex = readIndex(block["start_index"]);
  const endIndex = readIndex(block["end_index"]);
  const rewindTurns = readAmount(block["rewind_turns"]);
  const messageCount = readAmount(block["message_count"]);
  const tokens = readAmount(block["tokens"]);
  const startsAt = readText(block["starts_at"], TOPIC_MAX_TIMESTAMP_CHARS);
  const absorbedTitles = readTitles(block["absorbed_titles"]);

  if (
    index === null ||
    (title !== null && typeof title !== "string") ||
    !markerId.ok ||
    !anchorMessageId.ok ||
    !startMarkerAnchorMessageId.ok ||
    boundaryMessageId === null ||
    startIndex === null ||
    endIndex === null ||
    rewindTurns === null ||
    messageCount === null ||
    tokens === null ||
    startsAt === null ||
    absorbedTitles === null ||
    startIndex > endIndex
  ) {
    return null;
  }

  return {
    index,
    title,
    markerId: markerId.value,
    createdBy: block["created_by"] === null ? null : readAuthor(block["created_by"]),
    anchorMessageId: anchorMessageId.value,
    taggedAt: readOptionalText(block["tagged_at"], TOPIC_MAX_TIMESTAMP_CHARS),
    absorbedTitles,
    boundaryMessageId,
    startIndex,
    endIndex,
    rewindTurns,
    startMarkerAnchorMessageId: startMarkerAnchorMessageId.value,
    messageCount,
    tokens,
    startsAt,
    sparse: block["sparse"] === true,
    compaction: block["compaction"] === true,
    summary: readOptionalText(block["summary"], TOPIC_MARK_SUMMARY_MAX_CHARS),
  };
}

/* ------------------------------------------------------------------------- */
/* Replies                                                                   */
/* ------------------------------------------------------------------------- */

/**
 * Decode one topic list reply.
 *
 * `data` is the payload the channel hands back. The refusal check comes first:
 * a refusal carries empty lists and a sentence, and reading it as a broken
 * reply would hide the engine's own reason.
 */
export function decodeTopicList(data: unknown): TopicListDecoded {
  try {
    const reply = readRecord(data);
    if (reply === null) {
      return { ok: false, kind: "problem", problem: "payload" };
    }

    const refusal = refusalSentence(reply);
    if (refusal !== null) {
      return { ok: false, kind: "refusal", message: refusal };
    }

    if (reply["success"] !== true) {
      return { ok: false, kind: "problem", problem: "payload" };
    }

    const conversationId = readText(reply["conversation_id"], TOPIC_MAX_ID_CHARS);
    const contextMessageCount = readAmount(reply["context_message_count"]);
    const rawMarkers = reply["markers"];
    const rawBlocks = reply["blocks"];

    if (conversationId === null) {
      return { ok: false, kind: "problem", problem: "payload" };
    }
    if (!Array.isArray(rawMarkers)) {
      return { ok: false, kind: "problem", problem: "markers" };
    }

    const markers: TopicMarkerRow[] = [];
    for (const raw of rawMarkers) {
      const marker = readMarker(raw, markers.length + 1);
      if (marker === null) {
        return { ok: false, kind: "problem", problem: "markers" };
      }
      markers.push(marker);
    }

    if (!Array.isArray(rawBlocks)) {
      return { ok: false, kind: "problem", problem: "blocks" };
    }

    const blocks: TopicBlockRow[] = [];
    for (const raw of rawBlocks) {
      const block = readBlock(raw);
      if (block === null) {
        return { ok: false, kind: "problem", problem: "blocks" };
      }
      blocks.push(block);
    }

    if (contextMessageCount === null) {
      return { ok: false, kind: "problem", problem: "context" };
    }

    return {
      ok: true,
      list: { conversationId, contextMessageCount, markers, blocks },
    };
  } catch {
    return { ok: false, kind: "problem", problem: "payload" };
  }
}

/**
 * Decode one topic mark reply.
 *
 * A refusal keeps the engine's sentence verbatim — a hidden conversation
 * answers with its own read-only sentence, and that is the text a person needs
 * to read. Nothing here retries or reinterprets it.
 */
export function decodeTopicMark(data: unknown): TopicMarkDecoded {
  try {
    const reply = readRecord(data);
    if (reply === null) {
      return { ok: false, kind: "problem", problem: "payload" };
    }

    const refusal = refusalSentence(reply);
    if (refusal !== null) {
      return { ok: false, kind: "refusal", message: refusal };
    }

    if (reply["success"] !== true) {
      return { ok: false, kind: "problem", problem: "payload" };
    }

    const conversationId = readText(reply["conversation_id"], TOPIC_MAX_ID_CHARS);
    const markerId = readText(reply["marker_id"], TOPIC_MAX_ID_CHARS);
    const anchorMessageId = readNullableId(reply["anchor_message_id"]);
    const contextMessageCount = readAmount(reply["context_message_count"]);
    const rawTurns = reply["turns_since_previous"];
    const turnsSincePrevious =
      rawTurns === null || rawTurns === undefined ? null : readAmount(rawTurns);

    if (
      conversationId === null ||
      markerId === null ||
      !anchorMessageId.ok ||
      contextMessageCount === null ||
      (rawTurns !== null && rawTurns !== undefined && turnsSincePrevious === null)
    ) {
      return { ok: false, kind: "problem", problem: "receipt" };
    }

    return {
      ok: true,
      receipt: {
        markerId,
        anchorMessageId: anchorMessageId.value,
        contextMessageCount,
        turnsSincePrevious,
        conversationId,
      },
    };
  } catch {
    return { ok: false, kind: "problem", problem: "payload" };
  }
}
