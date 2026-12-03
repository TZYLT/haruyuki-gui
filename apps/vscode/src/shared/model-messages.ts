/**
 * The model family of the panel's message vocabulary, spelled once.
 *
 * Why this module is shared rather than split
 *   The webview mints a request id and the extension host answers that id; a
 *   kind or a field name that the two halves spell separately is a message
 *   nobody receives, and the failure looks like a menu that does nothing. Both
 *   bundles import this module, so the writer and the reader cannot disagree.
 *
 * Why a request names no conversation
 *   The page knows which conversation it draws, but that is a display fact. The
 *   host has already bound this document to a pair, verified against the live
 *   engine, and that binding is the only scope a model reading or write may be
 *   sent with. A request that carried ids would invite the host to trust them,
 *   which is the fallback to a guessed conversation this family exists to make
 *   impossible.
 *
 * Why the writing state is a message rather than a field on the answer
 *   Two editor groups can show one conversation. The document that pressed the
 *   control has its answer, but the other one has to suppress its own refresh
 *   while the write is in flight and re-read once it ends -- otherwise it draws
 *   the old model over a write that already landed. The host is the only place
 *   the two documents meet, so it publishes the state both ways.
 */

import type {
  ConversationModel,
  ConversationModelOption,
  ConversationModelResult,
} from "@haruyuki/core/conversation/model";

/** Webview to host: one model reading or write. */
export const MODEL_REQUEST_KIND = "conversation.model";

/** Host to webview: the answer to exactly one of those requests. */
export const MODEL_RESULT_KIND = "conversation.model.result";

/**
 * Host to webview: a write on this binding started or ended.
 *
 * Sent to every document showing the binding, including the one that asked, so
 * "is this conversation saving its model" is one fact for both groups.
 */
export const MODEL_WRITING_KIND = "conversation.model.writing";

/**
 * Host to webview: the engine connection behind this binding changed.
 *
 * Sent to every document of the binding when the window loses its child or
 * moves homes. A request that was in flight has no answer anymore, and a
 * document that kept waiting would leave its control loading forever; a document
 * that kept the write lock would refuse every later press. The document settles
 * what it is waiting on and starts from a released state.
 */
export const MODEL_RESET_KIND = "conversation.model.reset";

/** The longest name a page may give one model request; longer is a page bug. */
export const MODEL_REQUEST_ID_LIMIT = 128;

/** The three things a page may ask its host about the model. */
export type ModelAction = "read" | "list" | "write";

/** One model request, as the host read it from an untrusted message. */
export type ModelRequest =
  | {
      readonly kind: typeof MODEL_REQUEST_KIND;
      readonly requestId: string;
      readonly action: "read";
    }
  | {
      readonly kind: typeof MODEL_REQUEST_KIND;
      readonly requestId: string;
      readonly action: "list";
    }
  | {
      readonly kind: typeof MODEL_REQUEST_KIND;
      readonly requestId: string;
      readonly action: "write";
      /** The chosen row, still untrusted: the core reader is what validates it. */
      readonly selection: unknown;
    };

/** One reading the page draws. */
export type ModelReading = ConversationModelResult<ConversationModel>;

/** One catalogue page the page draws. */
export type ModelCatalogue = ConversationModelResult<readonly ConversationModelOption[]>;

/**
 * Either answer, as it crosses the channel.
 *
 * The two are told apart by the request the reader is settling rather than by a
 * discriminator: a request id names one action, and the transport that minted it
 * knows which shape it is waiting for.
 */
export type ModelResult = ModelReading | ModelCatalogue;

/** Host to webview: the answer to one request. */
export interface ModelResultMessage {
  readonly kind: typeof MODEL_RESULT_KIND;
  /** The ask this answer settles, echoed exactly as it arrived. */
  readonly requestId: string;
  readonly result: ModelResult;
}

/** Host to webview: one binding's write state. */
export interface ModelWritingMessage {
  readonly kind: typeof MODEL_WRITING_KIND;
  /**
   * The binding the state is about, from the host's own record.
   *
   * Never from a request: a document cannot be told to adopt a state for a
   * conversation it did not ask about.
   */
  readonly agentId: string;
  readonly conversationId: string;
  readonly writing: boolean;
}

