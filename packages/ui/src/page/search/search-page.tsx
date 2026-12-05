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
 * ## Widening is the caller's decision
 *
 * `allAgents` defaults to `false`, and the body never derives it from a missing
 * agent, a blank scope or a previous request. When the host does pass `true`,
 * the scope line above the results says so in visible text and every submitted
 * request carries the same `true`; the body offers no control that could widen
 * the search on its own.
 *
 * ## Visibility is reported, not re-applied
 *
 * `state.reading.hits` is already the post-recheck list. The body draws exactly
 * those rows and prints the filtered and unattributed counts beside them, so a
 * result the host hid does not become a result that never existed.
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

import {
  useEffect,
  useId,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactElement,
} from "react";

import { Button, EmptyState, ErrorState, Input, Skeleton } from "../../components/index.js";
import { PageSurface } from "../PageSurface.js";
import { SEARCH_MESSAGE_KEYS } from "./copy.js";
import type { SearchTranslate } from "./copy.js";
import { groupSearchHits } from "./grouping.js";
import type {
  SearchPageAgentChoices,
  SearchPageBodyProps,
  SearchPageHit,
  SearchPageReading,
  SearchPageState,
} from "./types.js";
import { ensureSearchStyles } from "./styles.js";

/**
 * The sentence reporting what the visibility pass removed.
 *
 * Both counts are their own line rather than one combined number: a hit the
 * callers may no longer see and a hit that named no agent are different losses,
 * and adding them would report a total the reader cannot check against the
 * engine's answer.
 *
 * @param props the reading and the translator
 * @returns the notes region, or `null` when nothing was lost
 */
function SearchNotes({
  reading,
  t,
}: {
  readonly reading: SearchPageReading;
  readonly t: SearchTranslate;
}): ReactElement | null {
  if (reading.hidden <= 0 && reading.unattributed <= 0) {
    return null;
  }

  return (
    <div className="hz-search__notes" data-testid="search-notes">
      {reading.hidden <= 0 ? null : (
        <p className="hz-search__note" role="status">
          {t(SEARCH_MESSAGE_KEYS.hidden, { count: reading.hidden })}
        </p>
      )}
      {reading.unattributed <= 0 ? null : (
        <p className="hz-search__note" role="status">
          {t(SEARCH_MESSAGE_KEYS.unattributed, { count: reading.unattributed })}
        </p>
      )}
    </div>
  );
}

/**
 * Say which agents a multi-agent search actually covered.
 *
 * A fan-out can be answered by some agents and refused by others. Drawing the
 * rows without this note would present a partial answer as the whole one, so the
 * agents that answered and the agents that did not are always both named when the
 * reading carries coverage. The host's sentence for a failed agent is drawn
 * verbatim, like every other failure in this family.
 *
 * @param props the reading and the translator
 * @returns the coverage region, or `null` when the search covered no set
 */
function SearchCoverageNotes({
  reading,
  t,
}: {
  readonly reading: SearchPageReading;
  readonly t: SearchTranslate;
}): ReactElement | null {
  const coverage = reading.coverage;

  if (coverage === undefined) return null;

  return (
    <div className="hz-search__notes" data-testid="search-coverage">
      {coverage.answered.length === 0 ? null : (
        <p className="hz-search__note" role="status">
          {t(SEARCH_MESSAGE_KEYS.coverageAnswered, { agents: coverage.answered.join(", ") })}
        </p>
      )}
      {coverage.failed.map((failure) => (
        <p key={failure.agentId} className="hz-search__note" role="status">
          {t(SEARCH_MESSAGE_KEYS.coverageFailed, {
            agentId: failure.agentId,
            reason: failure.message,
          })}
        </p>
      ))}
    </div>
  );
}

/**
 * The restricted-set control: the agents a widening could cover, and the one
 * explicit request that may change the applied scope.
 *
 * The body offers no way to widen by itself. Pressing apply hands the reader's
 * whole selection to the host, which asks the reader to confirm a sentence
 * naming every agent before anything changes; a cancel changes nothing. The
 * checkboxes are a draft: they are seeded from the applied set when a listing
 * arrives and dropped when a new listing is requested, so they never mix two
 * listings.
 *
 * @param props the host's listing view, the translator and the two requests
 * @returns the control, or `null` when this build cannot ask for a set
 */
