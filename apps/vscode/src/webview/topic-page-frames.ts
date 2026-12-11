/**
 * The frame vocabulary one topic page document speaks, and its readers.
 *
 * ## Why this is its own module
 *
 * The container owns the state, the request ids and the effect that posts a
 * read; the shapes those requests and answers use, and the narrowing each answer
 * needs before it becomes page state, change for a different reason. Keeping
 * them here also keeps the container well under the repository's per-file line
 * limit, which is what lets the jump family join the page.
 *
 * ## Why every answer is narrowed before it is drawn
 *
 * A frame arrives from the extension host and the panel trusts nothing about it.
 * A reading missing one member is not a reading the page can draw, and drawing a
 * half row would state a fact the host never sent.
 */

import type {
  TopicAllMarkerView,
  TopicAllReadingView,
  TopicBlockView,
  TopicBlocksReadingView,
  TopicContextReadingView,
  TopicDegradationReason,
  TopicDegradationView,
  TopicFailureView,
  TopicListMode,
  TopicListReadingView,
  TopicMarkerView,
  TopicShowView,
  TopicUnreadableConversationView,
} from "@haruyuki/ui";

import {
  readPreviewAnswer,
  type TopicPageExportRequestMessage,
  type TopicPagePreviewAnswer,
  type TopicPageShowRequestMessage,
} from "./topic-page-show.js";
import type { TopicPageJumpRequestMessage } from "./topic-page-jump.js";

/* ------------------------------------------------------------------------- */
/* The messages this document speaks                                         */
/* ------------------------------------------------------------------------- */

/** Webview to host: read one shape of the topic list. */
export interface TopicPageListRequestMessage {
  readonly kind: "topic.page.list";
  /** This document's id for the request; unique within the page's lifetime. */
  readonly requestId: string;
  /** Which of the three shapes to read. */
  readonly mode: TopicListMode;
}

/** Webview to host: write one marker whose title the form checked. */
export interface TopicPageMarkRequestMessage {
  readonly kind: "topic.page.mark";
  /** This document's id for the write, so its outcome can be matched. */
  readonly requestId: string;
  /** The topic title exactly as the form accepted it. */
  readonly title: string;
}

/** Every message this document posts, as one closed union. */
export type TopicPageOutboundMessage =
  | TopicPageListRequestMessage
  | TopicPageMarkRequestMessage
  | TopicPageShowRequestMessage
  | TopicPageExportRequestMessage
  | TopicPageJumpRequestMessage;

/** Host to webview: a finished list read, already in the shared view shapes. */
export interface TopicPageResultMessage {
  readonly kind: "topic.page.result";
  readonly requestId: string;
  readonly reading: TopicListReadingView;
}

/** Host to webview: no reading, and the host's own sentence saying why. */
export interface TopicPageFailedMessage {
  readonly kind: "topic.page.failed";
  readonly requestId: string;
  readonly failure: TopicFailureView;
}

/** Host to webview: the engine wrote one marker. */
export interface TopicPageMarkedMessage {
  readonly kind: "topic.page.marked";
  readonly requestId: string;
  readonly markerId: string;
  readonly turnsSincePrevious: number | null;
}

/** Host to webview: this panel now has a confirmed conversation to read. */
export interface TopicPageBindingMessage {
  readonly kind: "topic.page.binding";
  /** The agent the host confirmed for this panel. */
  readonly agentId: string;
  /** The conversation the host confirmed for this panel. */
  readonly conversationId: string;
}

/** Host to webview: the write produced no receipt, and the host's sentence. */
export interface TopicPageMarkFailedMessage {
  readonly kind: "topic.page.mark.failed";
  readonly requestId: string;
  readonly failure: TopicFailureView;
}

/** Every answer this document accepts, as one closed union. */
export type TopicPageAnswerMessage =
  | TopicPageResultMessage
  | TopicPageFailedMessage
  | TopicPageBindingMessage
  | TopicPageMarkedMessage
  | TopicPageMarkFailedMessage
  | TopicPagePreviewAnswer;

/* ------------------------------------------------------------------------- */
/* Reading the host's frames                                                 */
/* ------------------------------------------------------------------------- */

/** The closed set of degradation reasons the page draws. */
const DEGRADATION_REASONS: readonly TopicDegradationReason[] = [
  "no-agent-wide-wire",
  "per-conversation-reads",
  "default-conversation-not-listed",
  "visibility-decided-by-host",
  "enumeration-truncated",
];

/** @param value any value @returns whether it is a plain record */
function readRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;

  return value as Record<string, unknown>;
}

