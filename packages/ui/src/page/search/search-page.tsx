/**
 * The shared search page body.
 *
 * ## What this component owns, and what it refuses to own
 *
 * It owns the query field, the reading order of a result set, and the decisions
 * that belong to drawing: which state is on screen, how hits are grouped, and
 * which sentence reports a hidden count. It owns no transport, no clock and no
 * catalogue. The page that mounts it owns those: it passes a `t`, it performs
 * the search, and it hands back one {@link SearchPageState}.
 *
 * ## The states a reader meets
 *
 * - **Initial** — one sentence saying how to start, and nothing that looks like
 *   a result.
 * - **Loading** — the query is named and the shared skeleton announces the wait.
 * - **Results** — grouped by agent, then conversation, then message; each row
 *   shows its snippet and the engine's creation time.
 * - **Empty** — a successful search that matched nothing says so; it is not an
 *   error and must not read like one.
 * - **Failed** — a translated heading with the engine's own sentence beneath it,
 *   because a refusal, a timeout and a broken channel are different facts and
 *   only the engine's text preserves which one happened.
 *
 * ## The conditions a reader set are stated back
 *
 * An empty answer and a failed one both say what they were asked for: the query,
 * the scope and the date bounds. Reconstructing them from the form is work the
 * body can do, and a reader who widened the scope three searches ago should not
 * have to check a line above the results to know which agents were read. The
 * same request object the form submits is the one drawn back, so the repetition
 * cannot drift from what was sent.
 *
 * ## Dates are the reader's, and validity is the form's
 *
 * The two date fields are optional bounds forwarded exactly as typed: the page
 * parses no clock, converts nothing and states no second rule for what a date
 * means. What it does own is refusing a pair that cannot be sent -- a bound that
 * does not read as a date, or a start later than its end -- because the engine
 * would ignore an unreadable bound and silently widen the search to everything.
 * A rejected pair keeps both fields so the reader corrects one value instead of
 * retyping the range; a clear button empties both and the next request carries
 * no date at all.
 *
 * ## Widening is the caller's decision
 *
 * `allAgents` defaults to `false`, and the body never derives it from a missing
 * agent, a blank scope or a previous request. When the host does pass `true`,
 * the scope line above the results says so in visible text and every submitted
 * request carries the same `true`; the body offers no control that could widen
 * the search on its own. The restricted-set control can only *ask* the host for a
 * set -- one checked agent at a time, or every agent in the listing in one
 * request -- and the host decides whether the reader confirmed it.
 *
 * ## The confirmed list, once per agent
 *
 * A restricted reading carries coverage for the agents the scope named when it
 * was applied. The body states one row per agent: matched, searched without a
 * match, or not searched with the host's reason. An agent the home gained after
 * the confirmation is not in that list and is never implied by it.
 *
 * ## Visibility is reported, not re-applied
 *
 * `state.reading.hits` is already the post-recheck list. The body draws exactly
 * those rows and prints the filtered and unattributed counts beside them, so a
 * result the host hid does not become a result that never existed.
 *
 * ## What lives beside this file, and why
 *
 * The result region, the restricted-set control and the conditions block are
 * their own modules (`results.tsx`, `scope-control.tsx`, `conditions.tsx`). Each
 * is a projection with its own small state or none, and none of them reads the
 * host's transport; keeping them out of this file is what lets the body stay a
 * state machine -- one component that decides which of five states is on screen
 * -- instead of growing a section for every sentence.
 *
 * ## Keyboard, pointer and focus
 *
 * The field has a real `<label>`; Enter submits the form; a failed search never
 * clears what was typed, so the reader can correct the query instead of retyping
 * it. The results region is always a Tab stop, named by the injected catalogue.
 * When the host injects an opener, each result row is a second kind of Tab stop
 * and answers a pointer press with the same activation: Enter or Space on a
 * focused row, and one click on the row, hand its hit -- triple untouched -- to
 * that opener. Without an opener there are no per-row stops, no click handler
 * and no open hint, because a row that offers an action nothing can perform is a
 * lie told in focus order.
 * Text wraps instead of scrolling sideways, so a narrow window has one scroll
 * axis -- the page surface's -- and never a second one.
 */

import { useId, useState, type FormEvent, type ReactElement } from "react";

import { Button, EmptyState, ErrorState, Input, Skeleton } from "../../components/index.js";
import { PageSurface } from "../PageSurface.js";
import { SearchConditions } from "./conditions.js";
import { createSearchTranslator, SEARCH_DEFAULT_ONLY_KEYS, SEARCH_MESSAGE_KEYS } from "./copy.js";
import type { SearchTranslator } from "./copy.js";
import { readSearchDateRange } from "./dates.js";
import type { SearchDateProblem } from "./dates.js";
import { SearchCoverageNotes, SearchNotes, SearchResults } from "./results.js";
import { SearchScopeControl } from "./scope-control.js";
import { ensureSearchStyles } from "./styles.js";
import type {
  SearchPageBodyProps,
  SearchPageHit,
  SearchPageRequest,
  SearchPageState,
} from "./types.js";

