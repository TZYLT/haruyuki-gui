/**
 * The search page's restricted-set control, as the host serves it.
 *
 * ## What this module owns
 *
 * The page may offer a reader a set of agents to search instead of the one its
 * panel was opened for. Two things follow, and both belong to the host because
 * neither is visible from a document:
 *
 * - **which agents may be offered**: the listing is read through the committed
 *   agent read and pinned to the engine home and child activation in force, so a
 *   list from an engine the window has left never reaches the selector;
 * - **whether a set applies**: a chosen set is handed to the committed scope
 *   policy, which intersects it with the home's listing and asks the reader to
 *   confirm a sentence naming every agent before anything changes.
 *
 * ## Why the page only asks
 *
 * The page never receives a permission and never states a scope of its own. It
 * asks for a listing and it asks for a set; every answer here is the host's, and
 * a declined confirmation changes nothing at all.
 *
 * ## Why a restricted search is one call per agent
 *
 * The engine answers one runtime scope per call -- an agent id or the explicit
 * all-agents widening -- so a set can only be searched by asking once per agent,
 * each under that agent's own runtime scope. The answers are merged with the
 * same agent, conversation and message kept once, and the merged reading states
 * which agents answered. A refusal for one agent does not abort the others, but
 * it is stated beside the rows; when nothing answered there is no reading to
 * state it on, so the answer is a failure naming each agent.
 *
 * ## Why the merge identity names the agent
 *
 * The engine's built-in conversation is called `default` for every agent that
 * uses it, so a conversation and message pair is not unique across agents. A key
 * built from those two ids alone would let one agent's row suppress another
 * agent's row, and the reader would be told a chosen set answered with fewer
 * matches than it did. The key is the whole triple -- the same identity the
 * shared decoder documents for a hit.
 *
 * ## Why every query re-checks the captured set
 *
 * A run of several calls is long enough for the binding, the home or the
 * activation to move between them. Each call therefore compares the facts in
 * force with the context the run was captured under, and the committed reading
 * re-check runs once more at the end. Any disagreement refuses the whole answer:
 * a partial list drawn as the result would read as complete.
 */

import type {
  MessageSearchFailureCode,
  MessageSearchHit,
  MessageSearchRequest,
  MessageSearchSettled,
} from "@haruyuki/core";
import type { SearchPageCoverage } from "@haruyuki/ui";

import type { TrustedBinding } from "./command-path.js";
import type { SearchPageQuerySettled } from "./search-page-messages.js";
import { sameSearchScope, type SearchScope, type SearchScopeOutcome } from "./search-scope.js";
import type { HostAgent } from "./search-scope-agents.js";
import type { SearchScopeAnswerContext } from "./search-scope-hits.js";
import type { SearchScopeWiring } from "./search-scope-wiring.js";

/* ------------------------------------------------------------------------- */
/* The answers this control posts                                            */
/* ------------------------------------------------------------------------- */

/** Host to webview: the agents a restricted widening may cover. */
export interface SearchPageScopeListedMessage {
  readonly kind: "search.page.scope.listed";
  readonly requestId: string;
  /** Every agent the current home listed, verified against the connection. */
  readonly agents: readonly HostAgent[];
  /** The restricted set applied now, empty when the panel's single agent runs. */
  readonly selected: readonly string[];
}

/** Host to webview: what one request to change the applied scope did. */
export interface SearchPageScopeChosenMessage {
  readonly kind: "search.page.scope.chosen";
  readonly requestId: string;
  /** `widened` applied a set, `unchanged` changed nothing, `refused` said why. */
  readonly status: "widened" | "unchanged" | "refused";
  /** The restricted set applied after this answer, in the host's order. */
  readonly selected: readonly string[];
  /** The host's own sentence for a refusal, or `null`. */
  readonly message: string | null;
}

/** Host to webview: no listing can be offered, and the host's sentence saying why. */
export interface SearchPageScopeFailedMessage {
  readonly kind: "search.page.scope.failed";
  readonly requestId: string;
  /** The host's own sentence; never empty. */
  readonly message: string;
}

/** Every answer this control posts, as one closed union. */
export type SearchPageScopeAnswerMessage =
  SearchPageScopeListedMessage | SearchPageScopeChosenMessage | SearchPageScopeFailedMessage;

/* ------------------------------------------------------------------------- */
/* The host's sentences                                                      */
/* ------------------------------------------------------------------------- */

/** A scope request this build has no wiring to serve. */
const SCOPE_UNAVAILABLE_TEXT = "This window cannot widen the search scope.";

/** A scope request whose selection this build cannot read. */
const SCOPE_UNREADABLE_TEXT = "The scope request could not be read.";