/** @param value any value @returns the non-blank string, or `null` */
function readText(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/**
 * Read one value as an integer at or above a floor.
 *
 * @param value anything a frame carried
 * @param floor the smallest acceptable value
 * @returns the integer, or `null` when it is not one
 */
function readInteger(value: unknown, floor: number): number | null {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < floor) return null;

  return value;
}

/** @param value any value @returns the integer or `null` when it is not one */
function readIntegerOrNull(value: unknown): number | null {
  return value === null ? null : readInteger(value, 0);
}

/** @param value any value @returns the nullable string, or `undefined` when unreadable */
function readTextOrNull(value: unknown): string | null | undefined {
  if (value === null) return null;

  return typeof value === "string" ? value : undefined;
}

/** @param value any value @returns the author word, or `null` when it is not one */
function readAuthor(value: unknown): TopicMarkerView["author"] | null {
  switch (value) {
    case "agent":
    case "user":
    case "summarizer":
    case "unknown":
      return value;
    default:
      return null;
  }
}

/**
 * Read one value as a marker row.
 *
 * @param value anything a frame carried
 * @returns the row, or `null` when any field is unreadable
 */
function readMarker(value: unknown): TopicMarkerView | null {
  const record = readRecord(value);

  if (record === null) return null;

  const number = readInteger(record["number"], 1);
  const title = record["title"];
  const author = readAuthor(record["author"]);
  const createdAt = readText(record["createdAt"]);
  const anchor = readTextOrNull(record["anchorMessageId"]);
  const boundary = readTextOrNull(record["boundaryMessageId"]);
  const held = record["anchorInContext"];

  if (number === null || author === null || createdAt === null) return null;
  if (typeof title !== "string" || anchor === undefined || boundary === undefined) return null;
  if (typeof held !== "boolean") return null;

  return {
    number,
    title,
    author,
    createdAt,
    anchorMessageId: anchor,
    anchorInContext: held,
    boundaryMessageId: boundary,
  };
}

/** @param value anything a frame carried @returns one agent-wide row, or `null` */
function readAllMarker(value: unknown): TopicAllMarkerView | null {
  const marker = readMarker(value);

  if (marker === null) return null;

  const record = readRecord(value);
  const conversationId = record === null ? null : readText(record["conversationId"]);

  return conversationId === null ? null : { ...marker, conversationId };
}

/**
 * Read one value as a block row.
 *
 * The two numbering series are checked as they are stated: a block's `index` is
 * at least 1, and a `markerNumber` is either at least 1 or absent, because
 * "could not be resolved" is `null` and never a guessed number.
 *
 * @param value anything a frame carried
 * @returns the row, or `null` when any field is unreadable
 */
function readBlock(value: unknown): TopicBlockView | null {
  const record = readRecord(value);

  if (record === null) return null;

  const index = readInteger(record["index"], 1);
  const title = record["title"];
  const markerNumber = readIntegerOrNull(record["markerNumber"]);
  const anchor = readTextOrNull(record["anchorMessageId"]);
  const boundary = readText(record["boundaryMessageId"]);
  const messageCount = readInteger(record["messageCount"], 0);
  const tokens = readInteger(record["tokens"], 0);
  const absorbed = record["absorbedTitles"];
  const sparse = record["sparse"];

  if (index === null || messageCount === null || tokens === null) return null;
  if (title !== null && typeof title !== "string") return null;
  if (anchor === undefined || boundary === null || typeof sparse !== "boolean") return null;
  if (!Array.isArray(absorbed)) return null;

  const absorbedTitles = absorbed.filter((item): item is string => typeof item === "string");

  if (absorbedTitles.length !== absorbed.length) return null;

  return {
    index,
    title,
    markerNumber,
    anchorMessageId: anchor,
    boundaryMessageId: boundary,
    messageCount,
    tokens,
    absorbedTitles,
    sparse,
  };
}

/**
 * Read one value as the degradation notice an agent-wide reading carries.
 *
 * @param value anything a frame carried
 * @returns the notice, or `null` when any part of it is unreadable
 */