/**
 * Draw the state the page is in.
 *
 * @param props the state, the translator, the optional retry and opener
 * @returns the body for that state
 */
function SearchStateBody({
  state,
  t,
  allAgents,
  restricted,
  request,
  covered,
  onRetry,
  onOpenHit,
}: {
  readonly state: SearchPageState;
  readonly t: SearchTranslator;
  readonly allAgents: boolean;
  readonly restricted: boolean;
  readonly request: SearchPageRequest | null;
  readonly covered: readonly string[];
  readonly onRetry: (() => void) | undefined;
  readonly onOpenHit: ((hit: SearchPageHit) => void) | undefined;
}): ReactElement {
  switch (state.kind) {
    case "idle":
      return (
        <EmptyState
          icon="search"
          title={t(SEARCH_MESSAGE_KEYS.idleTitle)}
          description={t(SEARCH_MESSAGE_KEYS.idleDescription)}
        />
      );

    case "loading":
      return (
        <>
          {/* The skeleton announces the wait; this line names what is being
              waited for. Two live regions for one wait would say two things. */}
          <p className="hz-search__status">
            {t(SEARCH_MESSAGE_KEYS.searching, { query: state.query })}
          </p>
          <Skeleton count={3} height={20} />
        </>
      );

    case "results":
      return (
        <>
          <SearchResults
            reading={state.reading}
            t={t}
            allAgents={allAgents}
            restricted={restricted}
            onOpenHit={onOpenHit}
          />
          {/* An empty answer states the conditions it answered: the heading
              says the query matched nothing, and these rows say what was asked. */}
          {state.reading.hits.length === 0 && request !== null ? (
            <SearchConditions request={request} covered={covered} t={t} />
          ) : null}
          <SearchCoverageNotes reading={state.reading} t={t} />
          <SearchNotes reading={state.reading} t={t} />
        </>
      );

    case "failed": {
      const title =
        state.failure.kind === "refused"
          ? t(SEARCH_MESSAGE_KEYS.refusedTitle)
          : t(SEARCH_MESSAGE_KEYS.errorTitle);

      return (
        <>
          <ErrorState
            title={title}
            detail={state.failure.message}
            // Spread rather than pass `undefined`: `exactOptionalPropertyTypes`
            // distinguishes "no retry" from "a retry whose value is undefined",
            // and only the caller having a handler may add the property.
            {...(onRetry === undefined ? {} : { onRetry })}
          />
          {/* The form keeps every condition it was submitted with; this states
              them beside the failure so a retry is a decision about known
              inputs rather than a repeat of an unremembered request. */}
          {request === null ? null : <SearchConditions request={request} covered={covered} t={t} />}
        </>
      );
    }
  }
}

/**
 * Render the shared search body.
 *
 * @param props injected translator, state, explicit widening and the callbacks
 * @returns the page surface with the search form and one state block
 */