/** A scope request this build could not complete. */
const SCOPE_FAILED_TEXT = "The scope request could not be completed.";

/** A listing that no longer describes the engine in force. */
const STALE_LISTING_TEXT =
  "The engine home or connection changed while the agents were read, so no agent list is offered.";

/** A restricted search whose captured set moved under it. */
const STALE_SCOPE_TEXT =
  "The engine or the applied search scope changed while the search ran, so its results are not shown.";

/**
 * The sentence for a listing the host could not produce.
 *
 * @param failure the listing's own reason and detail
 * @returns a non-empty sentence naming both
 */
function listingFailureText(failure: { readonly reason: string; readonly detail: string }): string {
  return `The agents this window may search could not be read (${failure.reason}: ${failure.detail}).`;
}

/**
 * The sentence for a run in which no agent answered.
 *
 * @param failed the agents' failures, in request order
 * @returns a non-empty sentence naming every agent and its reason
 */
function noAgentAnsweredText(
  failed: ReadonlyArray<{ readonly agentId: string; readonly message: string }>,
): string {
  if (failed.length === 0) return "The search could not run for any of the chosen agents.";

  const parts = failed.map((entry) => `agent ${entry.agentId} (${entry.message})`);

  return `The search could not run for any of the chosen agents: ${parts.join("; ")}.`;
}

/* ------------------------------------------------------------------------- */
/* Reading the page's frames                                                 */
/* ------------------------------------------------------------------------- */

/** @param value any value @returns whether it is a plain record */
function readRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;

  return value as Record<string, unknown>;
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

/** One scope frame, read far enough to say what to do with it. */
type ScopeRead =
  | { readonly kind: "list"; readonly requestId: string }
  | { readonly kind: "choose"; readonly requestId: string; readonly agentIds: readonly string[] }
  | { readonly kind: "refused"; readonly requestId: string };

/**
 * Read one panel message as a scope request.
 *
 * Two requests share this family: asking which agents a widening could cover, and
 * asking to apply a chosen set. The selection is read as ids, never as rows, so a
 * page cannot smuggle its own idea of which agents exist: the host re-reads its
 * listing and intersects. A frame that names the kind but carries no readable id
 * is dropped, because there is nobody to answer.
 *
 * @param raw whatever reached the panel's inbound subscription
 * @returns the request, the refusal, or `null` when this message is not one
 */
function readScope(raw: unknown): ScopeRead | null {
  const record = readRecord(raw);

  if (record === null) return null;

  const kind = record["kind"];

  if (kind !== "search.page.scope.list" && kind !== "search.page.scope.choose") return null;

  const requestId = readId(record["requestId"]);

  if (requestId === null) return null;

  if (kind === "search.page.scope.list") return { kind: "list", requestId };

  const rawIds = record["agentIds"];

  // No count ceiling on the selection. The page can offer the whole listing at
  // once, and how many agents a home holds belongs to the home; the policy
  // intersects the ids with the listing it reads again, so a long frame cannot
  // fan out past the agents this window may search. A frame that is not a list
  // of ids is still unreadable, and says so.
  if (!Array.isArray(rawIds)) return { kind: "refused", requestId };

  const agentIds: string[] = [];

  for (const value of rawIds) {
    const id = readId(value);

    if (id === null) return { kind: "refused", requestId };

    agentIds.push(id);
  }

  return { kind: "choose", requestId, agentIds };
}

/* ------------------------------------------------------------------------- */
/* Which agents the applied scope covers                                     */
/* ------------------------------------------------------------------------- */

/**
 * The agents a scope covers when it is a chosen set rather than the panel's
 * default single agent.
 *
 * A one-agent choice is stored by the committed policy as the `single` scope it
 * is. Reporting it as empty when it equals the panel's own agent keeps the
 * default and the chosen set apart, which is what the selector needs to draw two
 * different situations differently.
 *
 * @param scope the applied scope
 * @param binding the panel's trusted pair
 * @returns the covered agent ids, or an empty list for the default scope
 */
function coveredIds(scope: SearchScope, binding: TrustedBinding | null): readonly string[] {
  switch (scope.kind) {
    case "restricted":
      return scope.agentIds;
    case "single":
      return binding !== null && binding.agentId === scope.agentId ? [] : [scope.agentId];
    default:
      return [];
  }
}

/* ------------------------------------------------------------------------- */
/* The control                                                               */
/* ------------------------------------------------------------------------- */

