/**
 * The message search answer: decoding whole result messages into addressable
 * hits, splitting the engine's refusals, and applying the caller's visibility
 * re-check.
 *
 * ## Decoding a result set
 *
 * A result element this build cannot read refuses the whole answer instead of
 * being trimmed off the list: a dropped hit would look like "the engine found
 * nothing there". An element that names no agent or no conversation is a
 * different case - the protocol marks both ids nullable - so it is dropped and
 * counted, because a hit that cannot be attributed to a triple can be neither
 * scoped nor shown. The count travels with the reading so the loss is visible.
 *
 * The engine's order is kept: ranking belongs to the search, and sorting it
 * again here would be a second, drifting definition of what "best" means.
 *
 * ## Refusals stay distinct
 *
 * The engine writes `invalid_scope:` in front of the one refusal that means "this
 * request named no searchable scope". That prefix is a documented
 * machine-readable token, not prose: it is matched here and nowhere else, so the
 * scope refusal gets its own code while every other backend sentence is passed
 * through as a plain refusal. An error-less refusal still gets a sentence, so a
 * caller can always show something.
 *
 * ## Visibility is re-checked, not assumed
 *
 * Search results are produced by whichever engine answered, and the surface may
 * know of agents or conversations the caller may no longer see. The host can
 * inject a re-check through `canSee`; it runs once per decoded hit and a hit it
 * does not accept is dropped (and counted). With no hook every hit passes, and a
 * hook that throws hides the hit rather than failing the search.
 *
 * The two readers this module decodes with (`readRecord`, `readText`) live beside
 * the request vocabulary and are imported, not copied: "a non-empty string" is
 * one definition on both sides of one search.
 */

import {
  MESSAGE_SEARCH_MAX_DATE_CHARS,
  MESSAGE_SEARCH_MAX_ID_CHARS,
  readRecord,
  readText,
} from "./message-search-query.js";

/** Longest `message_type` token this module mirrors; longer values read as `null`. */
const MESSAGE_SEARCH_MAX_TYPE_CHARS = 64;

/**
 * The token the engine puts in front of a refusal that names no searchable
 * scope, as in `invalid_scope: message_search requires runtime.agent_id, ...`.
 *
 * It is a documented machine-readable prefix on this one command, not prose:
 * the handler writes it so a client can tell "you sent an unscoped request"
 * apart from every other backend failure without matching the rest of a
 * sentence.
 */
export const MESSAGE_SEARCH_INVALID_SCOPE = "invalid_scope";

/** The sentence shown for a refusal the engine sent without a reason. */
const REFUSAL_FALLBACK_TEXT = "The engine refused the search without a reason.";

/* ------------------------------------------------------------------------- */
/* What the caller reads                                                     */
/* ------------------------------------------------------------------------- */

/**
 * The one identity a hit is addressed by: agent, conversation, message.
 *
 * Kept as a triple because that is the unit both a visibility decision and a
 * navigation target need; each id alone is ambiguous across agents.
 */
export interface MessageSearchTriple {
  readonly agentId: string;
  readonly conversationId: string;
  readonly messageId: string;
}

/** One decoded result, with the engine's element kept untouched. */
export interface MessageSearchHit {
  /** The agent, conversation and message this hit belongs to. */
  readonly triple: MessageSearchTriple;
  /** The message's own creation time, in the engine's string form. */
  readonly createdAt: string;
  /** The message kind token, or `null` when the element carried none. */
  readonly messageType: string | null;
  /** The untouched result element, so a future field stays reachable. */
  readonly raw: unknown;
}

/** One successful search: the hits plus what the decode had to leave out. */
export interface MessageSearchReading {
  /** The hits, in the engine's order. */
  readonly hits: readonly MessageSearchHit[];
  /** `true` when nothing survived, which is a successful answer with no match. */
  readonly empty: boolean;
  /** Results removed by the injected visibility re-check. */
  readonly hidden: number;
  /** Results dropped because they named no agent or no conversation. */
  readonly unattributed: number;
}

/* ------------------------------------------------------------------------- */
/* The decoded answer                                                        */
/* ------------------------------------------------------------------------- */

/** Why a response could not be decoded. */
export type MessageSearchDecodeProblem = "payload" | "results" | "element";

/** The engine's refusal, split into the one documented token and everything else. */
export interface MessageSearchRefusal {
  readonly code: "invalid-scope" | "refused";
  readonly message: string;
}

/** One decoded response. */
export type MessageSearchDecoded =
  | {
      readonly kind: "results";
      readonly hits: readonly MessageSearchHit[];
      readonly unattributed: number;
    }
  | { readonly kind: "refused"; readonly refusal: MessageSearchRefusal }
  | { readonly kind: "unreadable"; readonly problem: MessageSearchDecodeProblem };

/** What one result element turned out to be. */
type SearchResultRead =
  | { readonly kind: "hit"; readonly hit: MessageSearchHit }
  | { readonly kind: "unattributed" }
  | { readonly kind: "malformed" };