export function SearchPageBody({
  t,
  state,
  allAgents = false,
  agentChoices,
  onLoadAgents,
  onChooseAgents,
  onSearch,
  onRetry,
  onOpenHit,
}: SearchPageBodyProps): ReactElement {
  ensureSearchStyles();

  // Every sentence below is drawn through this translator: the host's catalogue
  // answers the keys it declares, and the English defaults answer the rest, so a
  // surface never prints a key and never requires the catalogue to have gained
  // the new sentences first.
  const copy = createSearchTranslator(t);

  const fieldId = useId();
  // The draft is the component's own, and nothing below ever clears it: a
  // failed search must keep the words the reader already typed.
  const [draft, setDraft] = useState("");

  const startDateId = useId();
  const endDateId = useId();
  // Both date fields and their problem are the component's own. Like the query,
  // nothing clears them on a failed search: a retry repeats every condition.
  const [startDateDraft, setStartDateDraft] = useState("");
  const [endDateDraft, setEndDateDraft] = useState("");
  const [dateProblem, setDateProblem] = useState<SearchDateProblem | null>(null);
  // The request the last submit sent, drawn back beside an empty or failed
  // answer. `null` before the first submit, because a host-restored answer was
  // not sent by this form and has no conditions of its own to repeat.
  const [lastRequest, setLastRequest] = useState<SearchPageRequest | null>(null);

  /**
   * The agents the applied scope covers, when it is a chosen set rather than the
   * panel's own single agent.
   *
   * Two sources, in order: the set the host confirmed for this document, and --
   * on a document that has not been told yet -- the requested set a settled
   * multi-agent reading states. Neither is inferred: an empty list means the
   * default single-agent scope, which is what the existing sentence describes.
   *
   * @returns the covered agent ids, in the host's order
   */
  function restrictedAgents(): readonly string[] {
    if (agentChoices !== undefined && agentChoices.selected.length > 0) {
      return agentChoices.selected;
    }

    if (state.kind === "results" && state.reading.coverage !== undefined) {
      return state.reading.coverage.requested;
    }

    return [];
  }

  const covered = restrictedAgents();

  /**
   * Submit the field through the injected action.
   *
   * The query and the dates are checked here for one reason: a request the far
   * end would ignore is a request the reader believes was sent. A blank query is
   * not spent on a round trip, and a date pair that cannot be read or is
   * reversed stops before the action so the reader corrects it in place.
   *
   * @param event the form's submit event
   */
  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();

    // A blank query has nothing to search for; the data plane would refuse it,
    // so the surface does not spend a round trip learning that.
    if (draft.trim() === "") {
      return;
    }

    const dates = readSearchDateRange(startDateDraft, endDateDraft);

    if (!dates.ok) {
      setDateProblem(dates.problem);

      return;
    }

    setDateProblem(null);

    const request: SearchPageRequest = {
      // The query travels exactly as typed. Only the blank check trims, because
      // changing what was typed would change what the reader asked for.
      query: draft,
      allAgents,
      ...(dates.range.startDate === undefined ? {} : { startDate: dates.range.startDate }),
      ...(dates.range.endDate === undefined ? {} : { endDate: dates.range.endDate }),
    };

    setLastRequest(request);
    onSearch(request);
  };

  /**
   * Change one date field and drop a previous refusal.
   *
   * The problem is about the pair as submitted, so any edit makes it stale; the
   * next submit proves the pair again.
   *
   * @param setter the field's own setter
   * @param value the raw field value
   */
  const changeDate = (setter: (value: string) => void, value: string): void => {
    setter(value);
    setDateProblem(null);
  };

  /** Empty both bounds, so the next request carries no date condition. */
  const clearDates = (): void => {
    setStartDateDraft("");
    setEndDateDraft("");
    setDateProblem(null);
  };

  const toolbar = (
    <div className="hz-search__toolbar">
      <form className="hz-search__form" onSubmit={submit}>
        <div className="hz-search__field">
          <label className="hz-search__label" htmlFor={fieldId}>
            {copy(SEARCH_MESSAGE_KEYS.label)}
          </label>
          <Input id={fieldId} type="search" value={draft} onChange={setDraft} autoComplete="off" />
        </div>
        <Button type="submit">{copy(SEARCH_MESSAGE_KEYS.submit)}</Button>
        <div className="hz-search__dates">
          <div className="hz-search__field hz-search__date">
            <label className="hz-search__label" htmlFor={startDateId}>
              {copy(SEARCH_DEFAULT_ONLY_KEYS.dateStartLabel)}
            </label>
            <Input
              id={startDateId}
              type="date"
              value={startDateDraft}
              onChange={(value) => {
                changeDate(setStartDateDraft, value);
              }}
              invalid={dateProblem === "unreadable"}
            />
          </div>
          <div className="hz-search__field hz-search__date">
            <label className="hz-search__label" htmlFor={endDateId}>
              {copy(SEARCH_DEFAULT_ONLY_KEYS.dateEndLabel)}
            </label>
            <Input
              id={endDateId}
              type="date"
              value={endDateDraft}
              onChange={(value) => {
                changeDate(setEndDateDraft, value);
              }}
              invalid={dateProblem === "unreadable"}
            />
          </div>
          <Button
            variant="secondary"
            onClick={clearDates}
            disabled={startDateDraft.trim() === "" && endDateDraft.trim() === ""}
          >
            {copy(SEARCH_DEFAULT_ONLY_KEYS.dateClear)}
          </Button>
        </div>
      </form>
      {dateProblem === null ? null : (
        <p className="hz-search__note" role="alert" data-testid="search-date-error">
          {dateProblem === "reversed"
            ? copy(SEARCH_DEFAULT_ONLY_KEYS.dateReversed)
            : copy(SEARCH_DEFAULT_ONLY_KEYS.dateUnreadable)}
        </p>
      )}
      {/* The scope is stated in text, always. A widened search that only lived
          in a prop would be a search the reader cannot tell from a narrow one. */}
      <p className="hz-search__scope" data-all-agents={allAgents ? "true" : "false"}>
        {allAgents
          ? copy(SEARCH_MESSAGE_KEYS.scopeAllAgents)
          : covered.length > 0
            ? copy(SEARCH_MESSAGE_KEYS.scopeRestricted, { agents: covered.join(", ") })
            : copy(SEARCH_MESSAGE_KEYS.scopeAgent)}
      </p>
      {agentChoices === undefined ? null : (
        <SearchScopeControl
          choices={agentChoices}
          t={copy}
          onLoadAgents={onLoadAgents}
          onChooseAgents={onChooseAgents}
        />
      )}
    </div>
  );

  return (
    <PageSurface title={copy(SEARCH_MESSAGE_KEYS.title)} toolbar={toolbar} scroll="surface">
      <div
        className="hz-search"
        data-state={state.kind}
        aria-busy={state.kind === "loading" ? true : undefined}
      >
        <SearchStateBody
          state={state}
          t={copy}
          allAgents={allAgents}
          restricted={covered.length > 0}
          request={lastRequest}
          covered={covered}
          onRetry={onRetry}
          onOpenHit={onOpenHit}
        />
      </div>
    </PageSurface>
  );
}
