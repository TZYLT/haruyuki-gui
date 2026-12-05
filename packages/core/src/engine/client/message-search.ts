/**
 * The message search read: one query answered with whole transcript messages.
 *
 * This file is the action half of the command. The wire-facing halves live beside
 * it: `message-search-query.ts` owns the request vocabulary and validation, and
 * `message-search-results.ts` owns response decoding and visibility. This file
 * defines the ports the host injects, the one failure union a caller branches on,
 * and the `search` action that ties the two halves to one send.
 *
 * ## What the wire says, and what follows from it
 *
 * The command is the read-only search over stored conversations; the engine's
 * handler calls the existing transcript search and sends its result unchanged.
 * The four facts that shape the module set:
 *
 * 1. **Scope is mandatory, or widened explicitly.** A request is answered only
 *    when it names `runtime.agent_id` or asks for every agent with
 *    `all_agents: true`; a request that names neither is refused with an
 *    `invalid_scope:` answer. `all_agents` is never inferred from a missing
 *    agent id, and an unscoped request is refused before it is sent.
 * 2. **A malformed frame is dropped without an answer.** The inbound guard
 *    rejects a bad limit, an unknown mode, an unreadable date or a blank id, and
 *    a rejected frame never reaches the handler - so the client sees a timeout.
 *    The request is validated here instead (see `message-search-query.ts`).
 * 3. **`fts` is the default mode.** The shipped local backend refuses `vector`
 *    and `hybrid`, so a missing mode must not become a wider default.
 * 4. **The answer is the raw result array.** `results` is always present - `[]`
 *    on a refusal - and its elements are whole messages with agent, conversation
 *    and message ids. Ranking and order belong to the engine.
 *
 * ## The action's contract
 *
 * - One attempt per call. There is no retry here: a silent retry on a read is a
 *   second scan the caller did not ask for.
 * - A widening needs two keys: the caller states `allAgents: true` and the host
 *   authorizes it through `allAgentsAllowed`. Absent means not granted, so a
 *   surface that never wires the policy cannot widen by accident.
 * - A sender that throws or answers something that is not a reply becomes the
 *   `transport-failed` failure; a failure the host classified (`TIMEOUT`,
 *   `NOT_CONNECTED`, ...) is passed through unchanged.
 * - The transport is handed the built request and nothing else: framing, `type`
 *   and `request_id` belong to the host, and the capability registration that
 *   maps this command to a wire is outside this module.
 * - It writes nothing: the only request shape this action can send is the one
 *   `buildMessageSearchRequest` produces, and a refused request sends nothing.
 *
 * ## What is deliberately absent
 *
 * No command id, frame id or frame type appears below. No capability is
 * registered here: the capability table does not carry this command yet, which
 * is why the transport is a port rather than a `CommandRequest.capability`.
 * Registering the capability and exporting this module from the client barrel
 * are wiring changes outside this file.
 */

import {
  ENGINE_CLIENT_ERROR_CODES,
  type EngineClientError,
  type EngineClientErrorCode,
} from "./errors.js";
import { buildMessageSearchRequest, readRecord } from "./message-search-query.js";
import type { MessageSearchRequest, MessageSearchWireRequest } from "./message-search-query.js";
import {
  applyMessageSearchVisibility,
  decodeMessageSearchResponse,
} from "./message-search-results.js";
import type { MessageSearchHit, MessageSearchReading } from "./message-search-results.js";

/* ------------------------------------------------------------------------- */
/* Refusals                                                                  */
/* ------------------------------------------------------------------------- */

/** This module's own refusals; the engine client's codes pass through unchanged. */
const MESSAGE_SEARCH_FAILURE_CODES = [
  /** The request could not be forwarded as stated; nothing was sent. */
  "invalid-request",
  /** The request asked for every agent and the host did not authorize it. */
  "all-agents-not-authorized",
  /** The engine answered that the request named no searchable scope. */
  "invalid-scope",
  /** The engine answered with its own refusal; the text is the engine's. */
  "refused",
  /** The answer arrived but this build could not read it. */
  "unreadable-answer",
  /** The host's sender threw, or answered a shape that is not a reply. */
  "transport-failed",
] as const;

/** A failure code: one of this module's own, or an engine client code unchanged. */
export type MessageSearchFailureCode =
  (typeof MESSAGE_SEARCH_FAILURE_CODES)[number] | EngineClientErrorCode;

/**
 * One failed search.
 *
 * `code` is the only branch key. `message` is a sentence for a reader: the
 * engine's own text when it wrote one, this module's account otherwise.
 */
export interface MessageSearchFailure {
  readonly code: MessageSearchFailureCode;
  readonly message: string;
}