/**
 * Read one result element.
 *
 * `message_id` and `created_at` are required by the result shape: an element
 * missing either cannot be addressed or placed, so it is malformed and refuses
 * the answer. The two scope ids are nullable on the wire, so a result without
 * them is not malformed - it is unattributable, and the caller decides what to
 * do with the count.
 *
 * @param value the raw element
 * @returns the hit, the unattributed verdict, or the malformed verdict
 */
function readSearchResult(value: unknown): SearchResultRead {
  const record = readRecord(value);

  if (record === null) {
    return { kind: "malformed" };
  }

  const messageId = readText(record["message_id"], MESSAGE_SEARCH_MAX_ID_CHARS);
  const createdAt = readText(record["created_at"], MESSAGE_SEARCH_MAX_DATE_CHARS);

  if (messageId === null || createdAt === null) {
    return { kind: "malformed" };
  }

  const agentId = readText(record["agent_id"], MESSAGE_SEARCH_MAX_ID_CHARS);
  const conversationId = readText(record["conversation_id"], MESSAGE_SEARCH_MAX_ID_CHARS);

  if (agentId === null || conversationId === null) {
    return { kind: "unattributed" };
  }

  const messageType = readText(record["message_type"], MESSAGE_SEARCH_MAX_TYPE_CHARS);

  return {
    kind: "hit",
    hit: {
      triple: { agentId, conversationId, messageId },
      createdAt,
      messageType,
      raw: value,
    },
  };
}

/**
 * Whether a refusal sentence carries the documented scope token.
 *
 * Only the prefix is matched, exactly as the handler writes it: the rest of the
 * sentence is the engine's prose and is never parsed.
 *
 * @param message the engine's refusal text
 * @returns `true` for the scope refusal
 */
function isInvalidScopeMessage(message: string): boolean {
  return (
    message === MESSAGE_SEARCH_INVALID_SCOPE ||
    message.startsWith(`${MESSAGE_SEARCH_INVALID_SCOPE}:`)
  );
}

/**
 * Decode one response body.
 *
 * `response` is the payload the transport answered with - the frame minus its
 * envelope fields, so `{ success, results, error? }`. A caller that passes the
 * whole frame still decodes: the members this module reads are the same either
 * way, and unknown members are ignored.
 *
 * @param response the response payload as sent
 * @returns the hits and the unattributed count, the engine's refusal, or the
 *          member that could not be read
 */
export function decodeMessageSearchResponse(response: unknown): MessageSearchDecoded {
  try {
    const payload = readRecord(response);

    if (payload === null) {
      return { kind: "unreadable", problem: "payload" };
    }

    const success = payload["success"];

    if (typeof success !== "boolean") {
      return { kind: "unreadable", problem: "payload" };
    }

    if (!success) {
      const rawError = payload["error"];
      const message =
        typeof rawError === "string" && rawError.trim() !== "" ? rawError : REFUSAL_FALLBACK_TEXT;

      return {
        kind: "refused",
        refusal: {
          code: isInvalidScopeMessage(message) ? "invalid-scope" : "refused",
          message,
        },
      };
    }

    const rawResults = payload["results"];

    if (!Array.isArray(rawResults)) {
      return { kind: "unreadable", problem: "results" };
    }

    const hits: MessageSearchHit[] = [];
    let unattributed = 0;

    for (const raw of rawResults) {
      const read = readSearchResult(raw);

      if (read.kind === "malformed") {
        // One unreadable element refuses the answer: a list with a hole would
        // read as complete while being wrong for exactly the hit that was lost.
        return { kind: "unreadable", problem: "element" };
      }

      if (read.kind === "unattributed") {
        unattributed += 1;
        continue;
      }

      hits.push(read.hit);
    }

    return { kind: "results", hits, unattributed };
  } catch {
    // A member behind a throwing accessor is unreadable data, not a crash here.
    return { kind: "unreadable", problem: "payload" };
  }
}

/* ------------------------------------------------------------------------- */
/* Visibility                                                                */
/* ------------------------------------------------------------------------- */

/**
 * Keep the hits the injected re-check accepts.
 *
 * A hook that throws hides its hit instead of failing the search: the hook is a
 * policy answer, and a policy that cannot answer must not show the message.
 *
 * @param hits the decoded hits
 * @param canSee the injected re-check, if any
 * @returns the visible hits and the count that was dropped
 */
export function applyMessageSearchVisibility(
  hits: readonly MessageSearchHit[],
  canSee: ((hit: MessageSearchHit) => boolean) | undefined,
): { readonly hits: readonly MessageSearchHit[]; readonly hidden: number } {
  if (canSee === undefined) {
    return { hits, hidden: 0 };
  }

  const visible: MessageSearchHit[] = [];
  let hidden = 0;

  for (const hit of hits) {
    let shown = false;

    try {
      shown = canSee(hit) === true;
    } catch {
      shown = false;
    }

    if (shown) {
      visible.push(hit);
    } else {
      hidden += 1;
    }
  }

  return { hits: visible, hidden };
}
