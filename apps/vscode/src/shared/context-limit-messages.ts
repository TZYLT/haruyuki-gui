/**
 * The context-window family of the panel's message vocabulary, spelled once.
 *
 * Why this module is shared rather than split
 *   The page mints a request id and the extension host answers that id; a kind or
 *   a field name the two halves spell separately is a message nobody receives,
 *   and the failure looks like a command that does nothing. Both bundles import
 *   this module, so the writer and the reader cannot disagree.
 *
 * Why a request names no pair
 *   The page knows which conversation it draws, but that is a display fact. The
 *   host has already bound this document to a pair, verified against the live
 *   engine, and that binding is the only scope a window may be written for. A
 *   request that carried both ids would invite the host to trust them -- and a
 *   window filed under the wrong agent is a number the context page would then
 *   draw for a conversation nobody changed.
 *
 * Why the change travels as a number and two flags
 *   The policy that turns `/context-limit 200k` into a window lives in the shared
 *   page, before the host is asked. The host receives the judged number, so the
 *   two shells cannot disagree about the floor, the model ceiling or which
 *   spelling of a number is a request.
 */

import type { ContextLimitWriteResult } from "@haruyuki/ui";

/** Webview to host: write one conversation's context window. */
export const CONTEXT_LIMIT_REQUEST_KIND = "conversation.context.limit";

/** Host to webview: the answer to exactly one of those requests. */
export const CONTEXT_LIMIT_RESULT_KIND = "conversation.context.limit.result";

/** The longest name a page may give one window request; longer is a page bug. */
export const CONTEXT_LIMIT_REQUEST_ID_LIMIT = 128;

/** The longest conversation id this family accepts. */
export const CONTEXT_LIMIT_ID_LIMIT = 256;

/** The largest window a request may name; a larger number is a page bug. */
export const CONTEXT_LIMIT_MAX_TOKENS = Number.MAX_SAFE_INTEGER;

/** One window write, as the host read it from an untrusted message. */
export interface ContextLimitRequestMessage {
  readonly kind: typeof CONTEXT_LIMIT_REQUEST_KIND;
  /** The ask this answer will be correlated with, echoed exactly. */
  readonly requestId: string;
  /**
   * The conversation the page believes it is drawing.
   *
   * The host compares it with its own binding and refuses a mismatch rather than
   * retargeting: a document that states another conversation has lost the
   * binding, and writing the host's pair would change a conversation the reader
   * is not looking at.
   */
  readonly conversationId: string;
  /** The window the reader asked for, already judged against the floor. */
  readonly tokens: number;
  /** Whether the number is the model's own default rather than one they typed. */
  readonly reset: boolean;
  /** Whether the reader lifted the floor themselves with `--override`. */
  readonly override: boolean;
}

/** Host to webview: the answer to one request. */
export interface ContextLimitResultMessage {
  readonly kind: typeof CONTEXT_LIMIT_RESULT_KIND;
  /** The ask this answer settles, echoed exactly as it arrived. */
  readonly requestId: string;
  /** What the host did with the write; narrowed on arrival. */
  readonly outcome: ContextLimitWriteResult;
}

/** Both messages this family carries. */
export type PanelContextLimitMessage = ContextLimitRequestMessage | ContextLimitResultMessage;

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
 * Read one window request, or `null` when the message is another family's.
 *
 * A request of this family with no usable name, conversation or window is not
 * answerable -- the page pairs answers by name, so guessing would answer an ask
 * the page never made. It is dropped rather than refused because there is no id
 * to refuse it on.
 *
 * @param raw the untrusted message
 * @returns the request, when it is one of this family's
 */
export function readContextLimitRequest(raw: unknown): ContextLimitRequestMessage | null {
  const message = record(raw);

  if (message === null || message["kind"] !== CONTEXT_LIMIT_REQUEST_KIND) return null;

  const requestId = idOf(message["requestId"], CONTEXT_LIMIT_REQUEST_ID_LIMIT);
  const conversationId = idOf(message["conversationId"], CONTEXT_LIMIT_ID_LIMIT);
  const tokens = message["tokens"];
  const reset = message["reset"];
  const override = message["override"];

  if (requestId === null || conversationId === null) return null;
  if (typeof tokens !== "number" || !Number.isSafeInteger(tokens) || tokens <= 0) return null;
  if (typeof reset !== "boolean" || typeof override !== "boolean") return null;

  return {
    kind: CONTEXT_LIMIT_REQUEST_KIND,
    requestId,
    conversationId,
    tokens,
    reset,
    override,
  };
}

/**
 * Read one window answer, or `null` when it is not one.
 *
 * The two arms are checked exactly: `applied` carries nothing more, and a refusal
 * carries a sentence. A message that lost either field is the host saying it could
 * not answer, which the page words as a failure rather than as a confirmed write.
 *
 * @param raw the untrusted message
 * @returns the answer, when it is one this build can read
 */
export function readContextLimitResult(raw: unknown): ContextLimitResultMessage | null {
  const message = record(raw);

  if (message === null || message["kind"] !== CONTEXT_LIMIT_RESULT_KIND) return null;

  const requestId = idOf(message["requestId"], CONTEXT_LIMIT_REQUEST_ID_LIMIT);
  const outcome = record(message["outcome"]);

  if (requestId === null || outcome === null) return null;

  if (outcome["kind"] === "applied") {
    return { kind: CONTEXT_LIMIT_RESULT_KIND, requestId, outcome: { kind: "applied" } };
  }

  const reason = outcome["reason"];

  return outcome["kind"] === "refused" && typeof reason === "string"
    ? { kind: CONTEXT_LIMIT_RESULT_KIND, requestId, outcome: { kind: "refused", reason } }
    : null;
}
