/**
 * Visible text for one search hit.
 *
 * A search answer is a list of whole messages, and a result row cannot draw a
 * message: it has room for one snippet. The data plane deliberately keeps the
 * untouched element in `MessageSearchHit.raw`, so the page needs one pure
 * projection from that element to the text a reader may see. This module is
 * that projection, and it is the only place that decides what counts as
 * readable.
 *
 * ## What is visible, and what is withheld
 *
 * Only the two message kinds a reader wrote or read are projected:
 * `user_message` and `assistant_message`. Everything else is withheld on
 * purpose, and the reason travels with the empty result rather than being
 * guessed at:
 *
 * - **System prompts** (`system_message`) are instructions, not content. A
 *   search result that quoted one would surface text the conversation surface
 *   never showed.
 * - **Reasoning** (`reasoning_message`, `hidden_reasoning_message`) is the
 *   agent's internal thinking. The conversation draws reasoning through its own
 *   channel; a snippet must not become a second copy of it, and hidden
 *   reasoning is hidden precisely because it must not be shown.
 * - **Tool traffic** (`tool_call_message`, `tool_return_message`, approvals) is
 *   arguments, statuses and raw payloads -- JSON, not prose. A snippet made of
 *   `{"command":"ls"}` helps nobody.
 * - **Bookkeeping** (`summary_message`, `event_message`, `error_message`) is
 *   not a message a result row can quote as if it were conversation text.
 *
 * Content parts are read the way the conversation layer reads them: a string
 * content, an array of text parts, or one part object. Only parts whose type is
 * `text` (or whose type is absent and whose `text` member is a string)
 * contribute. Non-text parts -- images, reasoning fragments, tool content --
 * are skipped, and adjacent text parts are concatenated exactly, because they
 * are fragments of one prose run; inserting a separator would add characters
 * the engine never sent.
 *
 * ## Unknown is reported, never guessed
 *
 * A record with no readable `message_type` and no readable `role` is
 * `unknown-message`: there is no safe way to tell a user message from a system
 * prompt, so nothing is shown. A non-string field never throws and never
 * becomes text; it degrades to an empty snippet with a reason.
 *
 * ## The length limit
 *
 * The caller supplies the ceiling (200 characters by default). Truncation cuts
 * by code point, never inside a surrogate pair, and only sets
 * `truncated: true`; no ellipsis is appended, because whether a row shows one
 * is the page's decision, not this function's. The returned text is trimmed
 * after cutting so an invisible trailing space cannot survive at the boundary.
 *
 * ## The input is structural, not the SDK's type
 *
 * The parameter is `unknown` rather than the SDK's `Message` union on purpose.
 * This package does not depend on `@letta-ai/letta-client` -- the protocol
 * package owns that type-only edge -- and a search element is untrusted data in
 * any case, so the function reads the SDK's own field names
 * (`message_type`, `role`, `content`, and a part's `type`/`text`)
 * structurally and degrades instead of throwing. A caller with a typed message
 * passes it unchanged; a caller with a decoded hit passes
 * `MessageSearchHit.raw`.
 *
 * ## What is deliberately absent
 *
 * No I/O, no clock, no command id and no frame type. The function reads an
 * untrusted record and answers a value, which is what makes it callable from a
 * page, a fixture and a test without a transport.
 */

import { readRecord } from "./message-search-query.js";

/** The snippet ceiling used when the caller states none. */
export const MESSAGE_SEARCH_SNIPPET_DEFAULT_MAX_CHARS = 200;

/** Why a snippet carries no text. */
export type MessageSearchSnippetReason =
  /** The search element was not a plain record at all. */
  | "not-a-record"
  /** No readable message type or role, so the content cannot be classified. */
  | "unknown-message"
  /** A recognised message kind whose text is not for the reader. */
  | "withheld-message"
  /** A visible kind whose content held no readable text. */
  | "empty-text";

/** One projected snippet. */
export interface MessageSearchSnippet {
  /** The visible text, trimmed and cut to the ceiling; empty with a reason. */
  readonly text: string;
  /** `true` when the text was cut to the ceiling; no ellipsis is appended. */
  readonly truncated: boolean;
  /** Why `text` is empty, or `null` when it is not. */
  readonly reason: MessageSearchSnippetReason | null;
}

/** How a caller bounds the snippet. */
export interface MessageSearchSnippetOptions {
  /** Ceiling in characters (code points). Defaults to 200; values below 0 clamp to 0. */
  readonly maxChars?: number;
}

/** The message kinds a reader may see quoted. */
const VISIBLE_MESSAGE_TYPES: ReadonlySet<string> = new Set(["user_message", "assistant_message"]);

