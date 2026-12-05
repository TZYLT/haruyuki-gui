/**
 * The preview and export frames the topic page's document posts and receives.
 *
 * The list and write families answer "which markers are there" and "write one";
 * these answer a different question -- one rebuilt marker, and the file its
 * complete text can be written to. The shapes and the one decoder live here so
 * the container stays about state and the two halves of the panel compare their
 * frame vocabulary in one place.
 *
 * ## Why a decoder of its own
 *
 * The reading is the data plane's own assembly forwarded by the host, so every
 * member is checked before the panel draws it: the marker number is the `#n` the
 * list shows, the two texts are the assemblies, and the counts are the facts the
 * panel states beside them. A frame missing any of them is not a preview this
 * page can draw, and a dropped frame leaves the page waiting rather than drawing
 * a half reading.
 */

import type { TopicFailureView, TopicShowView } from "@haruyuki/ui";

/* ------------------------------------------------------------------------- */
/* The document's two requests                                               */
/* ------------------------------------------------------------------------- */

/** Webview to host: rebuild the text one marker covers. */
export interface TopicPageShowRequestMessage {
  readonly kind: "topic.page.show";
  /** This document's id for the preview, so its answer can be matched. */
  readonly requestId: string;
  /** `#n`, `n`, or a title substring; the host resolves it. */
  readonly selector: string;
}

/** Webview to host: write that rebuild to a file the host chooses for the reader. */
export interface TopicPageExportRequestMessage {
  readonly kind: "topic.page.export";
  /** This document's id for the export, so its outcome can be matched. */
  readonly requestId: string;
  /** The same selector the preview was drawn from. */
  readonly selector: string;
}

/* ------------------------------------------------------------------------- */
/* The host's five answers                                                   */
/* ------------------------------------------------------------------------- */

/** Host to webview: one rebuilt preview, already in the shared view shape. */
export interface TopicPageShowResultMessage {
  readonly kind: "topic.page.show.result";
  readonly requestId: string;
  readonly reading: TopicShowView;
  /** True when this host can write the complete text to a file. */
  readonly canExport?: boolean;
}

/** Host to webview: the preview produced no reading, and the host's sentence. */
export interface TopicPageShowFailedMessage {
  readonly kind: "topic.page.show.failed";
  readonly requestId: string;
  readonly failure: TopicFailureView;
}

/** Host to webview: the export wrote a file, with the bytes measured on it. */
export interface TopicPageExportedMessage {
  readonly kind: "topic.page.exported";
  readonly requestId: string;
  readonly path: string;
  readonly bytes: number;
  readonly overwritten: boolean;
}

/** Host to webview: the reader dismissed the export; nothing was written. */
export interface TopicPageExportCancelledMessage {
  readonly kind: "topic.page.export.cancelled";
  readonly requestId: string;
}

/** Host to webview: the export wrote nothing, and the host's sentence. */
export interface TopicPageExportFailedMessage {
  readonly kind: "topic.page.export.failed";
  readonly requestId: string;
  readonly failure: TopicFailureView;
}

/** Every preview or export answer this document accepts. */
export type TopicPagePreviewAnswer =
  | TopicPageShowResultMessage
  | TopicPageShowFailedMessage
  | TopicPageExportedMessage
  | TopicPageExportCancelledMessage
  | TopicPageExportFailedMessage;

/* ------------------------------------------------------------------------- */
/* Reading one frame                                                         */
/* ------------------------------------------------------------------------- */

/** @param value any value @returns whether it is a plain record */
function readRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;

  return value as Record<string, unknown>;
}

/** @param value any value @returns the non-blank string, or `null` */
function readText(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/** @param value any value @param floor the smallest acceptable value */
function readInteger(value: unknown, floor: number): number | null {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < floor) return null;

  return value;
}

/** @param value any value @returns the author word, or `null` when it is not one */
function readAuthor(value: unknown): TopicShowView["target"]["author"] | null {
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

/** @param value any value @returns the failure view, or `null` */
function readFailure(value: unknown): TopicFailureView | null {
  const record = readRecord(value);

  if (record === null) return null;

  const kind = record["kind"];
  const message = readText(record["message"]);

  if (message === null) return null;

  return kind === "refused" || kind === "failed" ? { kind, message } : null;
}

/**
 * Read one value as a rebuilt preview.
 *
 * @param value the frame's `reading` member, unvalidated
 * @returns the view, or `null` when it is not one
 */
export function readShowView(value: unknown): TopicShowView | null {
  const record = readRecord(value);

  if (record === null) return null;

  const target = readRecord(record["target"]);

  if (target === null) return null;

  const number = readInteger(target["number"], 1);
  const title = typeof target["title"] === "string" ? target["title"] : null;
  const author = readAuthor(target["author"]);
  const createdAt = readText(target["createdAt"]);
  const evicted = target["evicted"];

  if (number === null || title === null || author === null || createdAt === null) return null;
  if (typeof evicted !== "boolean") return null;

  const text = record["text"];
  const completeText = record["completeText"];
  const bytes = readInteger(record["bytes"], 0);
  const budgetBytes = readInteger(record["budgetBytes"], 0);
  const completeBytes = readInteger(record["completeBytes"], 0);
  const messageCount = readInteger(record["messageCount"], 0);
  const shownMessageCount = readInteger(record["shownMessageCount"], 0);
  const omittedMessageCount = readInteger(record["omittedMessageCount"], 0);
  const truncated = record["truncated"];

  if (typeof text !== "string" || typeof completeText !== "string") return null;
  if (
    bytes === null ||
    budgetBytes === null ||
    completeBytes === null ||
    messageCount === null ||
    shownMessageCount === null ||
    omittedMessageCount === null
  ) {
    return null;
  }
  if (typeof truncated !== "boolean") return null;

  return {
    target: { number, title, author, createdAt, evicted },
    text,
    completeText,
    bytes,
    budgetBytes,
    completeBytes,
    truncated,
    messageCount,
    shownMessageCount,
    omittedMessageCount,
  };
}

/**
 * Narrow one preview or export frame to the answer this document may apply.
 *
 * @param kind the frame's `kind`, already read as a string
 * @param record the whole frame
 * @param requestId the id the frame answers
 * @returns the answer, or `null` when it is not one this page may apply
 */
export function readPreviewAnswer(
  kind: unknown,
  record: Record<string, unknown>,
  requestId: string,
): TopicPagePreviewAnswer | null {
  if (kind === "topic.page.show.result") {
    const reading = readShowView(record["reading"]);

    if (reading === null) return null;

    return { kind, requestId, reading, canExport: record["canExport"] === true };
  }

  if (kind === "topic.page.show.failed" || kind === "topic.page.export.failed") {
    const failure = readFailure(record["failure"]);

    return failure === null ? null : { kind, requestId, failure };
  }

  if (kind === "topic.page.exported") {
    const path = readText(record["path"]);
    const bytes = readInteger(record["bytes"], 0);
    const overwritten = record["overwritten"];

    if (path === null || bytes === null || typeof overwritten !== "boolean") return null;

    return { kind, requestId, path, bytes, overwritten };
  }

  if (kind === "topic.page.export.cancelled") {
    return { kind, requestId };
  }

  return null;
}