function SearchScopeControl({
  choices,
  t,
  onLoadAgents,
  onChooseAgents,
}: {
  readonly choices: SearchPageAgentChoices;
  readonly t: SearchTranslate;
  readonly onLoadAgents: (() => void) | undefined;
  readonly onChooseAgents: ((agentIds: readonly string[]) => void) | undefined;
}): ReactElement {
  const [draft, setDraft] = useState<readonly string[] | null>(null);

  // A new listing is a new set of rows, so any draft from the previous one is
  // dropped rather than carried over to agents it may never have named.
  useEffect(() => {
    if (choices.status !== "listed") setDraft(null);
  }, [choices.status]);

  const selected = draft ?? choices.selected;

  /**
   * Add or remove one agent from the draft selection.
   *
   * @param agentId the agent the reader toggled
   */
  const toggle = (agentId: string): void => {
    setDraft(
      selected.includes(agentId) ? selected.filter((id) => id !== agentId) : [...selected, agentId],
    );
  };

  return (
    <section className="hz-search__scope-control" aria-label={t(SEARCH_MESSAGE_KEYS.scopeTitle)}>
      <h2 className="hz-search__subheading">{t(SEARCH_MESSAGE_KEYS.scopeTitle)}</h2>
      {choices.status === "idle" && onLoadAgents !== undefined ? (
        <Button onClick={onLoadAgents}>{t(SEARCH_MESSAGE_KEYS.scopeChoose)}</Button>
      ) : null}
      {choices.status === "loading" ? (
        <p className="hz-search__status">{t(SEARCH_MESSAGE_KEYS.scopeLoading)}</p>
      ) : null}
      {choices.status === "listed" ? (
        <>
          <ul className="hz-search__agents">
            {choices.agents.map((agent) => (
              <li key={agent.id} className="hz-search__agent-choice">
                <label>
                  <input
                    type="checkbox"
                    checked={selected.includes(agent.id)}
                    onChange={() => {
                      toggle(agent.id);
                    }}
                  />
                  {agent.name} <span className="hz-search__note">{agent.id}</span>
                </label>
              </li>
            ))}
          </ul>
          <Button
            onClick={() => {
              onChooseAgents?.(selected);
            }}
            {...(selected.length === 0 || onChooseAgents === undefined ? { disabled: true } : {})}
          >
            {t(SEARCH_MESSAGE_KEYS.scopeApply)}
          </Button>
        </>
      ) : null}
      {choices.message === null ? null : (
        <p className="hz-search__note" role="status">
          {choices.message}
        </p>
      )}
    </section>
  );
}

/**
 * Activate one result row from the keyboard.
 *
 * Enter and Space are the two keys a reader presses on a focused row. Space has
 * a default action -- scrolling the surface -- so both keys are consumed before
 * the hit is handed on: without that, one keypress would scroll the page and
 * open a conversation at once.
 *
 * @param event the row's keydown event
 * @param hit the row's hit, passed through untouched
 * @param onOpenHit the host's opener
 */
function activateHitOnKey(
  event: KeyboardEvent<HTMLLIElement>,
  hit: SearchPageHit,
  onOpenHit: (hit: SearchPageHit) => void,
): void {
  if (event.key !== "Enter" && event.key !== " ") return;

  event.preventDefault();
  onOpenHit(hit);
}

/**
 * Draw one result set: the groups, or the empty state, plus the loss notes.
 *
 * @param props the reading, the translator, the scope and the optional opener
 * @returns the result body
 */