/** What one control is built from. */
export interface SearchPageScopeControlDeps {
  /** The window's scope wiring, or `undefined` when this build has none. */
  readonly scope: SearchScopeWiring | undefined;
  /** The panel's trusted pair, or `null` before one settles. */
  readonly binding: () => TrustedBinding | null;
  /** Post one answer to the document. */
  readonly post: (message: SearchPageScopeAnswerMessage) => void;
  /** Tell the link that the applied scope changed, so an old reading is dropped. */
  readonly onWidened: () => void;
  /** Diagnostic sink: codes and ids, never a query. */
  readonly log: (code: string, detail?: Record<string, unknown>) => void;
}

/** The one object a search page link mounts for this family. */
export interface SearchPageScopeControl {
  /**
   * Take one raw frame.
   *
   * @param raw one message from the panel, unvalidated
   * @returns `true` when the frame belonged to this family and was handled
   */
  receive(raw: unknown): boolean;
}

/**
 * Build the scope control one search page link holds.
 *
 * @param deps the wiring, the pair, the poster and the diagnostic sink
 * @returns the control the link hands every inbound frame to
 */
export function createSearchPageScopeControl(
  deps: SearchPageScopeControlDeps,
): SearchPageScopeControl {
  /** Read the binding in force, treating a throwing getter as none. */
  function readBinding(): TrustedBinding | null {
    try {
      return deps.binding();
    } catch {
      return null;
    }
  }

  /**
   * The agents the applied scope covers right now.
   *
   * @returns the chosen set, or an empty list for the panel's default agent
   */
  function selected(): readonly string[] {
    const wiring = deps.scope;

    if (wiring === undefined) return [];

    const scope = wiring.policy.current();

    return scope === null ? [] : coveredIds(scope, readBinding());
  }

  /**
   * Post one answer, without letting a released panel throw into the flow.
   *
   * @param message the answer to post
   */
  function post(message: SearchPageScopeAnswerMessage): void {
    try {
      deps.post(message);
    } catch {
      // A disposed panel is a panel with no document: there is nowhere to retry.
    }
  }

  /**
   * Answer one listing request.
   *
   * @param wiring the wiring that reads the listing
   * @param requestId the request being answered
   */
  async function list(wiring: SearchScopeWiring, requestId: string): Promise<void> {
    const listing = await wiring.visibleAgents();

    if (!listing.ok) {
      post({ kind: "search.page.scope.failed", requestId, message: listingFailureText(listing) });

      return;
    }

    // The rows are only offered while the connection that produced them is still
    // the one in force: a list verified against another home is not this home's.
    const facts = wiring.facts();

    if (facts.home !== listing.home || facts.generation !== listing.generation) {
      deps.log("SEARCH_SCOPE_AGENTS_STALE", { step: "selector" });
      post({ kind: "search.page.scope.failed", requestId, message: STALE_LISTING_TEXT });

      return;
    }

    post({
      kind: "search.page.scope.listed",
      requestId,
      agents: listing.agents,
      selected: selected(),
    });
  }

  /**
   * Answer one request to apply a chosen set.
   *
   * The committed policy reads the listing again, names every agent the set would
   * cover, and applies it only on the reader's yes. This function adds no rule of
   * its own: it reports what the policy did.
   *
   * @param wiring the window's wiring
   * @param requestId the request being answered
   * @param agentIds the reader's selection
   */
  async function choose(
    wiring: SearchScopeWiring,
    requestId: string,
    agentIds: readonly string[],
  ): Promise<void> {
    const outcome: SearchScopeOutcome = await wiring.policy.widen({ kind: "choose", agentIds });

    if (outcome.status === "widened") {
      deps.onWidened();
      post({
        kind: "search.page.scope.chosen",
        requestId,
        status: "widened",
        selected: coveredIds(outcome.scope, readBinding()),
        message: null,
      });

      return;
    }

    if (outcome.status === "unchanged") {
      post({
        kind: "search.page.scope.chosen",
        requestId,
        status: "unchanged",
        selected: selected(),
        message: null,
      });

      return;
    }

    post({
      kind: "search.page.scope.chosen",
      requestId,
      status: "refused",
      selected: selected(),
      message: outcome.message,
    });
  }

  return {
    receive(raw: unknown): boolean {
      const read = readScope(raw);

      if (read === null) return false;

      const wiring = deps.scope;

      if (wiring === undefined) {
        deps.log("SEARCH_SCOPE_UNAVAILABLE", {});
        post({
          kind: "search.page.scope.failed",
          requestId: read.requestId,
          message: SCOPE_UNAVAILABLE_TEXT,
        });

        return true;
      }

      if (read.kind === "refused") {
        deps.log("SEARCH_SCOPE_UNREADABLE", {});
        post({
          kind: "search.page.scope.failed",
          requestId: read.requestId,
          message: SCOPE_UNREADABLE_TEXT,
        });

        return true;
      }

      const pending =
        read.kind === "list"
          ? list(wiring, read.requestId)
          : choose(wiring, read.requestId, read.agentIds);

      // A rejection here is a broken port, not an answer: the page still hears
      // back, because a control waiting on an id would otherwise never return.
      void pending.catch(() => {
        deps.log("SEARCH_SCOPE_FAILED", {});
        post({
          kind: "search.page.scope.failed",
          requestId: read.requestId,
          message: SCOPE_FAILED_TEXT,
        });
      });

      return true;
    },
  };
}

