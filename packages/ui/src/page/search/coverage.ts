/**
 * One merged search's coverage, turned into one row per confirmed agent.
 *
 * ## Why this is a module and not a branch in the body
 *
 * The body draws exactly what it is handed. The host's coverage record names the
 * agents the query was sent for and which of them answered or failed, but it does
 * not say how many rows each answer produced: that is a fact about the merged
 * reading, and both shells need the same derivation. Keeping it in a pure
 * function means the page, its tests and a future surface cannot disagree about
 * what "answered" means, and the body stays a drawing layer.
 *
 * ## Why there are three states, not two
 *
 * A fan-out can produce three different outcomes for one agent, and a reader who
 * is told "no matches" for an agent that was never searched has been told
 * something false. The states are therefore:
 *
 * - `with-hits` -- the agent answered and its messages are on screen;
 * - `no-hits` -- the agent answered and none of its messages matched;
 * - `not-searched` -- the agent did not answer, with the host's reason when it
 *   reported one.
 *
 * The confirmation for a chosen set names every agent it covers, so the requested
 * list is the scope as it stood when the reader confirmed it. An agent created
 * afterwards is not in that list and this module never adds one: a coverage line
 * can only describe agents the query was actually sent for.
 *
 * ## Why the order is the host's
 *
 * Rows follow `coverage.requested`, the order the applied scope stores and the
 * confirmation showed. An id that only appears in an answer or a failure is
 * appended rather than dropped, because a row that exists is better than a
 * silent subtraction even when the host's record is inconsistent.
 */

import type { SearchPageCoverageRow, SearchPageCoverageState, SearchPageReading } from "./types.js";

/** @returns an empty row list, for a single-agent reading */
const NO_ROWS: readonly SearchPageCoverageRow[] = Object.freeze([]);

/**
 * Read one reading's coverage as one row per agent.
 *
 * @param reading the merged reading the host settled
 * @returns one row per requested agent, in the order the scope recorded them
 */
export function summariseSearchCoverage(
  reading: SearchPageReading,
): readonly SearchPageCoverageRow[] {
  const coverage = reading.coverage;

  if (coverage === undefined) return NO_ROWS;

  const hitCounts = new Map<string, number>();

  for (const hit of reading.hits) {
    hitCounts.set(hit.agentId, (hitCounts.get(hit.agentId) ?? 0) + 1);
  }

  const answered = new Set<string>(coverage.answered);
  const reasons = new Map<string, string>();

  for (const failure of coverage.failed) {
    reasons.set(failure.agentId, failure.message);
  }

  const ordered: string[] = [];
  const named = new Set<string>();

  const add = (agentId: string): void => {
    if (named.has(agentId)) return;

    named.add(agentId);
    ordered.push(agentId);
  };

  for (const agentId of coverage.requested) add(agentId);
  for (const agentId of coverage.answered) add(agentId);

  for (const failure of coverage.failed) add(failure.agentId);

  return ordered.map((agentId): SearchPageCoverageRow => {
    const reason = reasons.get(agentId);

    if (reason !== undefined) {
      return { agentId, state: "not-searched", hitCount: 0, reason };
    }

    if (!answered.has(agentId)) {
      // The host reported neither an answer nor a reason for an agent it was
      // asked about. That is "not searched, reason unreported" -- never "no
      // matches", which would claim a search that did not happen.
      return { agentId, state: "not-searched", hitCount: 0 };
    }

    const hitCount = hitCounts.get(agentId) ?? 0;
    const state: SearchPageCoverageState = hitCount > 0 ? "with-hits" : "no-hits";

    return { agentId, state, hitCount };
  });
}
