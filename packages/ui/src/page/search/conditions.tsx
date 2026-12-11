/**
 * The conditions one search was sent with, stated back beside an empty or failed
 * answer.
 *
 * Extracted from the page body because the block is one small pure projection:
 * the request that was sent and the agents the applied scope covered, rendered
 * as three sentences. It reads no state and decides nothing.
 */

import type { ReactElement } from "react";

import { SEARCH_DEFAULT_ONLY_KEYS, SEARCH_MESSAGE_KEYS } from "./copy.js";
import type { SearchTranslator } from "./copy.js";
import type { SearchPageRequest } from "./types.js";

/**
 * State the conditions one search was sent with.
 *
 * An empty answer and a failed one are the two moments a reader needs the
 * conditions back: the first looks like the engine's answer about a question the
 * reader no longer remembers asking, and the second is where the reader decides
 * whether to correct the query, the scope or the dates before retrying. The
 * request drawn here is the one that was sent, not a reading of the current
 * form, so a reader who edited a field after the answer still sees what was
 * actually asked.
 *
 * @param props the sent request, the applied scope's agents and the translator
 * @returns the conditions block
 */
export function SearchConditions({
  request,
  covered,
  t,
}: {
  readonly request: SearchPageRequest;
  readonly covered: readonly string[];
  readonly t: SearchTranslator;
}): ReactElement {
  const scope = request.allAgents
    ? t(SEARCH_MESSAGE_KEYS.scopeAllAgents)
    : covered.length > 0
      ? t(SEARCH_MESSAGE_KEYS.scopeRestricted, { agents: covered.join(", ") })
      : t(SEARCH_MESSAGE_KEYS.scopeAgent);

  // One sentence per shape, rather than a base sentence plus an optional
  // fragment: a phrase assembled from parts is the one a translator cannot
  // reorder.
  const dates =
    request.startDate !== undefined && request.endDate !== undefined
      ? t(SEARCH_DEFAULT_ONLY_KEYS.conditionsDatesRange, {
          start: request.startDate,
          end: request.endDate,
        })
      : request.startDate !== undefined
        ? t(SEARCH_DEFAULT_ONLY_KEYS.conditionsDatesFrom, { start: request.startDate })
        : request.endDate !== undefined
          ? t(SEARCH_DEFAULT_ONLY_KEYS.conditionsDatesUntil, { end: request.endDate })
          : t(SEARCH_DEFAULT_ONLY_KEYS.conditionsDatesNone);

  return (
    <div className="hz-search__conditions" data-testid="search-conditions">
      <p className="hz-search__note" role="status">
        {t(SEARCH_DEFAULT_ONLY_KEYS.conditionsQuery, { query: request.query })}
      </p>
      <p className="hz-search__note">{t(SEARCH_DEFAULT_ONLY_KEYS.conditionsScope, { scope })}</p>
      <p className="hz-search__note">{dates}</p>
    </div>
  );
}