/** Every search answers with this union; a failure is never a throw. */
export type MessageSearchSettled =
  | { readonly ok: true; readonly reading: MessageSearchReading }
  | { readonly ok: false; readonly failure: MessageSearchFailure };

/* ------------------------------------------------------------------------- */
/* Ports and the action                                                      */
/* ------------------------------------------------------------------------- */

/**
 * What the host's sender answers.
 *
 * `ok: true` carries the response payload untouched, so the decoder is the only
 * place that reads it. `ok: false` carries the host's classified failure (a
 * timeout, a closed channel) unchanged, because those codes are already the most
 * precise thing a caller can branch on.
 */
export type MessageSearchTransportReply =
  | { readonly ok: true; readonly response: unknown }
  | { readonly ok: false; readonly error: EngineClientError };

/** What this module needs from its owner. */
export interface MessageSearchPorts {
  /**
   * Send one search body and answer with the response payload or the classified
   * failure. The sender owns framing: it adds the frame type and the request id,
   * and it must not pre-classify a `success: false` payload, or the
   * `invalid_scope` distinction is lost.
   */
  readonly send: (request: MessageSearchWireRequest) => Promise<MessageSearchTransportReply>;
  /**
   * Whether the host authorizes searching every agent.
   *
   * A widening needs two keys: the caller states `allAgents: true` (never
   * inferred) and the host grants it. Absent means not granted, so a surface
   * that never wires this cannot widen by accident.
   */
  readonly allAgentsAllowed?: () => boolean;
  /**
   * Re-check that the caller may still see one decoded hit.
   *
   * Called once per hit; a hit this returns `false` for (or throws on) is
   * dropped and counted. Absent means every hit passes.
   */
  readonly canSee?: (hit: MessageSearchHit) => boolean;
}

/** The one action a search surface mounts. */
export interface MessageSearchAction {
  /** Run one search. Never rejects for a foreseeable refusal. */
  readonly search: (request: MessageSearchRequest) => Promise<MessageSearchSettled>;
}

/** A sentence for a request this module will not forward. */
const INVALID_REQUEST_TEXT =
  "The search needs a query, a readable limit and dates, and either an agent scope or an explicit all-agents request.";

/** A sentence for a widening the host did not authorize. */
const ALL_AGENTS_TEXT = "Searching every agent is not authorized on this surface.";

/** A sentence for an answer this build could not read. */
const UNREADABLE_ANSWER_TEXT = "The engine's search answer could not be read.";

/** A sentence for a sender that threw or answered a shape that is not a reply. */
const TRANSPORT_FAILED_TEXT = "The search request could not be sent.";

/**
 * A classified failure for an engine client error: the engine's own words when
 * it wrote any, the host's detail otherwise.
 *
 * @param error the host's classified failure
 * @returns the failure this module reports
 */
function engineFailure(error: EngineClientError): MessageSearchFailure {
  return { code: error.code, message: error.engineText ?? error.detail };
}

/**
 * Whether a value is one of the engine client's failure codes.
 *
 * @param value the value to narrow
 * @returns `true` when it names a known code
 */
function isEngineClientErrorCode(value: unknown): value is EngineClientErrorCode {
  return (
    typeof value === "string" && (ENGINE_CLIENT_ERROR_CODES as readonly string[]).includes(value)
  );
}

/**
 * Whether a value is a well-formed transport reply.
 *
 * The port is a boundary: a host that answers `undefined`, or an object with no
 * readable `ok`, is a transport failure rather than an answer this module tries
 * to decode.
 *
 * @param value the value to narrow
 * @returns `true` for a reply this module can act on
 */
function isTransportReply(value: unknown): value is MessageSearchTransportReply {
  const record = readRecord(value);

  if (record === null || typeof record["ok"] !== "boolean") {
    return false;
  }

  if (record["ok"]) {
    return true;
  }

  const error = readRecord(record["error"]);

  return (
    error !== null && isEngineClientErrorCode(error["code"]) && typeof error["detail"] === "string"
  );
}

/** What one send produced: the answer, or the failure this module reports. */
type SendOutcome =
  | { readonly ok: true; readonly response: unknown }
  | { readonly ok: false; readonly failure: MessageSearchFailure };

/**
 * Send once, turning a throw or an unshaped answer into a classified failure.
 *
 * A transport failure the host classified (`TIMEOUT`, `NOT_CONNECTED`, ...) is
 * passed through unchanged. A sender that throws, or answers something that is
 * not a reply at all, is this module's own `transport-failed`: the host broke
 * its port contract, which is a different fact from the channel refusing a
 * send.
 *
 * @param ports the host's ports
 * @param request the built request
 * @returns the response payload, or the failure
 */