/* ------------------------------------------------------------------------- */
/* The restricted search                                                     */
/* ------------------------------------------------------------------------- */

/** What one restricted run needs. */
export interface RestrictedSearchPorts {
  /** The shared search action, one call per agent. */
  readonly search: (request: MessageSearchRequest) => Promise<MessageSearchSettled>;
  /** The window's wiring, for the captured set and the final re-check. */
  readonly wiring: SearchScopeWiring;
  /** The panel's trusted pair. */
  readonly binding: TrustedBinding;
  /** The scope and activation the run was captured under. */
  readonly context: SearchScopeAnswerContext;
}

/**
 * Whether the facts in force still match the context a run was captured under.
 *
 * @param ports the wiring and the captured context
 * @returns `true` while the home, activation and applied scope all still agree
 */
function contextStillMatches(ports: RestrictedSearchPorts): boolean {
  const facts = ports.wiring.facts();

  return (
    facts.home === ports.context.home &&
    facts.generation === ports.context.generation &&
    facts.scope !== null &&
    sameSearchScope(facts.scope, ports.context.scope)
  );
}

/**
 * Run one restricted search: one engine call per chosen agent, merged.
 *
 * A refusal for one agent is kept in the coverage and does not abort the others.
 * A moved home, activation or applied scope refuses the whole answer, because a
 * merged reading from two of them describes neither. The merged rows still pass
 * the committed reading re-check, which is the same gate a single-agent answer
 * goes through.
 *
 * @param query the query exactly as the reader typed it
 * @param ports the action, the wiring, the pair and the captured context
 * @returns the merged reading with its coverage, or the failure to draw
 */
export async function runRestrictedSearch(
  query: string,
  ports: RestrictedSearchPorts,
): Promise<SearchPageQuerySettled> {
  const context = ports.context;

  if (context.scope.kind !== "restricted") {
    return { ok: false, failure: { code: "invalid-scope", message: STALE_SCOPE_TEXT } };
  }

  const hits: MessageSearchHit[] = [];
  const seen = new Set<string>();
  const answered: string[] = [];
  const failed: {
    readonly agentId: string;
    readonly code: MessageSearchFailureCode;
    readonly message: string;
  }[] = [];
  let hidden = 0;
  let unattributed = 0;

  for (const agentId of context.scope.agentIds) {
    // Every query re-checks the captured set: a move before this agent's call
    // invalidates the whole run, not just the call it happened before.
    if (!contextStillMatches(ports)) {
      return { ok: false, failure: { code: "invalid-scope", message: STALE_SCOPE_TEXT } };
    }

    // The command envelope always carries the caller's conversation, and the
    // panel's own is the one this caller is in. The engine's search scope is the
    // agent id and its narrowing field is the body's `conversation_id`, which this
    // action never sets for a widened run, so naming the panel's conversation does
    // not narrow another agent's search.
    const settled = await ports.search({
      query,
      runtime: { agentId, conversationId: ports.binding.conversationId },
    });

    if (!settled.ok) {
      failed.push({ agentId, code: settled.failure.code, message: settled.failure.message });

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
    const firstNonRefused = failed.find((entry) => entry.code !== "refused");

    return {
      ok: false,
      failure: {
        code: firstNonRefused === undefined ? "refused" : firstNonRefused.code,
        message: noAgentAnsweredText(failed),
      },
    };
  }

  const coverage: SearchPageCoverage = {
    requested: [...context.scope.agentIds],
    answered,
    failed: failed.map((entry) => ({ agentId: entry.agentId, message: entry.message })),
  };

  const filtered = ports.wiring.filter(
    { hits, empty: hits.length === 0, hidden, unattributed, coverage },
    context,
  );

  if (filtered.status === "refused") {
    return {
      ok: false,
      failure: {
        code: filtered.reason === "scope-changed" ? "invalid-scope" : "unreadable-answer",
        message: filtered.message,
      },
    };
  }

  return { ok: true, reading: filtered.reading };
}
