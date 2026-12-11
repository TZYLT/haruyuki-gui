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

import type { HiddenTargetMatch, HiddenTargetMiss } from "./provenance.js";
import type {
  HiddenConversationRecord,
  HiddenConversationSummary,
  HiddenListResult,
  HiddenOriginFilter,
  HiddenReadResult,
  RecallFailure,
} from "./types.js";

/** The classification used when an answer falls outside the requested scope. */
export const HIDDEN_SCOPE_MISMATCH = "HIDDEN_SCOPE_MISMATCH";

/**
 * The classification used when a "load more" answer carried no new row.
 *
 * It is not a transport failure: the host answered, so the list stays on screen
 * and only the control says why it could not go further.
 */
export const HIDDEN_PAGE_STALLED = "HIDDEN_PAGE_STALLED";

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

/** The record an entry asked this mount to open, as far as the panel knows it. */
export type HiddenTargetState =
  | { readonly kind: "none" }
  | { readonly kind: "resolving" }
  | {
      readonly kind: "selected";
      readonly conversationId: string;
      readonly matchedBy: HiddenTargetMatch;
    }
  | { readonly kind: "missing"; readonly miss: HiddenTargetMiss };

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
  /** The cursor the last page reported, or `null` when the list ended. */
  readonly nextCursor: string | null;
  /** Whether an additional page is being read. */
  readonly loadingMore: boolean;
  /** Why the last "load more" could not add a row, or `null`. */
  readonly loadMoreFailure: RecallFailure | null;
  /** Which origins the list shows. */
  readonly originFilter: HiddenOriginFilter;
  /** The record an entry asked for, or `none` when this mount is not a landing. */
  readonly target: HiddenTargetState;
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
    nextCursor: null,
    loadingMore: false,
    loadMoreFailure: null,
    originFilter: "all",
    target: { kind: "none" },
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

/** The cursor a list answer reports, or `null` when it reported none. */
export function nextCursorOf(result: HiddenListResult): string | null {
  return result.ok ? (result.nextCursor ?? null) : null;
}

/** One appended page's outcome: the list to draw, how many rows it added, and why not. */
export interface HiddenPageAppend {
  /** The list after the page, unchanged when nothing could be added. */
  readonly list: HiddenListState;
  /** Rows the page contributed; `0` means the control cannot go further. */
  readonly added: number;
  /** The failure to show beside the control, or `null` when the page added rows. */
  readonly failure: RecallFailure | null;
}

/**
 * Fold one more page into the list already drawn.
 *
 * The rows are appended in the engine's order and an id already on screen is
 * skipped, because a backend that ignores the cursor answers with the page just
 * read. A page that adds nothing is reported as a stalled cursor: the list stays
 * and the control says why, instead of drawing the same records twice or reading
 * the same page forever.
 *
 * @param agentId the agent that was asked about
 * @param current the list already drawn
 * @param page the answer for the next page
 * @returns the list to draw, the rows added, and any failure to show
 */
export function appendedHiddenListState(
  agentId: string,
  current: HiddenListState,
  page: HiddenListResult,
): HiddenPageAppend {
  if (!page.ok) return { list: current, added: 0, failure: page.error };

  if (page.conversations.some((conversation) => conversation.agentId !== agentId)) {
    return { list: { kind: "error", error: scopeMismatch() }, added: 0, failure: null };
  }

  const drawn =
    current.kind === "ready" ? current.conversations : current.kind === "empty" ? [] : null;

  if (drawn === null) return { list: current, added: 0, failure: null };

  const seen = new Set(drawn.map((conversation) => conversation.id));
  const added = page.conversations.filter((conversation) => !seen.has(conversation.id));

  if (added.length === 0) {
    return {
      list: current,
      added: 0,
      failure: { code: HIDDEN_PAGE_STALLED, message: "" },
    };
  }

  return {
    list: { kind: "ready", conversations: [...drawn, ...added] },
    added: added.length,
    failure: null,
  };
}