/** Host to webview: this binding's engine connection is gone; release state. */
export interface ModelResetMessage {
  readonly kind: typeof MODEL_RESET_KIND;
  readonly agentId: string;
  readonly conversationId: string;
}

/** Either message this family posts into a document. */
export type PanelModelMessage = ModelResultMessage | ModelWritingMessage | ModelResetMessage;

/** @param value any value @returns whether it is a non-array object */
function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * Read one model request, or `null` when the message is another family's.
 *
 * A message of this family with no usable name is not answerable -- the page
 * pairs answers by name, so an answer without one would land in whichever slot
 * the page happened to be waiting on. It is therefore dropped rather than
 * repaired; the page minted the name itself, so a missing one is a page bug the
 * host cannot invent a fix for.
 *
 * @param raw the untrusted message
 * @returns the request, when it names one this host can answer
 */
export function readModelRequest(raw: unknown): ModelRequest | null {
  const message = record(raw);

  if (message === null || message["kind"] !== MODEL_REQUEST_KIND) return null;

  const requestId = message["requestId"];

  if (typeof requestId !== "string" || requestId === "") return null;
  if (requestId.length > MODEL_REQUEST_ID_LIMIT) return null;

  const action = message["action"];

  if (action === "read" || action === "list" || action === "write") {
    return action === "write"
      ? { kind: MODEL_REQUEST_KIND, requestId, action, selection: message["selection"] }
      : { kind: MODEL_REQUEST_KIND, requestId, action };
  }

  return null;
}

/**
 * Read one model answer, or `null` when the message is not one.
 *
 * `value` is only checked for presence: the host built it from the shared
 * reading, and re-deciding its shape here would be the second parser this
 * family exists to prevent. An answer that is not even the result union is
 * rejected, which is what keeps a malformed message from settling a promise
 * with a value no caller can branch on.
 *
 * @param raw the untrusted message
 * @returns the answer, when it is one this page may settle
 */
export function readModelResult(
  raw: unknown,
): { readonly requestId: string; readonly result: ModelResult } | null {
  const message = record(raw);

  if (message === null || message["kind"] !== MODEL_RESULT_KIND) return null;

  const requestId = message["requestId"];

  if (typeof requestId !== "string" || requestId === "") return null;

  const result = record(message["result"]);

  if (result === null || typeof result["ok"] !== "boolean") return null;
  if (result["ok"] === false) {
    return typeof result["reason"] === "string"
      ? { requestId, result: { ok: false, reason: result["reason"] } }
      : null;
  }

  return result["value"] === undefined
    ? null
    : { requestId, result: message["result"] as ModelResult };
}

/**
 * Read one reset message, or `null` when the message is not one.
 *
 * @param raw the untrusted message
 * @returns the binding it is about, when both ids are readable
 */
export function readModelReset(
  raw: unknown,
): { readonly agentId: string; readonly conversationId: string } | null {
  const message = record(raw);

  if (message === null || message["kind"] !== MODEL_RESET_KIND) return null;

  const agentId = message["agentId"];
  const conversationId = message["conversationId"];

  if (typeof agentId !== "string" || agentId === "") return null;
  if (typeof conversationId !== "string" || conversationId === "") return null;

  return { agentId, conversationId };
}

/**
 * Read one write-state message, or `null` when the message is not one.
 *
 * @param raw the untrusted message
 * @returns the binding and state, when both are readable
 */
export function readModelWriting(
  raw: unknown,
): { readonly agentId: string; readonly conversationId: string; readonly writing: boolean } | null {
  const message = record(raw);

  if (message === null || message["kind"] !== MODEL_WRITING_KIND) return null;

  const agentId = message["agentId"];
  const conversationId = message["conversationId"];
  const writing = message["writing"];

  if (typeof agentId !== "string" || agentId === "") return null;
  if (typeof conversationId !== "string" || conversationId === "") return null;
  if (typeof writing !== "boolean") return null;

  return { agentId, conversationId, writing };
}
