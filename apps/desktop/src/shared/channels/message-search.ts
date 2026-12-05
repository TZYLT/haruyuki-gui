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

/** One agent a multi-agent search could not read, and the host's sentence why. */
export interface MessageSearchCoverageFailure {
  /** The agent that did not answer, in the engine's own id. */
  readonly agentId: string;
  /** The engine's or host's sentence for that agent; drawn verbatim. */
  readonly message: string;
}

/**
 * Which agents a multi-agent search actually covered.
 *
 * A search over a chosen set is one call per agent, so some may answer while
 * others are refused. The reading still carries the rows that were produced and
 * this record travels beside them: presenting a partial answer as the whole one
 * is the one thing a multi-agent search must never do.
 */
export interface MessageSearchCoverage {
  /** Every agent the query was sent for, in the applied scope's order. */
  readonly requested: readonly string[];
  /** The agents whose search returned a reading, in request order. */
  readonly answered: readonly string[];
  /** The agents whose search failed, with the host's sentence for each. */
  readonly failed: readonly MessageSearchCoverageFailure[];
}

/** One successful reading; `empty` is an answer with nothing in it, not a failure. */
export interface MessageSearchReading {
  readonly hits: readonly unknown[];
  readonly empty: boolean;
  /** Results the action's visibility re-check removed. */
  readonly hidden: number;
  /** Results dropped because they named no agent or no conversation. */
  readonly unattributed: number;
  /**
   * Which agents answered, when the applied scope covered a chosen set.
   *
   * Absent for a single-agent search: there is nothing to compare, and a
   * coverage line naming one agent would repeat the scope sentence.
   */
  readonly coverage?: MessageSearchCoverage;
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
  "scope-unavailable",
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

/* ------------------------------------------------------------------------- */
/* The restricted-scope frames                                               */
/* ------------------------------------------------------------------------- */

/**
 * One agent a restricted widening may cover.
 *
 * The rows come from the host's own listing of the engine home in force, never
 * from anything the page saw earlier: the page may only offer agents the host
 * proved it may search.
 */
export interface MessageSearchScopeAgent {
  /** The engine's id for the agent; the identity a chosen set names. */
  readonly id: string;
  /** The engine's display name, falling back to the id when it named none. */
  readonly name: string;
  /** The agent's own description, when the engine reported one. */
  readonly description?: string;
}

/** The page asks which agents a restricted widening could cover. */
export interface MessageSearchScopeListRequest {
  readonly kind: "scope.list";
  /** The pane claim every search family request presents. */
  readonly claim: MessageSearchClaim;
}

/** The page asks to apply a chosen set; the host confirms it with the reader. */
export interface MessageSearchScopeChooseRequest {
  readonly kind: "scope.choose";
  readonly claim: MessageSearchClaim;
  /** The whole selection, in the order the reader made it. Never empty. */
  readonly agentIds: readonly string[];
}

/** The page asks whether one result may still be opened. */
export interface MessageSearchScopeOpenRequest {
  readonly kind: "scope.open";
  readonly claim: MessageSearchClaim;
  /** The agent the row names. */
  readonly agentId: string;
  /** The conversation the row names. */
  readonly conversationId: string;
  /** The message the row names. */
  readonly messageId: string;
}

/** Every frame of the restricted-scope family. */
export type MessageSearchScopeRequest =
  MessageSearchScopeListRequest | MessageSearchScopeChooseRequest | MessageSearchScopeOpenRequest;

/** The host's answer to a listing request. */
export type MessageSearchScopeListReply =
  | {
      readonly ok: true;
      /** Every agent the current home listed, verified against the connection. */
      readonly agents: readonly MessageSearchScopeAgent[];
      /** The chosen set applied now; empty when the pane's single agent runs. */
      readonly selected: readonly string[];
    }
  | {
      readonly ok: false;
      /** Which refusal this is; the page branches on `message` only. */
      readonly code: MessageSearchFailureCode;
      /** The host's own sentence; never empty. */
      readonly message: string;
    };

/** The host's answer to one request to change the applied scope. */
export type MessageSearchScopeChooseReply =
  | {
      readonly ok: true;
      /** Whether the applied scope moved; `false` is a cancel or an unchanged set. */
      readonly changed: boolean;
      /** The chosen set applied after this answer, in the host's order. */
      readonly selected: readonly string[];
      /** The host's own sentence for a refusal, or `null`. */
      readonly message: string | null;
    }
  | {
      readonly ok: false;
      /** Which refusal this is; the page branches on `message` only. */
      readonly code: MessageSearchFailureCode;
      /** The host's own sentence; never empty. */
      readonly message: string;
    };

/** The host's answer to one request to open a result. */
export type MessageSearchScopeOpenReply =
  | { readonly ok: true }
  | {
      readonly ok: false;
      /** Which refusal this is; the page branches on `message` only. */
      readonly code: MessageSearchFailureCode;
      /** The host's own sentence; never empty. */
      readonly message: string;
    };

/** The runtime-declared message-search route. */
export const MESSAGE_SEARCH_CHANNEL = "bridge:control.message-search.run";