async function sendOnce(
  ports: MessageSearchPorts,
  request: MessageSearchWireRequest,
): Promise<SendOutcome> {
  try {
    const reply: unknown = await ports.send(request);

    if (isTransportReply(reply)) {
      return reply.ok
        ? { ok: true, response: reply.response }
        : { ok: false, failure: engineFailure(reply.error) };
    }
  } catch {
    // A sender that throws is a transport failure like any other; the caller
    // still gets a value, never an exception.
  }

  return {
    ok: false,
    failure: { code: "transport-failed", message: TRANSPORT_FAILED_TEXT },
  };
}

/**
 * Whether the host authorized searching every agent.
 *
 * @param ports the host's ports
 * @returns `true` only for an explicit grant
 */
function allowsAllAgents(ports: MessageSearchPorts): boolean {
  const check = ports.allAgentsAllowed;

  if (check === undefined) {
    return false;
  }

  try {
    return check() === true;
  } catch {
    return false;
  }
}

/**
 * Build the one search action over a host's sender.
 *
 * The action keeps no state: the ports are the only thing it captures, so a
 * second search is a second request and an earlier answer cannot be reused.
 *
 * @param ports the host's sender and policies
 * @returns the one action a search surface mounts
 */
export function createMessageSearch(ports: MessageSearchPorts): MessageSearchAction {
  return {
    search: async (request) => {
      const built = buildMessageSearchRequest(request);

      if (!built.ok) {
        return { ok: false, failure: { code: "invalid-request", message: INVALID_REQUEST_TEXT } };
      }

      if (built.request.all_agents === true && !allowsAllAgents(ports)) {
        return {
          ok: false,
          failure: { code: "all-agents-not-authorized", message: ALL_AGENTS_TEXT },
        };
      }

      const reply = await sendOnce(ports, built.request);

      if (!reply.ok) {
        return { ok: false, failure: reply.failure };
      }

      const decoded = decodeMessageSearchResponse(reply.response);

      if (decoded.kind === "unreadable") {
        return {
          ok: false,
          failure: { code: "unreadable-answer", message: UNREADABLE_ANSWER_TEXT },
        };
      }

      if (decoded.kind === "refused") {
        return {
          ok: false,
          failure: { code: decoded.refusal.code, message: decoded.refusal.message },
        };
      }

      const visible = applyMessageSearchVisibility(decoded.hits, ports.canSee);

      return {
        ok: true,
        reading: {
          hits: visible.hits,
          empty: visible.hits.length === 0,
          hidden: visible.hidden,
          unattributed: decoded.unattributed,
        },
      };
    },
  };
}

/* ------------------------------------------------------------------------- */
/* The request and response surfaces                                         */
/* ------------------------------------------------------------------------- */

/**
 * The request vocabulary, the bounds, and the pure builder.
 *
 * Re-exported from the action module so a caller has one import site for the
 * command; the definitions live in `message-search-query.ts`, which documents
 * why each rule is checked before the send.
 */
export {
  MESSAGE_SEARCH_DEFAULT_LIMIT,
  MESSAGE_SEARCH_DEFAULT_MODE,
  MESSAGE_SEARCH_MAX_DATE_CHARS,
  MESSAGE_SEARCH_MAX_ID_CHARS,
  MESSAGE_SEARCH_MAX_LIMIT,
  MESSAGE_SEARCH_MAX_QUERY_CHARS,
  MESSAGE_SEARCH_MIN_LIMIT,
  MESSAGE_SEARCH_MODES,
  buildMessageSearchRequest,
} from "./message-search-query.js";
export type {
  MessageSearchBuild,
  MessageSearchBuildReason,
  MessageSearchCallerScope,
  MessageSearchMode,
  MessageSearchRequest,
  MessageSearchRuntimeScope,
  MessageSearchWireRequest,
} from "./message-search-query.js";

/**
 * The response decoder and the visibility re-check.
 *
 * Re-exported for the same one-import-site reason; the definitions live in
 * `message-search-results.ts`, which documents what a malformed element does to
 * the answer and how the scope refusal stays distinct.
 */
export {
  MESSAGE_SEARCH_INVALID_SCOPE,
  applyMessageSearchVisibility,
  decodeMessageSearchResponse,
} from "./message-search-results.js";
export type {
  MessageSearchDecodeProblem,
  MessageSearchDecoded,
  MessageSearchHit,
  MessageSearchReading,
  MessageSearchRefusal,
  MessageSearchTriple,
} from "./message-search-results.js";
