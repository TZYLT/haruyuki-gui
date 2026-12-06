/**
 * Reading the topic routes' answers: the wide guards, the write receipt and the
 * list rows a command prints.
 *
 * ## Why this is a module of its own
 *
 * The topic command section owns the four words, their arguments and their
 * receipts. Narrowing what the bridge answered is a different job -- every route
 * hands back an untrusted record, and the shape checks are the same for all of
 * them -- so it lives here, where the section stays a dispatcher and the checks
 * stay testable on their own.
 *
 * ## Why a malformed member is dropped, never guessed
 *
 * A row whose title is missing keeps an empty title rather than a fabricated one,
 * a row that is not a record is skipped, and an answer whose rows are not an
 * array is unreadable rather than empty. A receipt that invented a row would
 * print a topic nobody recorded; one that answered "no topics" for a broken
 * answer would say a conversation has no markers when nobody said so.
 */

import { topicDegradationCaveats, type TopicReceiptRow } from "@haruyuki/ui";

/** @param value any value @returns whether it is a plain record */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value any value @returns the finite number, or `null` */
export function numberOf(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** @param value any value @returns the non-blank string, or `null` */
export function textOf(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/** One write receipt, narrowed to the ids a receipt prints. */
export interface MarkReply {
  readonly markerId: string;
  readonly conversationId: string;
  readonly anchorMessageId: string | null;
  readonly contextMessageCount: number | null;
}

/**
 * Read one write receipt out of the route's answer.
 *
 * The ids are the engine's own; a receipt without a marker id is unreadable
 * rather than empty, because an empty marker id would let the receipt print a
 * write that named nothing.
 *
 * @param value what the route answered
 * @returns the receipt, or `null` when it is not one
 */
export function markReplyOf(value: unknown): MarkReply | null {
  if (!isRecord(value)) return null;

  const markerId = textOf(value["markerId"]);
  const conversationId = textOf(value["conversationId"]);

  if (markerId === null || conversationId === null) return null;

  return {
    markerId,
    conversationId,
    anchorMessageId: textOf(value["anchorMessageId"]),
    contextMessageCount: numberOf(value["contextMessageCount"]),
  };
}

/** One list answer, as a receipt needs it: rows plus the caveats to carry. */
export interface ListView {
  readonly rows: readonly TopicReceiptRow[];
  readonly caveats: readonly string[];
}

/**
 * Read one marker row as the receipt's row.
 *
 * @param value one row of a `context` or `all` reading
 * @returns the row, or `null` when it is not a record
 */
function markerRowOf(value: unknown): TopicReceiptRow | null {
  if (!isRecord(value)) return null;

  const conversationId = textOf(value["conversationId"]);
  const createdBy = textOf(value["createdBy"]);
  const createdAt = textOf(value["createdAt"]);
  const excerpt = textOf(value["summary"]);

  return {
    number: numberOf(value["number"]),
    title: typeof value["title"] === "string" ? value["title"] : "",
    ...(conversationId === null ? {} : { conversationId }),
    ...(createdBy === null ? {} : { createdBy }),
    ...(createdAt === null ? {} : { createdAt }),
    ...(excerpt === null ? {} : { excerpt }),
  };
}

/**
 * Read one block row as the receipt's row.
 *
 * A block carries no marker number -- its index belongs to the compaction series,
 * not to the marker numbering `/topic show` takes -- so the number stays `null`.
 *
 * @param value one row of a `blocks` reading
 * @returns the row, or `null` when it is not a record
 */
function blockRowOf(value: unknown): TopicReceiptRow | null {
  if (!isRecord(value)) return null;

  const createdBy = textOf(value["createdBy"]);
  const taggedAt = textOf(value["taggedAt"]);
  const summary = textOf(value["summary"]);

  return {
    number: null,
    title: typeof value["title"] === "string" ? value["title"] : "",
    ...(createdBy === null ? {} : { createdBy }),
    ...(taggedAt === null ? {} : { createdAt: taggedAt }),
    ...(summary === null ? {} : { excerpt: summary }),
  };
}

/**
 * Read the caveats an agent-wide reading carries.
 *
 * @param value the reading's `degradation` member
 * @returns the sentences the receipt prints
 */
function agentWideCaveats(value: unknown): readonly string[] {
  if (!isRecord(value)) return [];

  const reasons = Array.isArray(value["reasons"])
    ? value["reasons"].filter((reason): reason is string => typeof reason === "string")
    : [];
  const unreadable = Array.isArray(value["unreadableConversations"])
    ? value["unreadableConversations"].length
    : 0;

  return topicDegradationCaveats(reasons, unreadable);
}

/**
 * Narrow one list reading to the rows a receipt prints.
 *
 * The three shapes carry different rows -- blocks have titles but no marker
 * number, the other two carry markers -- and a reading whose rows are not an
 * array is unreadable rather than empty.
 *
 * @param reading what the route answered
 * @returns the rows and caveats, or `null` when the shape is not a list
 */
export function listViewOf(reading: Record<string, unknown>): ListView | null {
  const mode = reading["mode"];

  if (mode === "blocks") {
    const blocks = reading["blocks"];

    if (!Array.isArray(blocks)) return null;

    return {
      rows: blocks.map(blockRowOf).filter((row): row is TopicReceiptRow => row !== null),
      caveats: [],
    };
  }

  const markers = reading["markers"];

  if (!Array.isArray(markers)) return null;

  return {
    rows: markers.map(markerRowOf).filter((row): row is TopicReceiptRow => row !== null),
    caveats: mode === "all" ? agentWideCaveats(reading["degradation"]) : [],
  };
}
