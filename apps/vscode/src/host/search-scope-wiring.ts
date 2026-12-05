/**
 * The one object a window builds so a search can cover more than its own agent.
 *
 * ## Why the composition lives in one module
 *
 * The scope policy needs four facts that only the composition root holds: the
 * trusted pair in force, the engine home and activation serving it, the host's
 * whole-home permission for that home, and the native dialog that asks the
 * reader. Each is a decision this module has no business making twice, so it
 * takes them as ports and assembles one value a page link can hold.
 *
 * ## What it adds to the policy
 *
 * The policy answers "which agents may this search cover?" and "did the reader
 * confirm a widening?". A search surface also needs three derived things, and
 * they are derived here so no surface spells the comparison again:
 *
 * - the context a query is sent under, captured before the engine is asked;
 * - the boolean grant the page link's all-agents port asks for;
 * - the reading filter and the open gate that re-check a settled answer against
 *   the facts in force.
 *
 * ## Why the binding is read on every call
 *
 * A window can switch agent, conversation, home or child activation, and a
 * scope confirmed before the move is not a fact about the place it moved to.
 * Every entry point below reads the binding through the same getter, so the
 * policy's own key change is the only reset rule and this module cannot keep a
 * second idea of when a grant expires.
 */

import type { SearchHitOpenOutcome } from "./search-hit-open.js";
import {
  createSearchScopePolicy,
  type SearchScopeBinding,
  type SearchScopePolicy,
  type SearchScopePolicyOptions,
} from "./search-scope.js";
import {
  createHostAgentLister,
  type HostAgent,
  type HostAgentListing,
  type HostAgentListingFailure,
  type SearchScopeAgentSource,
} from "./search-scope-agents.js";
import {
  filterSearchScopeReading,
  openScopedSearchHit,
  type SearchScopeAnswerContext,
  type SearchScopeFacts,
  type SearchScopeHitTarget,
  type SearchScopeReading,
  type SearchScopeReadingFilter,
} from "./search-scope-hits.js";

/** The trusted pair the panel's search runs under. */
export interface SearchScopePair {
  /** The agent the host confirmed for this panel. */
  readonly agentId: string;
  /** The conversation the host confirmed for this panel. */
  readonly conversationId: string;
}

/** The engine home and activation serving the pair. */
interface ServingConnection {
  readonly home: string;
  readonly generation: number;
}

/** What the composition root hands the wiring. */
export interface SearchScopeWiringOptions {
  /** The workspace runtime the agent listing is read through. */
  readonly source: SearchScopeAgentSource;
  /** The trusted pair in force, or `null` before one settles. */
  readonly binding: () => SearchScopePair | null;
  /** The host's whole-home permission for the home in force, or `null`. */
  readonly permissions: SearchScopePolicyOptions["permissions"];
  /** Show the confirmation sentence; `false` is a dismissal and cancels. */
  readonly confirm: (text: string) => Promise<boolean>;
  /** The committed opener, called only for a row the gate proved. */
  readonly open: (target: SearchScopeHitTarget) => Promise<SearchHitOpenOutcome>;
  /** Diagnostic sink. */
  readonly log?: SearchScopePolicyOptions["log"];
}

/**
 * The agents a widening selector may offer, with the connection they were read
 * from.
 *
 * The home and activation travel with the rows on purpose: a selector draws a
 * set of agents and a later confirmation names them, so the list a reader picks
 * from must be provably about the engine this window is serving. `ok: false`
 * carries the failure's own reason and detail, never an empty list standing in
 * for a read that did not happen.
 */
export type VisibleAgentListing =
  | {
      readonly ok: true;
      /** The engine home the rows were read from. */
      readonly home: string;
      /** The child activation that home was serving at the time. */
      readonly generation: number;
      /** Every agent that home listed, in the listing's own order. */
      readonly agents: readonly HostAgent[];
    }
  | {
      readonly ok: false;
      readonly reason: HostAgentListingFailure;
      /** The host's own account; never empty. */
      readonly detail: string;
    };

/** What one wiring offers the search page link and the opener. */
export interface SearchScopeWiring {
  /** The scope policy, for the surface that asks to widen. */
  readonly policy: SearchScopePolicy;
  /**
   * Read the agents the current home lists, verified against the connection in
   * force.
   *
   * Unlike the policy's own check, this answers the rows *and* the connection
   * they belong to, so a selector can refuse a list that no longer describes the
   * engine it is drawing. A read whose home or activation moved is `stale`.
   */
  readonly visibleAgents: () => Promise<VisibleAgentListing>;
  /** The boolean port the page link's all-agents question reads. */
  readonly allowsAllAgents: () => boolean;
  /**
   * Capture the context a query is about to be sent under.
   *
   * @returns the context, or `null` when the panel has no binding, home or
   *   activation to send a search under
   */
  readonly capture: () => SearchScopeAnswerContext | null;
  /** The scope and activation in force, as the re-checks read them. */
  readonly facts: () => SearchScopeFacts;
  /**
   * Re-check one settled reading.
   *
   * @param reading the reading a search settled to
   * @param context the context the search was sent under
   * @returns the reading to draw, or the refusal with the host's sentence
   */
  readonly filter: <R extends SearchScopeReading>(
    reading: R,
    context: SearchScopeAnswerContext,
  ) => SearchScopeReadingFilter<R>;
  /**
   * Re-check one row and open it through the committed opener.
   *
   * @param hit whatever the document posted as the row to open
   * @param context the context the search was sent under
   * @returns what the open did
   */
  readonly openHit: (
    hit: unknown,
    context: SearchScopeAnswerContext,
  ) => Promise<SearchHitOpenOutcome>;
}

