/**
 * The result region: the groups, the empty state, the loss notes and the rows a
 * reader can open.
 *
 * Extracted from the page body so the body stays the state machine it is: this
 * module draws one already-rechecked reading and never fetches, filters or
 * decides which state is on screen. It owns the three sentences that report what
 * the reader did not see -- hidden, unattributed, and per-agent coverage -- and
 * the keyboard act that opens a row when, and only when, the host injected an
 * opener.
 */

import { type KeyboardEvent, type ReactElement } from "react";

import { EmptyState } from "../../components/index.js";
import { summariseSearchCoverage } from "./coverage.js";
import { SEARCH_MESSAGE_KEYS } from "./copy.js";
import type { SearchTranslator } from "./copy.js";
import { groupSearchHits } from "./grouping.js";
import type { SearchPageHit, SearchPageReading } from "./types.js";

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
export function SearchNotes({
  reading,
  t,
}: {
  readonly reading: SearchPageReading;
  readonly t: SearchTranslator;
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
 * Say what each agent in the confirmed list actually produced.
 *
 * A fan-out can be answered by some agents and refused by others, and an agent
 * the reader confirmed can also answer with no matching message at all. Those are
 * three different facts, and drawing a rowless agent as "no matches" would claim
 * a search that never happened. The region therefore states one line per
 * confirmed agent, and closes with the list it describes: the agents confirmed
 * when the scope was applied, never the agents the home lists now. The host's
 * sentence for a failed agent is drawn verbatim, like every other failure in
 * this family.
 *
 * @param props the reading and the translator
 * @returns the coverage region, or `null` when the search covered no set
 */
export function SearchCoverageNotes({
  reading,
  t,
}: {
  readonly reading: SearchPageReading;
  readonly t: SearchTranslator;
}): ReactElement | null {
  const coverage = reading.coverage;

  if (coverage === undefined) return null;

  const rows = summariseSearchCoverage(reading);

  // A coverage record that names no agent has nothing to state; drawing a note
  // about an empty list would be a sentence about a search that covered none.
  if (rows.length === 0) return null;

  const withHits = rows.filter((row) => row.state === "with-hits").map((row) => row.agentId);

  return (
    <div className="hz-search__notes" data-testid="search-coverage">
      {withHits.length === 0 ? null : (
        <p className="hz-search__note" role="status">
          {t(SEARCH_MESSAGE_KEYS.coverageAnswered, { agents: withHits.join(", ") })}
        </p>
      )}
      <ul className="hz-search__coverage">
        {rows.map((row) => (
          <li
            key={row.agentId}
            className="hz-search__note"
            data-coverage-state={row.state}
            data-agent-id={row.agentId}
          >
            {row.state === "with-hits"
              ? t(SEARCH_MESSAGE_KEYS.coverageWithHits, {
                  agentId: row.agentId,
                  count: row.hitCount,
                })
              : row.state === "no-hits"
                ? t(SEARCH_MESSAGE_KEYS.coverageNoHits, { agentId: row.agentId })
                : t(SEARCH_MESSAGE_KEYS.coverageFailed, {
                    agentId: row.agentId,
                    reason: row.reason ?? t(SEARCH_MESSAGE_KEYS.coverageUnreportedReason),
                  })}
          </li>
        ))}
      </ul>
      <p className="hz-search__note" role="status">
        {t(SEARCH_MESSAGE_KEYS.coverageConfirmedList, { count: rows.length })}
      </p>
    </div>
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
export function SearchResults({
  reading,
  t,
  allAgents,
  restricted,
  onOpenHit,
}: {
  readonly reading: SearchPageReading;
  readonly t: SearchTranslator;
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
