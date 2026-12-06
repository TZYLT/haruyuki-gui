/**
 * One restricted search: the engine answers one scope per call, so a chosen set
 * is queried once per agent and the answers are merged here.
 *
 * ## Why the run is several calls, not one widened one
 *
 * The search capability accepts one runtime agent or the explicit every-agent
 * widening; it has no form for "this set of agents". A host that needs the set
 * must therefore ask once per agent, each under that agent's own runtime scope,
 * and this module owns that loop. It is deliberately not a transport detail: the
 * merged reading states which agents answered, and a partial answer must never
 * be drawn as a complete one.
 *
 * ## Why one agent's refusal does not abort the others
 *
 * A set can be answered by some of its agents and refused by others, and the
 * reader is better served by the rows that exist plus a sentence naming each
 * agent that did not answer. The one exception is a run in which nothing
 * answered: there is no reading to carry a coverage note, so the answer is a
 * failure whose sentence names every agent and its own reason.
 *
 * ## Why every call re-checks the captured facts
 *
 * A run of several calls is long enough for the pane binding, the home or the
 * child activation to move between them. Each call compares the facts in force
 * with the context the run was captured under, and the run re-checks after the
 * last call. Any disagreement refuses the whole answer: a list drawn from two
 * engines, or under two scopes, would read as one complete list.
 *
 * ## Why the merged rows are filtered once more
 *
 * The engine is the side that produced the triples, and this host groups and
 * opens them by agent. A row that cannot prove its triple cannot be placed, and
 * a row whose agent the applied scope does not cover must not be shown. Both are
 * subtracted and counted in the reading's own counters rather than dropped
 * silently, because a silent subtraction reads as a search that matched less
 * than it did.
 *
 * ## Why a duplicate is the whole triple, not just the conversation and message
 *
 * The engine's built-in conversation is named `default` for every agent that
 * uses it, so a key built from the conversation and message ids alone is shared
 * by rows from different agents. Two agents that each hold a message with the
 * same id in their own `default` conversation would then collapse into one
 * row, and the second reader's match would disappear from a search that did
 * find it. The key is therefore the agent, the conversation and the message,
 * which is the same identity the shared decoder documents for a hit.
 */

import type {
  MessageSearchHit,
  MessageSearchReading,
  MessageSearchRequest,
  MessageSearchSettled,
} from "@haruyuki/core";

import type { EngineFacts, SearchScope } from "./search-scope.js";
import { coveredAgentIds, sameSearchScope, searchScopeCovers } from "./search-scope.js";

/* ------------------------------------------------------------------------- */
/* The shapes this module answers                                            */
/* ------------------------------------------------------------------------- */

/** One agent a restricted search could not read, and the sentence saying why. */
export interface RestrictedSearchCoverageFailure {
  /** The agent that did not answer, in the engine's own id. */
  readonly agentId: string;
  /** The engine's or host's sentence for that agent; drawn verbatim. */
  readonly message: string;
}

/** Which agents a restricted search actually covered. */
export interface RestrictedSearchCoverage {
  /** Every agent the query was sent for, in the applied scope's order. */
  readonly requested: readonly string[];
  /** The agents whose search returned a reading, in request order. */
  readonly answered: readonly string[];
  /** The agents whose search failed, with each one's own sentence. */
  readonly failed: readonly RestrictedSearchCoverageFailure[];
}

/** One merged reading, with the coverage that says how complete it is. */
export interface RestrictedSearchReading extends MessageSearchReading {
  /** Which agents answered and which did not. */
  readonly coverage: RestrictedSearchCoverage;
}

/** What one restricted run settled to. */
export type RestrictedSearchOutcome =
  | { readonly ok: true; readonly reading: RestrictedSearchReading }
  | {
      readonly ok: false;
      readonly failure: { readonly code: string; readonly message: string };
    };

/* ------------------------------------------------------------------------- */
/* The sentences                                                             */
/* ------------------------------------------------------------------------- */

/** A run whose captured scope or connection moved under it. */
const STALE_SCOPE_TEXT =
  "The engine or the applied search scope changed while the search ran, so its results are not shown.";

/**
 * The sentence for a run in which no agent answered.
 *
 * @param failed the agents' failures, in request order
 * @returns a non-empty sentence naming every agent and its reason
 */
function noAgentAnsweredText(failed: readonly RestrictedSearchCoverageFailure[]): string {
  if (failed.length === 0) return "The search could not run for any of the chosen agents.";

  const parts = failed.map((entry) => `agent ${entry.agentId} (${entry.message})`);

  return `The search could not run for any of the chosen agents: ${parts.join("; ")}.`;
}

