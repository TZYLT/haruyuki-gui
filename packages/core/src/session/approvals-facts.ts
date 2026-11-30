/**
 * Reading one arrival: what a single entry says about a request, and nothing
 * else.
 *
 * Every reader here is total and inventing nothing. It reads the two spellings of
 * a request id, the engine's own answer options, and the identity the row belongs
 * to, and it answers `null` or an empty string rather than a made-up value when a
 * payload does not say. That rule is why the three readers are one module: the
 * three arrival paths in `approvals-paths.ts` must read a body the same way, or
 * the same request would be described differently depending on how it arrived.
 *
 * Boundary: no state, no table, no policy. Which arrival may conclude what is the
 * paths module's business; what one entry says is this one's.
 */

import type { ApprovalSuggestion } from "@haruyuki/protocol";

import { asRecord, readString } from "../merge/envelope.js";
import type { MergerChange } from "../merge/types.js";

/**
 * The descriptive facts one arrival carries.
 *
 * `toolName` is a string rather than a nullable field because the contract's
 * entity declares it non-nullable; an empty string is this layer's way of saying
 * the payload named no tool, and it is not a tool called "".
 */
export type ApprovalFacts = {
  readonly toolName: string;
  readonly input: Readonly<Record<string, unknown>>;
  readonly agentId: string;
  readonly conversationId: string;
  /**
   * When the request first appeared, or `null` when no arrival stated a time.
   *
   * There is no epoch default: an unstated stamp is not 1970, and a consumer
   * that sorts by it would read the unknown rows as the oldest requests ever
   * made. The table's own order is first appearance, which needs no timestamp.
   */
  readonly requestedAt: number | null;
  readonly toolCallId: string | null;
  /**
   * The engine's options, or `null` for "this arrival did not mention them".
   *
   * The distinction is load-bearing on a refresh. An empty array is a fact - the
   * engine looked and offered nothing - while a frame that never carries the key
   * says nothing at all, and collapsing the two would wipe the buttons on a path
   * that simply does not describe them (a replay entry that is a bare id, say).
   */
  readonly suggestions: readonly ApprovalSuggestion[] | null;
  readonly blockedPath: string | null;
};

/** A finite arrival time, or `null`. */
export function readTime(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * Read a `request_id` off a record, under either of the two names a producer
 * uses: a wire frame spells it `request_id`, while a caller that already unwrapped
 * a body may hand over `requestId`.
 *
 * @param record the entry to read
 * @returns the id, or `null` when the entry names none
 */
export function requestIdOf(record: Record<string, unknown>): string | null {
  return readString(record["request_id"]) ?? readString(record["requestId"]);
}

/**
 * The engine's own options out of one request body.
 *
 * A `permission_suggestions` list whose entries are not `{id, text}` strings is
 * dropped rather than repaired: a suggestion is the value to send back, so an
 * entry this layer had to guess at would be a button that answers something the
 * engine never offered.
 *
 * @param request the already-unwrapped `request` body
 * @returns the options in the engine's order, or `null` when the body carries no
 *   such key at all
 */
function suggestionsOf(request: Record<string, unknown>): readonly ApprovalSuggestion[] | null {
  const raw = request["permission_suggestions"];

  if (!Array.isArray(raw)) {
    return null;
  }

  const out: { readonly id: string; readonly text: string }[] = [];

  for (const entry of raw) {
    const record = asRecord(entry);
    const id = readString(record?.["id"]);
    const text = readString(record?.["text"]);

    if (id === null || text === null) {
      continue;
    }

    out.push(Object.freeze({ id, text }));
  }

  return Object.freeze(out);
}

/**
 * The request body out of one entry.
 *
 * A device snapshot nests the body one level down as each entry's `request`, and
 * a `control_request` frame does the same, so every path reads one shape here -
 * including the three fields that used to be dropped: the tool call the request
 * belongs to, the engine's own answer options, and the path it reports blocked.
 *
 * @param record the entry to read
 * @returns the tool and input, an empty string and an empty object when unnamed
 */
export function factsOf(record: Record<string, unknown>): {
  toolName: string;
  input: Readonly<Record<string, unknown>>;
  toolCallId: string | null;
  suggestions: readonly ApprovalSuggestion[] | null;
  blockedPath: string | null;
} {
  const request = asRecord(record["request"]);

  return {
    toolName: readString(request?.["tool_name"]) ?? "",
    input: Object.freeze(asRecord(request?.["input"]) ?? {}),
    toolCallId: readString(request?.["tool_call_id"]),
    suggestions: request === null ? null : suggestionsOf(request),
    blockedPath: readString(request?.["blocked_path"]),
  };
}

/**
 * Which agent and conversation an arrival belongs to.
 *
 * The entry's own fields win, then the envelope the merge layer resolved, then
 * the entry's nested `runtime`. An empty string is this layer's spelling of "no
 * identity was named" - the contract declares both non-nullable - so it is
 * skipped rather than used as an id.
 *
 * @param record the entry to read
 * @param change the change it arrived on
 * @returns the two ids, empty when nothing named them
 */
export function identityOf(
  record: Record<string, unknown>,
  change: MergerChange,
): { agentId: string; conversationId: string } {
  const runtime = asRecord(record["runtime"]);

  const agentId =
    readString(record["agent_id"]) ??
    readString(runtime?.["agent_id"]) ??
    (change.authorAgentId !== null && change.authorAgentId !== "" ? change.authorAgentId : null) ??
    (change.runtimeAgentId !== "" ? change.runtimeAgentId : null) ??
    "";

  const conversationId =
    readString(record["conversation_id"]) ??
    readString(runtime?.["conversation_id"]) ??
    change.conversationId;

  return { agentId, conversationId };
}
