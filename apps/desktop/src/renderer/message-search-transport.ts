/**
 * The renderer's call into the message-search route.
 *
 * Why this is a module rather than a call site
 *   The page draws a search form; the main process owns attribution. What sits
 *   between them is one bridge call whose channel name, payload spelling and
 *   reply classification must not be re-derived per page: a second `invoke` with
 *   a slightly different payload is the silent route failure the channel
 *   allowlist exists to prevent. This module is that one call.
 *
 * Why the payload carries the pane claim
 *   The main process answers a search only for a conversation the sending pane
 *   had verified, and it re-resolves that claim through the same ledger every
 *   other route uses. The renderer never states a runtime scope of its own: the
 *   claim is the whole scope fact, and this module adds no second rule. In
 *   particular `all_agents` is not defaulted here; it travels only when the
 *   caller stated it, and the host policy still decides whether the widening is
 *   allowed.
 *
 * Why every failure is a value
 *   A rejected bridge promise is a wiring fault (the channel is not allowed, or
 *   the preload did not load), and an unreadable answer is a contract violation.
 *   Neither is something a page can act on as an exception, so both are turned
 *   into the route's own classified failures. A failure the route classified is
 *   returned untouched, including the engine's own sentence.
 */

import {
  MESSAGE_SEARCH_CHANNEL,
  MESSAGE_SEARCH_FAILURE_CODES,
  type MessageSearchFailureCode,
  type MessageSearchReading,
  type MessageSearchReply,
  type MessageSearchRequest,
} from "../shared/channels/message-search.js";

/** The one member of the preload surface this module uses. */
export interface MessageSearchBridgeSurface {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
}

/** What the transport needs; the bridge is `null` when the preload did not load. */
export interface MessageSearchTransportOptions {
  readonly bridge: MessageSearchBridgeSurface | null;
  /** Diagnostic sink; codes only, never a query or a claim. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** The handle a page or its host keeps. */
export interface MessageSearchTransport {
  /** Ask one search. Never rejects for a foreseeable failure. */
  search(request: MessageSearchRequest): Promise<MessageSearchReply>;
}

/** @param value any value @returns whether it is a plain record */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value any value @returns whether it is a failure code the route answers */
function isFailureCode(value: unknown): value is MessageSearchFailureCode {
  return (
    typeof value === "string" && (MESSAGE_SEARCH_FAILURE_CODES as readonly string[]).includes(value)
  );
}

/** @param value any value @returns the reading, or `null` when unreadable */
function readReading(value: unknown): MessageSearchReading | null {
  if (!isRecord(value)) return null;

  const hits = value["hits"];
  const empty = value["empty"];
  const hidden = value["hidden"];
  const unattributed = value["unattributed"];

  if (
    !Array.isArray(hits) ||
    typeof empty !== "boolean" ||
    typeof hidden !== "number" ||
    typeof unattributed !== "number"
  ) {
    return null;
  }

  return { hits, empty, hidden, unattributed };
}

/** @param value any value @returns the reply, or `null` when unreadable */
function readReply(value: unknown): MessageSearchReply | null {
  if (!isRecord(value) || typeof value["ok"] !== "boolean") return null;

  if (value["ok"]) {
    const reading = readReading(value["reading"]);

    return reading === null ? null : { ok: true, reading };
  }

  const code = value["code"];
  const detail = value["detail"];
  const engineText = value["engineText"];

  if (!isFailureCode(code) || typeof detail !== "string") return null;
  if (engineText !== null && typeof engineText !== "string") return null;

  return { ok: false, code, detail, engineText: engineText === null ? null : engineText };
}

/** @param code a failure code @param detail its English sentence @returns the reply */
function failure(code: MessageSearchFailureCode, detail: string): MessageSearchReply {
  return { ok: false, code, detail, engineText: null };
}

/** The sentence for a bridge that could not carry the call at all. */
const UNREACHABLE_TEXT = "the message-search channel is not reachable from this window";

/** The sentence for an answer this surface could not read. */
const UNREADABLE_TEXT = "the message-search answer could not be read";

/**
 * Build the renderer transport over the preload bridge.
 *
 * @param options the bridge and an optional diagnostic sink
 * @returns the handle a page calls
 */
export function createMessageSearchTransport(
  options: MessageSearchTransportOptions,
): MessageSearchTransport {
  const log = options.log ?? ((): void => undefined);

  return {
    async search(request) {
      const bridge = options.bridge;

      if (bridge === null) {
        log("message.search.bridge-missing");

        return failure("transport-failed", UNREACHABLE_TEXT);
      }

      let raw: unknown;

      try {
        raw = await bridge.invoke(MESSAGE_SEARCH_CHANNEL, request);
      } catch {
        // The bridge guard rejects a channel it does not allow, and a rejected
        // invoke is the only way that refusal reaches the page. It is a wiring
        // fact, not an engine answer.
        log("message.search.invoke-rejected");

        return failure("transport-failed", UNREACHABLE_TEXT);
      }

      const reply = readReply(raw);

      if (reply === null) {
        log("message.search.unreadable-answer");

        return failure("unreadable-answer", UNREADABLE_TEXT);
      }

      return reply;
    },
  };
}
