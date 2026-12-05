/**
 * What the shared search body is handed.
 *
 * The body draws; it does not search. Every value below arrives through props
 * from the page that owns the transport, so the same component runs in both
 * shells without either one teaching it how to reach an engine. The split is
 * deliberate: the data plane that builds the request, decodes the answer and
 * re-checks visibility lives in `@haruyuki/core`, and a body that also fetched
 * would be a second caller of that plane with a second set of failure rules.
 *
 * ## The reading is post-recheck
 *
 * {@link SearchPageReading.hits} is the list that already passed the host's
 * visibility re-check. The count that did not pass travels beside it instead of
 * being dropped silently: a search that hides results without saying so reads
 * as a search that found fewer results than it did. The body therefore renders
 * exactly what it is handed and prints the filtered and unattributed counts as
 * their own sentences.
 *
 * ## Time is the engine's string
 *
 * `createdAt` is forwarded verbatim. The body has no clock, no locale and no
 * timezone rule of its own; formatting it here would make two shells disagree
 * about one timestamp, so the string the engine sent is the string a reader
 * sees.
 */

import type { SearchTranslate } from "./copy.js";

/** One message a search matched, in the terms the body draws it. */
export interface SearchPageHit {
  /** The agent that owns the message. */
  readonly agentId: string;
  /** The conversation inside that agent. */
  readonly conversationId: string;
  /** The message itself; the leaf of the triple every hit is addressed by. */
  readonly messageId: string;
  /** The engine's creation time for the message, unchanged. */
  readonly createdAt: string;
  /**
   * The visible text of the message, already narrowed by the host.
   *
   * A search result is a whole message on the wire, not a projection, so only
   * the host can decide which part of it a result row should show.
   */
  readonly snippet: string;
}

/** One successful search, in the shape the body draws. */
export interface SearchPageReading {
  /** Hits that passed the host's visibility re-check, in the engine's order. */
  readonly hits: readonly SearchPageHit[];
  /** Hits the re-check dropped; drawn as one separate sentence. */
  readonly hidden: number;
  /**
   * Results dropped because they named no agent or no conversation.
   *
   * They can be neither scoped nor placed, but their loss is still printed: a
   * silent subtraction is the same lie as a silent filter.
   */
  readonly unattributed: number;
}

/** Why a search did not produce a reading. */
export type SearchPageFailureKind = "error" | "refused";

/** One failed search. */
export interface SearchPageFailure {
  /** `refused` when the engine answered with its own refusal, `error` otherwise. */
  readonly kind: SearchPageFailureKind;
  /**
   * The engine's own sentence, drawn verbatim.
   *
   * This is the one string the body never rewrites: a timeout, a broken channel
   * and a rejected scope are different facts, and paraphrasing them here would
   * erase the distinction the engine already made.
   */
  readonly message: string;
}

/**
 * What the page is doing, as one closed union.
 *
 * A discriminated union rather than a bag of booleans: `loading` with a stale
 * `reading` beside it, or `failed` with results still on screen, are states the
 * type system can reject instead of states a reader has to explain.
 *
 * An empty answer is not a separate kind. `results` with no hits is a
 * successful search that matched nothing, and the body draws the empty state
 * from the reading itself, so a page cannot report "empty" and "results" at the
 * same time.
 */
export type SearchPageState =
  | { readonly kind: "idle" }
  | { readonly kind: "loading"; readonly query: string }
  | { readonly kind: "results"; readonly reading: SearchPageReading }
  | { readonly kind: "failed"; readonly failure: SearchPageFailure };

/** One thing a reader asked for. */
export interface SearchPageRequest {
  /** The query exactly as typed. The host validates and forwards it. */
  readonly query: string;
  /**
   * `true` only when the caller explicitly widened the scope.
   *
   * The body never infers this: the value is whatever the host passed in
   * {@link SearchPageBodyProps.allAgents}, which defaults to `false`.
   */
  readonly allAgents: boolean;
}

/** Props of the shared search body. */
export interface SearchPageBodyProps {
  /** Injected translator. No sentence is typed into the component itself. */
  readonly t: SearchTranslate;
  /** What the page is doing. The host owns this state. */
  readonly state: SearchPageState;
  /**
   * Whether the caller explicitly asked to search every agent.
   *
   * Omitted means this agent only. The body neither defaults it to `true` nor
   * offers a way to widen on its own: the host decides, states the decision in
   * visible text, and passes the same value into every request.
   */
  readonly allAgents?: boolean;
  /** Called when the reader submits a non-blank query. */
  readonly onSearch: (request: SearchPageRequest) => void;
  /** Retry the failed search, when the host can offer one. */
  readonly onRetry?: () => void;
  /**
   * Open the conversation one result belongs to, when the host can.
   *
   * The hit is passed through with its triple untouched, so the host receives
   * exactly the identifiers the engine reported. Omitted means this build has
   * nowhere to send an open: the body then keeps the results region as its only
   * focusable box and draws no open hint, because a row that announces an action
   * nothing can perform is worse than a row that announces nothing.
   */
  readonly onOpenHit?: (hit: SearchPageHit) => void;
}
