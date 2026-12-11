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

/** One agent a multi-agent search could not read, and the host's account of why. */
export interface SearchPageCoverageFailure {
  /** The agent that did not answer, in the engine's own id. */
  readonly agentId: string;
  /** The host's sentence for that agent; drawn verbatim. */
  readonly message: string;
}

/**
 * Which agents a multi-agent search actually covered.
 *
 * A search that names several agents can be answered by some of them and refused
 * by others. The reading still carries the rows that were produced, and this
 * record travels beside them so the page can say which agents answered and which
 * did not: presenting a partial reading as the whole answer is the one thing a
 * fan-out must never do.
 */
export interface SearchPageCoverage {
  /**
   * Every agent the query was sent for, in the applied scope's order.
   *
   * This is the list the reader confirmed when the scope was applied, not the
   * list the home holds now: an agent created afterwards is not in it, and the
   * page never adds one.
   */
  readonly requested: readonly string[];
  /** The agents whose search returned a reading, in request order. */
  readonly answered: readonly string[];
  /** The agents whose search failed, with the host's sentence for each. */
  readonly failed: readonly SearchPageCoverageFailure[];
}

/** What one confirmed agent's own outcome was. */
export type SearchPageCoverageState =
  /** The agent answered and its matching messages are on screen. */
  | "with-hits"
  /** The agent answered and none of its messages matched. */
  | "no-hits"
  /** The query was never sent for this agent, or its answer failed. */
  | "not-searched";

/** One confirmed agent's coverage, as the page states it. */
export interface SearchPageCoverageRow {
  /** The agent, in the engine's own id. */
  readonly agentId: string;
  /** Which of the three outcomes this agent had. */
  readonly state: SearchPageCoverageState;
  /** How many rows the merged reading carries for this agent. */
  readonly hitCount: number;
  /**
   * The host's sentence for an agent that was not searched.
   *
   * Absent when the host did not report one: the page then says the reason is
   * unreported instead of inventing a cause.
   */
  readonly reason?: string;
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
  /**
   * Which agents actually answered, when the search covered more than one.
   *
   * Absent for a single-agent search: there is nothing to compare, and a
   * coverage line naming one agent would repeat the scope sentence. Present
   * whenever the host ran one query per agent and merged the answers.
   */
  readonly coverage?: SearchPageCoverage;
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
  /**
   * The lower time bound, when the reader narrowed the result range.
   *
   * The value is the engine's own `start_date` spelling, forwarded unchanged:
   * the page parses no clock and states no second rule for what a date means.
   * The host proves it parses and that the pair is ordered before sending, so a
   * malformed or reversed pair is refused rather than widened silently.
   */
  readonly startDate?: string;
  /**
   * The upper time bound, when the reader narrowed the result range.
   *
   * `startDate` and this field are one range as the engine defines it: a pair
   * that agrees exactly is a legal one-instant window, and only the engine
   * decides whether an endpoint falls inside it. Absent means the engine applies
   * its own upper end; neither the page nor the client substitutes a clock value.
   */
  readonly endDate?: string;
}

/**
 * One agent a restricted widening may cover.
 *
 * The rows come from the host's own listing of the engine home in force, never
 * from anything the page saw earlier, so a selector can only offer agents this
 * window was able to prove it may search.
 */
export interface SearchPageAgentOption {
  /** The engine's id for the agent; the identity a chosen set names. */
  readonly id: string;
  /** The engine's display name, falling back to the id when it named none. */
  readonly name: string;
  /** The agent's own description, when the engine reported one. */
  readonly description?: string;
}

/**
 * The restricted-set control's view, as the host reported it.
 *
 * `status` is the whole state machine a reader meets: no list was asked for yet,
 * the host is reading one, the list is on screen, or it cannot be produced. The
 * host's sentences travel in `message` and are drawn verbatim, like every other
 * failure in this family -- the page never invents a reason.
 */
export interface SearchPageAgentChoices {
  /** Where the selector is in its own small lifecycle. */
  readonly status: "idle" | "loading" | "listed" | "unavailable";
  /** The host-verified agents a widening could cover; empty until `listed`. */
  readonly agents: readonly SearchPageAgentOption[];
  /**
   * The restricted set currently applied, in the host's order.
   *
   * Empty when the applied scope is the single agent this panel was opened for:
   * a chosen set is only ever what the host confirmed, never a page-side guess.
   */
  readonly selected: readonly string[];
  /** The host's sentence for an unavailable list or a refused change. */
  readonly message: string | null;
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
  /**
   * The restricted-set control's state, when this host can widen to a set.
   *
   * Omitted means the build has no such control and the body draws exactly what
   * it drew before this prop existed. The body lists only what it is handed:
   * every agent shown here was verified by the host, and pressing apply only
   * *requests* the set -- the host confirms it with the reader before anything
   * changes.
   */
  readonly agentChoices?: SearchPageAgentChoices;
  /** Ask the host for the agents a restricted widening could cover. */
  readonly onLoadAgents?: () => void;
  /**
   * Ask the host to widen the applied scope to the named agents.
   *
   * The full selection is passed every time, so the host can name every agent in
   * its confirmation. Nothing changes until the reader confirms there; a
   * cancel is not a partial change.
   */
  readonly onChooseAgents?: (agentIds: readonly string[]) => void;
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