/* ------------------------------------------------------------------------- */
/* Reading one row                                                           */
/* ------------------------------------------------------------------------- */

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value any value @returns the non-blank string, or `null` */
function readId(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/**
 * The identity one merged row is deduplicated by.
 *
 * All three ids, because that is what the shared triple is: a conversation id
 * only means something inside one agent, and the engine's built-in conversation
 * is called `default` for every agent that uses it. Keying on the conversation
 * and message alone therefore lets one agent's row suppress another agent's row
 * that happens to share both names, and the suppressed row is a real match the
 * reader asked for.
 *
 * The separator is a NUL because no engine id contains one, so two different
 * triples cannot compose the same key.
 *
 * @param hit one decoded hit
 * @returns the key two identical rows share and nothing else does
 */
function searchHitIdentity(hit: MessageSearchHit): string {
  return [
    hit.triple.agentId,
    String.fromCharCode(0),
    hit.triple.conversationId,
    String.fromCharCode(0),
    hit.triple.messageId,
  ].join("");
}

/* ------------------------------------------------------------------------- */
/* The run                                                                   */
/* ------------------------------------------------------------------------- */

/** What one restricted run needs. */
export interface RestrictedSearchPorts {
  /** The shared search action, one call per agent. */
  readonly search: (request: MessageSearchRequest) => Promise<MessageSearchSettled>;
  /**
   * Build the request for one agent.
   *
   * The query fields are the reader's; the runtime is the agent this call
   * covers, and the conversation stays the pane's own because every command call
   * carries the scope it was issued in.
   */
  readonly requestOf: (agentId: string, conversationId: string) => MessageSearchRequest;
  /** The conversation the pane's claim verified; every call carries it. */
  readonly conversationId: string;
  /** The restricted scope this run was captured under. */
  readonly scope: SearchScope & { readonly kind: "restricted" };
  /** The engine home the run was captured under. */
  readonly home: string;
  /** The connection generation the run was captured under. */
  readonly generation: number;
  /** The home and generation in force now, or `null` when not known. */
  readonly facts: () => EngineFacts | null;
  /** The scope in force now, or `null` when it cannot be determined. */
  readonly current: () => SearchScope | null;
}

/**
 * Whether the facts in force still match the context a run was captured under.
 *
 * @param ports the run's captured context and the live getters
 * @returns `true` while the home, generation and applied scope all still agree
 */
function contextStillMatches(ports: RestrictedSearchPorts): boolean {
  let facts: EngineFacts | null = null;
  let current: SearchScope | null = null;

  try {
    facts = ports.facts();
    current = ports.current();
  } catch {
    return false;
  }

  return (
    facts !== null &&
    current !== null &&
    facts.home === ports.home &&
    facts.generation === ports.generation &&
    sameSearchScope(current, ports.scope)
  );
}

/**
 * Run one restricted search: one engine call per chosen agent, merged.
 *
 * @param ports the action, the per-agent request builder and the captured context
 * @returns the merged reading with its coverage, or the failure to draw
 */
export async function runRestrictedSearch(
  ports: RestrictedSearchPorts,
): Promise<RestrictedSearchOutcome> {
  const requested = coveredAgentIds(ports.scope);
  const hits: MessageSearchHit[] = [];
  const seen = new Set<string>();
  const answered: string[] = [];
  const failed: { readonly agentId: string; readonly code: string; readonly message: string }[] =
    [];
  let hidden = 0;
  let unattributed = 0;

  for (const agentId of requested) {
    // Every call re-checks the captured context: a move before this agent's
    // call invalidates the whole run, not just the call it happened before.
    if (!contextStillMatches(ports)) {
      return { ok: false, failure: { code: "invalid-scope", message: STALE_SCOPE_TEXT } };
    }

    const settled = await ports.search(ports.requestOf(agentId, ports.conversationId));

    if (!settled.ok) {
      failed.push({
        agentId,
        code: settled.failure.code,
        message: settled.failure.message,
      });

      continue;
    }

    answered.push(agentId);
    hidden += settled.reading.hidden;
    unattributed += settled.reading.unattributed;

    for (const hit of settled.reading.hits) {
      const key = searchHitIdentity(hit);

      if (seen.has(key)) continue;

      seen.add(key);
      hits.push(hit);
    }
  }

  if (answered.length === 0) {
    // A refused run keeps the refusal heading; when any agent broke for another
    // reason the answer is a failure, and the sentence names every agent anyway.
    const firstNonRefused = failed.find(
      (entry) => entry.code !== "refused" && entry.code !== "invalid-scope",
    );

    return {
      ok: false,
      failure: {
        code: firstNonRefused?.code ?? "refused",
        message: noAgentAnsweredText(failed),
      },
    };
  }

  // The run is answered only while it is still about the engine and the scope it
  // was captured under: a move after the last call is the same invalidation.
  if (!contextStillMatches(ports)) {
    return { ok: false, failure: { code: "invalid-scope", message: STALE_SCOPE_TEXT } };
  }

  const kept: MessageSearchHit[] = [];
  let outOfScope = 0;
  let unaddressable = 0;

  for (const row of hits) {
    const triple = isRecord(row) ? row["triple"] : null;
    const agentId = isRecord(triple) ? readId(triple["agentId"]) : null;
    const conversationId = isRecord(triple) ? readId(triple["conversationId"]) : null;
    const messageId = isRecord(triple) ? readId(triple["messageId"]) : null;

    if (agentId === null || conversationId === null || messageId === null) {
      unaddressable += 1;

      continue;
    }

    if (!searchScopeCovers(ports.scope, agentId)) {
      outOfScope += 1;

      continue;
    }

    kept.push(row);
  }

  const reading: RestrictedSearchReading = {
    hits: kept,
    empty: kept.length === 0,
    hidden: hidden + outOfScope,
    unattributed: unattributed + unaddressable,
    coverage: {
      requested,
      answered,
      failed: failed.map((entry) => ({ agentId: entry.agentId, message: entry.message })),
    },
  };

  return { ok: true, reading };
}