/** The recognised kinds whose payload must not become a snippet. */
const WITHHELD_MESSAGE_TYPES: ReadonlySet<string> = new Set([
  "system_message",
  "reasoning_message",
  "hidden_reasoning_message",
  "tool_call_message",
  "tool_return_message",
  "client_tool_start",
  "client_tool_end",
  "approval_request_message",
  "approval_response_message",
  "summary_message",
  "event_message",
  "error_message",
]);

/** The only content-part type this projection reads. */
const TEXT_PART_TYPE = "text";

/**
 * A non-empty string, or `null`.
 *
 * A whitespace-only value is a missing value with a different spelling, which
 * is the same rule the request and response readers use.
 *
 * @param value the value to read
 * @returns the string, or `null`
 */
function textOf(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/**
 * Whether one message's payload is readable, withheld or unknown.
 *
 * `message_type` is authoritative because the SDK's message union carries it
 * and the conversation layer already dispatches on it. `role` is the fallback
 * for records that name only the speaker; a record with neither is unknown,
 * not guessed.
 *
 * @param record the message record
 * @returns the classification
 */
function classify(record: Record<string, unknown>): "visible" | "withheld" | "unknown" {
  const messageType = textOf(record["message_type"]);

  if (messageType !== null) {
    if (VISIBLE_MESSAGE_TYPES.has(messageType)) return "visible";
    if (WITHHELD_MESSAGE_TYPES.has(messageType)) return "withheld";
    return "unknown";
  }

  const role = textOf(record["role"]);

  if (role === "user" || role === "assistant") return "visible";
  if (
    role === "system" ||
    role === "tool" ||
    role === "function" ||
    role === "approval" ||
    role === "summary"
  ) {
    return "withheld";
  }

  return "unknown";
}

/**
 * Append the text one content part contributes, if it contributes any.
 *
 * @param parts the accumulator, in part order
 * @param part one content part, already untrusted
 */
function appendPartText(parts: string[], part: unknown): void {
  if (typeof part === "string") {
    parts.push(part);
    return;
  }

  const record = readRecord(part);

  if (record === null) return;

  const type = record["type"];

  // A typed part other than text is an image, a reasoning fragment or a tool
  // payload: it is not prose and is skipped. An untyped part is the SDK's
  // shape for a text part whose type was omitted.
  if (type !== undefined && type !== TEXT_PART_TYPE) return;

  const text = record["text"];

  if (typeof text === "string") {
    parts.push(text);
  }
}

/**
 * Concatenate the visible text parts of a message's content.
 *
 * @param content the content member, untrusted
 * @returns the concatenated text, or `""` when no text part exists
 */
function visibleText(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }

  const parts: string[] = [];

  if (Array.isArray(content)) {
    for (const part of content) {
      appendPartText(parts, part);
    }
  } else {
    appendPartText(parts, content);
  }

  return parts.join("");
}

/**
 * Resolve the caller's ceiling.
 *
 * A missing, non-finite or negative value cannot bound anything useful, so it
 * degrades to the default or to zero rather than producing a negative slice.
 *
 * @param maxChars the caller's value, if any
 * @returns the ceiling, a non-negative integer
 */
function limitOf(maxChars: number | undefined): number {
  if (maxChars === undefined || !Number.isFinite(maxChars)) {
    return MESSAGE_SEARCH_SNIPPET_DEFAULT_MAX_CHARS;
  }

  return Math.max(0, Math.trunc(maxChars));
}

/** An empty snippet with the reason it is empty. */
function emptySnippet(reason: MessageSearchSnippetReason): MessageSearchSnippet {
  return { text: "", truncated: false, reason };
}

/**
 * Project the visible text of one search result message.
 *
 * @param raw the untouched result element (`MessageSearchHit.raw`)
 * @param options the caller's ceiling, if it states one
 * @returns the trimmed snippet, its truncation flag and, when empty, the reason
 */
export function extractMessageSearchSnippet(
  raw: unknown,
  options: MessageSearchSnippetOptions = {},
): MessageSearchSnippet {
  const record = readRecord(raw);

  if (record === null) {
    return emptySnippet("not-a-record");
  }

  const kind = classify(record);

  if (kind === "unknown") {
    return emptySnippet("unknown-message");
  }

  if (kind === "withheld") {
    return emptySnippet("withheld-message");
  }

  const text = visibleText(record["content"]).trim();

  if (text === "") {
    return emptySnippet("empty-text");
  }

  const limit = limitOf(options.maxChars);
  const characters = Array.from(text);

  if (characters.length <= limit) {
    return { text, truncated: false, reason: null };
  }

  return {
    // Code points rather than UTF-16 units: cutting an emoji in half would
    // replace it with a broken surrogate pair the reader cannot decode.
    text: characters.slice(0, limit).join("").trimEnd(),
    truncated: true,
    reason: null,
  };
}