function SearchResults({
  reading,
  t,
  allAgents,
  restricted,
  onOpenHit,
}: {
  readonly reading: SearchPageReading;
  readonly t: SearchTranslate;
  readonly allAgents: boolean;
  readonly restricted: boolean;
  readonly onOpenHit: ((hit: SearchPageHit) => void) | undefined;
}): ReactElement {
  if (reading.hits.length === 0) {
    return (
      <EmptyState
        icon="search"
        title={t(SEARCH_MESSAGE_KEYS.emptyTitle)}
        description={
          allAgents
            ? t(SEARCH_MESSAGE_KEYS.emptyDescriptionAllAgents)
            : restricted
              ? t(SEARCH_MESSAGE_KEYS.emptyDescriptionAgents)
              : t(SEARCH_MESSAGE_KEYS.emptyDescriptionAgent)
        }
      />
    );
  }

  const groups = groupSearchHits(reading.hits);

  return (
    <section
      className="hz-search__results"
      // The region is always a Tab stop: a keyboard user reaches the results
      // without walking every snippet, and it stays the only stop when the host
      // has no opener to give.
      tabIndex={0}
      role="region"
      aria-label={t(SEARCH_MESSAGE_KEYS.resultsLabel)}
      data-testid="search-results"
    >
      {groups.map((agent) => (
        <section key={agent.agentId} className="hz-search__agent">
          <h2 className="hz-search__heading">
            {t(SEARCH_MESSAGE_KEYS.agentGroup, { agentId: agent.agentId })}
          </h2>
          {agent.conversations.map((conversation) => (
            <section key={conversation.conversationId} className="hz-search__conversation">
              <h3 className="hz-search__subheading">
                {t(SEARCH_MESSAGE_KEYS.conversationGroup, {
                  conversationId: conversation.conversationId,
                })}
              </h3>
              <ol className="hz-search__hits">
                {conversation.hits.map((hit) => (
                  <li
                    key={hit.messageId}
                    className="hz-search__hit"
                    data-message-id={hit.messageId}
                    // A row is a Tab stop only while an opener exists. The
                    // spread keeps `exactOptionalPropertyTypes` honest: an
                    // absent opener adds no key handler at all rather than a
                    // handler whose value is `undefined`.
                    {...(onOpenHit === undefined
                      ? {}
                      : {
                          tabIndex: 0,
                          // A pointer press is the same activation as Enter: one
                          // call to the same opener, no second focus side effect
                          // (the row is already focusable and the browser focuses
                          // it as part of the click).
                          onClick: () => {
                            onOpenHit(hit);
                          },
                          onKeyDown: (event: KeyboardEvent<HTMLLIElement>) =>
                            activateHitOnKey(event, hit, onOpenHit),
                        })}
                  >
                    <p className="hz-search__snippet">{hit.snippet}</p>
                    {/* The engine's own string: no locale parsing here, so the
                        two shells cannot format one instant differently. */}
                    <time className="hz-search__time" dateTime={hit.createdAt}>
                      {hit.createdAt}
                    </time>
                    {onOpenHit === undefined ? null : (
                      <span className="hz-search__open">{t(SEARCH_MESSAGE_KEYS.openHint)}</span>
                    )}
                  </li>
                ))}
              </ol>
            </section>
          ))}
        </section>
      ))}
    </section>
  );
}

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
  onRetry,
  onOpenHit,
}: {
  readonly state: SearchPageState;
  readonly t: SearchTranslate;
  readonly allAgents: boolean;
  readonly restricted: boolean;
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
        <ErrorState
          title={title}
          detail={state.failure.message}
          // Spread rather than pass `undefined`: `exactOptionalPropertyTypes`
          // distinguishes "no retry" from "a retry whose value is undefined",
          // and only the caller having a handler may add the property.
          {...(onRetry === undefined ? {} : { onRetry })}
        />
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

  const fieldId = useId();
  // The draft is the component's own, and nothing below ever clears it: a
  // failed search must keep the words the reader already typed.
  const [draft, setDraft] = useState("");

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
   * @param event the form's submit event
   */
  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();

    // A blank query has nothing to search for; the data plane would refuse it,
    // so the surface does not spend a round trip learning that.
    if (draft.trim() === "") {
      return;
    }

    // The query travels exactly as typed. Only the blank check trims, because
    // changing what was typed would change what the reader asked for.
    onSearch({ query: draft, allAgents });
  };

  const toolbar = (
    <div className="hz-search__toolbar">
      <form className="hz-search__form" onSubmit={submit}>
        <div className="hz-search__field">
          <label className="hz-search__label" htmlFor={fieldId}>
            {t(SEARCH_MESSAGE_KEYS.label)}
          </label>
          <Input id={fieldId} type="search" value={draft} onChange={setDraft} autoComplete="off" />
        </div>
        <Button type="submit">{t(SEARCH_MESSAGE_KEYS.submit)}</Button>
      </form>
      {/* The scope is stated in text, always. A widened search that only lived
          in a prop would be a search the reader cannot tell from a narrow one. */}
      <p className="hz-search__scope" data-all-agents={allAgents ? "true" : "false"}>
        {allAgents
          ? t(SEARCH_MESSAGE_KEYS.scopeAllAgents)
          : covered.length > 0
            ? t(SEARCH_MESSAGE_KEYS.scopeRestricted, { agents: covered.join(", ") })
            : t(SEARCH_MESSAGE_KEYS.scopeAgent)}
      </p>
      {agentChoices === undefined ? null : (
        <SearchScopeControl
          choices={agentChoices}
          t={t}
          onLoadAgents={onLoadAgents}
          onChooseAgents={onChooseAgents}
        />
      )}
    </div>
  );

  return (
    <PageSurface title={t(SEARCH_MESSAGE_KEYS.title)} toolbar={toolbar} scroll="surface">
      <div
        className="hz-search"
        data-state={state.kind}
        aria-busy={state.kind === "loading" ? true : undefined}
      >
        <SearchStateBody
          state={state}
          t={t}
          allAgents={allAgents}
          restricted={covered.length > 0}
          onRetry={onRetry}
          onOpenHit={onOpenHit}
        />
      </div>
    </PageSurface>
  );
}
