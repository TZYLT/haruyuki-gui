/**
 * The message-search route.
 *
 * One channel rather than a pair: the page asks for one search and the main
 * process answers once with a reading or a classified refusal. Nothing is pushed
 * afterwards, because a search is a question about the index at a moment, not a
 * subscription to it.
 *
 * The name lives here, beside the other domain declarations, because the preload
 * allowlist, the main-process registrar and the renderer's call must name one
 * string. The registrar in `main/runtime/message-search-ipc.ts` declares the
 * same literal so it can be tested without this catalogue; the channel test
 * asserts the two are equal, and the allowlist is what makes the name reachable
 * from the page at all.
 *
 * The request and reply shapes are declared beside the name for the same reason
 * the conversation channels declare theirs: the main process answers this one,
 * the renderer asks it, and neither side may value-import the Node package that
 * owns the search.
 */

/** The one search mode an unknown value is never coerced into. */
export type MessageSearchMode = "fts" | "vector" | "hybrid";

/** The claim a pane presents: the token and the pair it was issued for. */
export interface MessageSearchClaim {
  /** The opaque value the pane's own bind returned. */
  readonly token: string;
  readonly agentId: string;
  readonly conversationId: string;
}

/**
 * One search request, in the spelling the main process decodes.
 *
 * `all_agents` is never defaulted: it is present only when the caller stated it,
 * and only a literal `true` asks for the widening the host must also grant.
 */
export interface MessageSearchRequest {
  readonly query: string;
  readonly search_mode?: MessageSearchMode;
  readonly limit?: number;
  readonly start_date?: string;
  readonly end_date?: string;
  /** The one explicit widening; absent means "this pane's agent only". */
  readonly all_agents?: boolean;
  readonly claim: MessageSearchClaim;
}

/** One successful reading; `empty` is an answer with nothing in it, not a failure. */
export interface MessageSearchReading {
  readonly hits: readonly unknown[];
  readonly empty: boolean;
  /** Results the action's visibility re-check removed. */
  readonly hidden: number;
  /** Results dropped because they named no agent or no conversation. */
  readonly unattributed: number;
}

/** The failure codes the main process can answer with. */
export const MESSAGE_SEARCH_FAILURE_CODES = [
  "invalid-request",
  "not-claimed",
  "claim-mismatch",
  "all-agents-not-authorized",
  "invalid-scope",
  "refused",
  "timeout",
  "disconnected",
  "unreadable-answer",
  "transport-failed",
  "stale",
] as const;

/** One code from {@link MESSAGE_SEARCH_FAILURE_CODES}. */
export type MessageSearchFailureCode = (typeof MESSAGE_SEARCH_FAILURE_CODES)[number];

/**
 * One answer: a reading, or a classified failure with the engine's own words.
 *
 * `engineText` is `null` when the engine wrote nothing; it is shown as text and
 * never parsed for control flow.
 */
export type MessageSearchReply =
  | { readonly ok: true; readonly reading: MessageSearchReading }
  | {
      readonly ok: false;
      readonly code: MessageSearchFailureCode;
      readonly detail: string;
      readonly engineText: string | null;
    };

/** The runtime-declared message-search route. */
export const MESSAGE_SEARCH_CHANNEL = "bridge:control.message-search.run";
