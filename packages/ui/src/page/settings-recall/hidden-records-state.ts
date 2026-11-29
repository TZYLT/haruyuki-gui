/**
 * The hidden-record state vocabulary and the guards that keep a record to its
 * own agent.
 *
 * ## Why the guard refuses instead of filtering
 *
 * The engine filters a conversation list by the `agent_id` in the query, not by
 * the connection, and reads by conversation id are not agent-scoped at all. A
 * caller that asks for one agent and receives a row for another has a scope bug
 * somewhere above this panel. Dropping the row would hide that bug and leave a
 * shorter list that still looks trustworthy; refusing the whole answer says
 * plainly that nothing was drawn. The panel shows the refusal with the same
 * weight as a read failure, because that is what it is.
 *
 * ## Why the request id is checked too
 *
 * A record whose agent matches but whose id is not the one selected is the same
 * class of mistake: an answer to a different question. It is refused with the
 * same sentence rather than drawn under the selected title.
 */

import type {
  HiddenConversationRecord,
  HiddenConversationSummary,
  HiddenListResult,
  HiddenReadResult,
  RecallFailure,
} from "./types.js";

/** The classification used when an answer falls outside the requested scope. */
export const HIDDEN_SCOPE_MISMATCH = "HIDDEN_SCOPE_MISMATCH";

/** The list as the panel draws it. */
export type HiddenListState =
  | { readonly kind: "no-agent" }
  | { readonly kind: "loading" }
  | { readonly kind: "empty" }
  | { readonly kind: "ready"; readonly conversations: readonly HiddenConversationSummary[] }
  | { readonly kind: "error"; readonly error: RecallFailure };

/** One record as the panel draws it. */
export type HiddenTranscriptState =
  | { readonly kind: "idle" }
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly conversation: HiddenConversationRecord }
  | { readonly kind: "error"; readonly error: RecallFailure };

/** The state the hidden-record panel draws. */
export interface HiddenRecordsState {
  /** The agent id this state belongs to. */
  readonly scopeKey: string;
  /** The list, or the reason there is no list. */
  readonly list: HiddenListState;
  /** The selected record, or the reason there is none. */
  readonly transcript: HiddenTranscriptState;
  /** The selected conversation id, or `null`. */
  readonly selectedId: string | null;
  /** Whether the list request is in flight. */
  readonly listBusy: boolean;
  /** Whether a record request is in flight. */
  readonly readBusy: boolean;
}

/**
 * The state before an agent's records are read.
 *
 * An empty agent id is not a request: the host has not selected an agent, so
 * there is no scope to ask about and the panel says so instead of listing
 * whatever the engine happens to return without a filter.
 *
 * @param agentId the selected agent id, possibly empty
 * @returns the initial state
 */
export function initialHiddenRecordsState(agentId: string): HiddenRecordsState {
  return {
    scopeKey: agentId,
    list: agentId === "" ? { kind: "no-agent" } : { kind: "loading" },
    transcript: { kind: "idle" },
    selectedId: null,
    listBusy: agentId !== "",
    readBusy: false,
  };
}

/**
 * Build the refusal used for an out-of-scope answer.
 *
 * @returns a failure whose code the panel recognises
 */
function scopeMismatch(): RecallFailure {
  return { code: HIDDEN_SCOPE_MISMATCH, message: "" };
}

/**
 * Accept a list answer only when every row belongs to the requested agent.
 *
 * @param agentId the agent that was asked about
 * @param result the host's answer
 * @returns a drawable list state, never a partially filtered list
 */
export function hiddenListStateOf(agentId: string, result: HiddenListResult): HiddenListState {
  if (!result.ok) {
    return { kind: "error", error: result.error };
  }

  if (result.conversations.some((conversation) => conversation.agentId !== agentId)) {
    return { kind: "error", error: scopeMismatch() };
  }

  return result.conversations.length === 0
    ? { kind: "empty" }
    : { kind: "ready", conversations: result.conversations };
}

/**
 * Accept a record only when it is the requested conversation of the requested
 * agent.
 *
 * @param agentId the agent that was asked about
 * @param conversationId the conversation that was asked for
 * @param result the host's answer
 * @returns a drawable record state
 */
export function hiddenTranscriptStateOf(
  agentId: string,
  conversationId: string,
  result: HiddenReadResult,
): HiddenTranscriptState {
  if (!result.ok) {
    return { kind: "error", error: result.error };
  }

  const { conversation } = result;

  if (conversation.agentId !== agentId || conversation.id !== conversationId) {
    return { kind: "error", error: scopeMismatch() };
  }

  return { kind: "ready", conversation };
}
