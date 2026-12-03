/**
 * The pending-prefix family of the panel's message vocabulary, spelled once.
 *
 * Why this module is shared rather than split
 *   The page mints a request id and the extension host answers that id; a kind
 *   or a field name the two halves spell separately is a message nobody receives,
 *   and the failure looks like a command that does nothing. Both bundles import
 *   this module, so the writer and the reader cannot disagree.
 *
 * Why a request names no pair
 *   The page knows which conversation it draws, but that is a display fact. The
 *   host has already bound this document to a pair, verified against the live
 *   engine, and that binding is the only scope a pending report may be read for.
 *   A request that carried both ids would invite the host to trust them, which is
 *   the fallback to a guessed conversation this family exists to make impossible.
 *
 * Why every request names itself
 *   The report crosses a connection boundary and may arrive after the reader has
 *   switched tabs. Without a name, a late answer would settle whichever ask
 *   happened to be waiting -- one conversation's prefix drawn as another's. The
 *   counter lives in the webview transport, not here; this module only states the
 *   field.
 *
 * Why the answer is narrowed again on the webview side
 *   The host is a second process boundary, and a reply is untrusted input like
 *   any other. The reader below refuses a shape it cannot read rather than
 *   defaulting a flag to `false`, because `false` is a claim that the engine
 *   compared the prefix and found nothing.
 */

import type { ContextPendingReply } from "@haruyuki/ui";

/** Webview to host: ask for one conversation's pending-prefix report. */
export const CONTEXT_PENDING_REQUEST_KIND = "conversation.context.pending";

/** Host to webview: the answer to exactly one of those requests. */
export const CONTEXT_PENDING_RESULT_KIND = "conversation.context.pending.result";

/** The longest name a page may give one pending request; longer is a page bug. */
export const CONTEXT_PENDING_REQUEST_ID_LIMIT = 128;

/** The longest conversation id this family accepts. */
export const CONTEXT_PENDING_ID_LIMIT = 256;

/** One pending request, as the host read it from an untrusted message. */
export interface ContextPendingRequestMessage {
  readonly kind: typeof CONTEXT_PENDING_REQUEST_KIND;
  /** The ask this answer will be correlated with, echoed exactly. */
  readonly requestId: string;
  /**
   * The conversation the page believes it is drawing.
   *
   * The host compares it with its own binding and refuses a mismatch rather than
   * retargeting: a document that states another conversation has lost the
   * binding, and answering it about the one the host holds would attribute a
   * report to the wrong tab.
   */
  readonly conversationId: string;
}

/** Host to webview: the answer to one request. */
export interface ContextPendingResultMessage {
  readonly kind: typeof CONTEXT_PENDING_RESULT_KIND;
  /** The ask this answer settles, echoed exactly as it arrived. */
  readonly requestId: string;
  /** The three-arm answer the page classifies; narrowed on arrival. */
  readonly answer: ContextPendingReply;
}

/** Both messages this family carries. */
export type PanelContextPendingMessage = ContextPendingRequestMessage | ContextPendingResultMessage;

/** @param value any value @returns whether it is a non-array object */
function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** @param value any value @returns it when it is a bounded non-empty string */
function idOf(value: unknown, limit: number): string | null {
  return typeof value === "string" && value !== "" && value.length <= limit ? value : null;
}

/**
 * Read one pending request, or `null` when the message is another family's.
 *
 * A request of this family with no usable name or conversation is not answerable
 * -- the page pairs answers by name, so guessing either would answer an ask the
 * page never made. It is dropped rather than refused because there is no id to
 * refuse it on.
 *
 * @param raw the untrusted message
 * @returns the request, when it is one of this family's
 */
export function readContextPendingRequest(raw: unknown): ContextPendingRequestMessage | null {
  const message = record(raw);

  if (message === null || message["kind"] !== CONTEXT_PENDING_REQUEST_KIND) return null;

  const requestId = idOf(message["requestId"], CONTEXT_PENDING_REQUEST_ID_LIMIT);
  const conversationId = idOf(message["conversationId"], CONTEXT_PENDING_ID_LIMIT);

  if (requestId === null || conversationId === null) return null;

  return { kind: CONTEXT_PENDING_REQUEST_KIND, requestId, conversationId };
}

/**
 * Read one pending answer, or `null` when it is not one.
 *
 * The three arms are checked exactly: a report is only a report when all four
 * flags are booleans and both tool name lists are lists of strings. A missing
 * `reachable` is kept absent because it means the memory half is not in play,
 * which is a different fact from "read and clean".
 *
 * @param raw the untrusted message
 * @returns the answer, when every field it needs is the right kind
 */
export function readContextPendingResult(raw: unknown): ContextPendingResultMessage | null {
  const message = record(raw);

  if (message === null || message["kind"] !== CONTEXT_PENDING_RESULT_KIND) return null;

  const requestId = idOf(message["requestId"], CONTEXT_PENDING_REQUEST_ID_LIMIT);
  const answer = message["answer"];

  if (requestId === null) return null;

  const narrowed = narrowAnswer(answer);

  return narrowed === null
    ? null
    : { kind: CONTEXT_PENDING_RESULT_KIND, requestId, answer: narrowed };
}

/**
 * Narrow one untrusted answer to the shape the page classifies.
 *
 * @param value whatever the host posted
 * @returns the answer, or `null` when it is not one this build can read
 */
function narrowAnswer(value: unknown): ContextPendingReply | null {
  const answer = record(value);

  if (answer === null) return null;

  const kind = answer["kind"];

  if (kind === "report") return narrowReport(answer["report"]);

  if (kind !== "refused" && kind !== "no-answer") return null;

  const reason = answer["reason"];

  if (typeof reason !== "string") return null;

  if (kind === "no-answer") return { kind, reason };

  const unsupported = answer["unsupported"];

  return typeof unsupported === "boolean" ? { kind: "refused", reason, unsupported } : null;
}

/** @param value the report half @returns it narrowed, or `null` when it is not one */
function narrowReport(value: unknown): ContextPendingReply | null {
  const report = record(value);

  if (report === null) return null;

  const hasSnapshot = report["hasSnapshot"];
  const hasPending = report["hasPending"];
  const dirty = report["dirty"];
  const reachable = report["memoryReachable"];
  const tools = record(report["tools"]);

  if (typeof hasSnapshot !== "boolean" || typeof hasPending !== "boolean") return null;
  if (typeof dirty !== "boolean") return null;
  if (reachable !== undefined && typeof reachable !== "boolean") return null;
  if (tools === null) return null;

  const changed = tools["changed"];
  const added = namesOf(tools["added"]);
  const removed = namesOf(tools["removed"]);

  if (typeof changed !== "boolean" || added === null || removed === null) return null;

  return {
    kind: "report",
    report: {
      hasSnapshot,
      hasPending,
      dirty,
      ...(reachable === undefined ? {} : { memoryReachable: reachable }),
      tools: { changed, added, removed },
    },
  };
}

/** @param value any value @returns the strings it holds, or `null` when it is not a list of them */
function namesOf(value: unknown): readonly string[] | null {
  if (!Array.isArray(value)) return null;
  if (!value.every((entry): entry is string => typeof entry === "string")) return null;

  return value;
}