/** @param value any value @returns the non-blank string, or `null` */
function readId(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/**
 * Read the trusted pair, treating a malformed or throwing getter as none.
 *
 * @param value what the binding getter returned
 * @returns the pair, or `null` when it names none
 */
function readPair(value: unknown): SearchScopePair | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;

  const record = value as Record<string, unknown>;
  const agentId = readId(record["agentId"]);
  const conversationId = readId(record["conversationId"]);

  if (agentId === null || conversationId === null) return null;

  return { agentId, conversationId };
}

/**
 * Read the engine home and activation the runtime serves.
 *
 * @param source the workspace runtime
 * @returns the connection, or `null` when the host cannot name one
 */
function connectionOf(source: SearchScopeAgentSource): ServingConnection | null {
  let connection: { readonly home: string; readonly generation: number };

  try {
    connection = source.connection();
  } catch {
    return null;
  }

  const home = readId(connection.home);

  if (home === null) return null;
  if (typeof connection.generation !== "number" || !Number.isSafeInteger(connection.generation)) {
    return null;
  }

  return { home, generation: connection.generation };
}

/**
 * Assemble the scope wiring one window uses.
 *
 * @param options the runtime, the trusted pair, the permission port, the dialog
 *   and the committed opener
 * @returns the wiring a search page link holds
 */
export function createSearchScopeWiring(options: SearchScopeWiringOptions): SearchScopeWiring {
  const log = options.log ?? ((): void => undefined);

  /**
   * The binding the policy scopes, with the home and activation serving it.
   *
   * @returns the binding, or `null` when the panel has no confirmed pair
   */
  function readBinding(): SearchScopeBinding | null {
    let pair: SearchScopePair | null;

    try {
      pair = readPair(options.binding());
    } catch {
      return null;
    }

    if (pair === null) return null;

    const connection = connectionOf(options.source);

    return {
      agentId: pair.agentId,
      conversationId: pair.conversationId,
      home: connection?.home ?? null,
      generation: connection?.generation ?? null,
    };
  }

  /** The one listing read both the policy and the selector use. */
  const listAgents = createHostAgentLister({ source: options.source, log });

  /**
   * Read the listing and pin it to the connection it was read from.
   *
   * The lister already re-checks the connection around the engine call. This
   * adds the one thing a selector needs and a scope decision does not: the home
   * and activation the rows are about, read around the same call, so a later
   * question ("is this list still the engine on screen?") can be answered by
   * comparing two values instead of trusting an ordering.
   *
   * @returns the verified listing, or why no list can be offered
   */
  async function visibleAgents(): Promise<VisibleAgentListing> {
    const before = connectionOf(options.source);

    if (before === null) {
      return {
        ok: false,
        reason: "home-unknown",
        detail: "this window cannot name the engine home that lists its agents",
      };
    }

    let listing: HostAgentListing;

    try {
      listing = await listAgents();
    } catch (error) {
      return {
        ok: false,
        reason: "request-failed",
        detail:
          error instanceof Error && error.message !== "" ? error.message : "the listing threw",
      };
    }

    const after = connectionOf(options.source);

    if (after === null || after.home !== before.home || after.generation !== before.generation) {
      log("SEARCH_SCOPE_AGENTS_STALE", { step: "visible" });

      return {
        ok: false,
        reason: "stale",
        detail: "the engine home or connection changed while the agents were read",
      };
    }

    if (!listing.ok) return listing;

    return { ok: true, home: after.home, generation: after.generation, agents: listing.agents };
  }

  const policy = createSearchScopePolicy({
    binding: readBinding,
    listAgents,
    permissions: options.permissions,
    confirm: options.confirm,
    log,
  });

  /**
   * The facts in force, read once per call.
   *
   * @returns the scope and activation in force
   */
  function facts(): SearchScopeFacts {
    const connection = connectionOf(options.source);

    return {
      scope: policy.current(),
      home: connection?.home ?? null,
      generation: connection?.generation ?? null,
    };
  }

  return {
    policy,
    visibleAgents,
    allowsAllAgents: () => policy.allowsAllAgents(),
    capture: () => {
      // The scope is read through the policy, which reads the binding and the
      // connection itself. Reading the connection on both sides pins the answer
      // to one activation: a move between the two reads answers `null`, so a
      // query is never sent under a context its own scope was not confirmed in.
      const before = connectionOf(options.source);

      if (before === null) return null;

      const scope = policy.current();

      if (scope === null) return null;

      const after = connectionOf(options.source);

      if (after === null || after.home !== before.home || after.generation !== before.generation) {
        return null;
      }

      return { scope, home: after.home, generation: after.generation };
    },
    facts,
    filter: (reading, context) => filterSearchScopeReading(reading, context, facts()),
    openHit: (hit, context) =>
      openScopedSearchHit(hit, context, {
        facts,
        open: options.open,
      }),
  };
}