function readDegradation(value: unknown): TopicDegradationView | null {
  const record = readRecord(value);

  if (record === null) return null;

  const reasons = record["reasons"];
  const unreadable = record["unreadableConversations"];
  const capped = record["capped"];

  if (!Array.isArray(reasons) || !Array.isArray(unreadable) || typeof capped !== "boolean") {
    return null;
  }

  const parsed: TopicDegradationReason[] = [];

  for (const reason of reasons) {
    if (typeof reason !== "string") return null;

    const known = DEGRADATION_REASONS.find((candidate) => candidate === reason);

    if (known === undefined) return null;

    parsed.push(known);
  }

  const rows: TopicUnreadableConversationView[] = [];

  for (const row of unreadable) {
    const item = readRecord(row);
    const conversationId = item === null ? null : readText(item["conversationId"]);
    const message = item === null ? null : readText(item["message"]);

    if (conversationId === null || message === null) return null;

    rows.push({ conversationId, message });
  }

  return { reasons: parsed, unreadableConversations: rows, capped };
}

/**
 * Read one value as the ready list reading.
 *
 * @param value anything a frame carried
 * @returns the reading, or `null` when the frame did not carry a usable one
 */
function readReading(value: unknown): TopicListReadingView | null {
  const record = readRecord(value);

  if (record === null) return null;

  const mode = record["mode"];

  if (mode === "blocks") {
    const conversationId = readText(record["conversationId"]);
    const contextMessageCount = readInteger(record["contextMessageCount"], 0);
    const rows = record["blocks"];

    if (conversationId === null || contextMessageCount === null || !Array.isArray(rows)) {
      return null;
    }

    const blocks: TopicBlockView[] = [];

    for (const row of rows) {
      const block = readBlock(row);

      if (block === null) return null;

      blocks.push(block);
    }

    const reading: TopicBlocksReadingView = {
      mode: "blocks",
      conversationId,
      contextMessageCount,
      blocks,
    };

    return reading;
  }

  if (mode === "context") {
    const conversationId = readText(record["conversationId"]);
    const contextMessageCount = readInteger(record["contextMessageCount"], 0);
    const rows = record["markers"];

    if (conversationId === null || contextMessageCount === null || !Array.isArray(rows)) {
      return null;
    }

    const markers: TopicMarkerView[] = [];

    for (const row of rows) {
      const marker = readMarker(row);

      if (marker === null) return null;

      markers.push(marker);
    }

    const reading: TopicContextReadingView = {
      mode: "context",
      conversationId,
      contextMessageCount,
      markers,
    };

    return reading;
  }

  if (mode === "all") {
    const agentId = readText(record["agentId"]);
    const rows = record["markers"];
    const degradation = readDegradation(record["degradation"]);

    if (agentId === null || !Array.isArray(rows) || degradation === null) return null;

    const markers: TopicAllMarkerView[] = [];

    for (const row of rows) {
      const marker = readAllMarker(row);

      if (marker === null) return null;

      markers.push(marker);
    }

    const reading: TopicAllReadingView = { mode: "all", agentId, markers, degradation };

    return reading;
  }

  return null;
}

/**
 * Read one value as a failure arm.
 *
 * @param value anything a frame carried
 * @returns the failure, or `null` when it is not one
 */
function readFailure(value: unknown): TopicFailureView | null {
  const record = readRecord(value);

  if (record === null) return null;

  const kind = record["kind"];
  const message = readText(record["message"]);

  if (message === null) return null;

  return kind === "refused" || kind === "failed" ? { kind, message } : null;
}

/**
 * Narrow one window message to an answer this page may apply.
 *
 * @param raw whatever reached the listener, unvalidated
 * @returns the answer, or `null` when this message is not one
 */
export function readTopicPageAnswer(raw: unknown): TopicPageAnswerMessage | null {
  const record = readRecord(raw);

  if (record === null) return null;

  const kind = record["kind"];

  // The binding announcement is not an answer to a request, so it carries no id.
  if (kind === "topic.page.binding") {
    const agentId = readText(record["agentId"]);
    const conversationId = readText(record["conversationId"]);

    return agentId === null || conversationId === null ? null : { kind, agentId, conversationId };
  }

  const requestId = readText(record["requestId"]);

  if (requestId === null) return null;

  if (kind === "topic.page.result") {
    const reading = readReading(record["reading"]);

    return reading === null ? null : { kind, requestId, reading };
  }

  if (kind === "topic.page.failed") {
    const failure = readFailure(record["failure"]);

    return failure === null ? null : { kind, requestId, failure };
  }

  if (kind === "topic.page.marked") {
    const markerId = readText(record["markerId"]);
    const turns = readIntegerOrNull(record["turnsSincePrevious"]);

    return markerId === null ? null : { kind, requestId, markerId, turnsSincePrevious: turns };
  }

  if (kind === "topic.page.mark.failed") {
    const failure = readFailure(record["failure"]);

    return failure === null ? null : { kind, requestId, failure };
  }

  return readPreviewAnswer(kind, record, requestId);
}
