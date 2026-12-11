/**
 * Which agents one desktop search may cover, and what a reader has to do to
 * widen it to an explicitly chosen set.
 *
 * ## Why the host owns this question
 *
 * A search request reaches this process as a query plus the claimed pane pair.
 * The page cannot see the engine home, cannot list its agents and cannot know
 * whether this window is allowed to read them, so the scope is decided here,
 * from facts the host holds. There are exactly three answers: the one agent the
 * pane's confirmed claim names, an explicitly chosen set intersected with the
 * agents the home in force lists, or a refusal that names the missing fact.
 *
 * ## Why a widening is a confirmation, never a default
 *
 * Crossing agents changes whose words the reader is about to read. A value the
 * host could reach by itself would make that change look like a default, so a
 * widening is proposed with one sentence naming every agent the applied scope
 * would cover, and it is applied only after the reader answers yes. A dismissal
 * keeps the previous scope exactly as it was: a reader who declined must not
 * read results from an agent they did not choose.
 *
 * ## Why the home and generation are part of the key
 *
 * An agent id only means something inside one engine home, and a child restart
 * serves the same ids from what is, for this purpose, a new engine. A scope
 * confirmed for one pair in one home under one generation is therefore not a
 * fact about any other, and the stored grant is dropped the moment the key no
 * longer matches.
 *
 * ## Why an unknown fact is never a permissive answer
 *
 * A listing that could not be read, a home the host cannot name and a
 * confirmation that threw are all classified refusals. Only a host that can name
 * the home in force and read its agents may widen a search, and only a literal
 * `true` from the confirmation applies one.
 */

import { listAgentRecords } from "@haruyuki/core";
import type { AgentCommandPort, CommandReply } from "@haruyuki/core";

/* ------------------------------------------------------------------------- */
/* The facts a scope belongs to                                              */
/* ------------------------------------------------------------------------- */

/** The engine home and connection generation in force. */
export interface EngineFacts {
  /** The engine home token the shell is serving. */
  readonly home: string;
  /** The connection generation, which moves when the engine child restarts. */
  readonly generation: number;
}

/** The pane pair a search runs under; the identity a scope is confirmed for. */
export interface SearchPair {
  /** The agent the pane's own claim was verified for. */
  readonly agentId: string;
  /** The conversation the pane's own claim was verified for. */
  readonly conversationId: string;
}

/** One pane pair with the connection serving it, or `null` before one is known. */
export interface SearchScopeBinding extends SearchPair {
  /** The home in force, or `null` when the host cannot name one. */
  readonly home: string | null;
  /** The generation in force, or `null` when the host cannot name one. */
  readonly generation: number | null;
}

/** Which agents one search may cover. */
export type SearchScope =
  /** The one agent the pane's own claim names. */
  | { readonly kind: "single"; readonly agentId: string }
  /** An explicitly confirmed set of agents the host can see. Never empty. */
  | { readonly kind: "restricted"; readonly agentIds: readonly string[] };

/** The scope in force, as a search surface reads it. */
export type SearchScopeSnapshot =
  /** One agent to search; its id is the one the scope covers. */
  | { readonly kind: "single"; readonly agentId: string }
  /** An explicitly confirmed set, in the host listing's order. */
  | { readonly kind: "restricted"; readonly agentIds: readonly string[] }
  /**
   * A widening was confirmed earlier but the current connection cannot be
   * named, so this build cannot prove it still applies. Refused rather than
   * narrowed: a partial answer under a scope the reader chose would be a lie.
   */
  | { readonly kind: "unstable" };

/* ------------------------------------------------------------------------- */
/* The agent listing                                                         */
/* ------------------------------------------------------------------------- */

/** One agent the engine listed, in the terms a selector draws it. */
export interface HostAgent {
  /** The engine's id for the agent; the identity a scope names. */
  readonly id: string;
  /** The engine's display name, falling back to the id when it named none. */
  readonly name: string;
  /** The agent's own description, when the engine reported one. */
  readonly description?: string;
}

/** Why a host could not read which agents its home lists. */
export type HostAgentListingFailure =
  /** The command path threw or answered nothing a listing could be read from. */
  | "request-failed"
  /** The engine answered with its own refusal. */
  | "refused"
  /** The home or the connection generation changed while the listing was read. */
  | "stale"
  /** The host has no home to read a listing from. */
  | "home-unknown";

/** What one listing read produced. */
export type HostAgentListing =
  | { readonly ok: true; readonly agents: readonly HostAgent[] }
  | {
      readonly ok: false;
      readonly reason: HostAgentListingFailure;
      /** Non-empty: what could not be read, in English ASCII. */
      readonly detail: string;
    };

/** Diagnostic sink: codes and counts, never a query or agent content. */
export type SearchScopeLog = (code: string, detail?: Record<string, unknown>) => void;

/** The preference port an agent listing never reads; the shared verb requires one. */
const UNUSED_PREFERENCES = {
  get: (): undefined => undefined,
  set: (): void => undefined,
  delete: (): void => undefined,
};

/**
 * Read the agents the home in force lists, verified against the connection.
 *
 * The listing is read through the shared agent verb so the decode and its
 * refusal vocabulary stay in one place, and the facts are read on both sides of
 * the engine call: a reply is only about the child that answered it, so a home
 * or activation that moved while the listing was in flight answers `stale`
 * instead of naming agents of an engine this window has left.
 *
 * @param options the command path and the connection getter
 * @returns one read, answering every failure as a value
 */
export function createHostAgentLister(options: {
  /** The shell's command path, as the shared verb sends through. */
  readonly invoke: (call: unknown) => Promise<CommandReply>;
  /** The home and generation in force, or `null` when not known. */
  readonly facts: () => EngineFacts | null;
  /** Diagnostic sink. */
  readonly log?: SearchScopeLog;
}): () => Promise<HostAgentListing> {
  const log = options.log ?? ((): void => undefined);

  return async (): Promise<HostAgentListing> => {
    let before: EngineFacts | null = null;

    try {
      before = options.facts();
    } catch {
      before = null;
    }

    if (before === null || before.home.trim() === "") {
      return { ok: false, reason: "home-unknown", detail: "no engine home is in force" };
    }

    const port: AgentCommandPort = {
      invoke: (call) => options.invoke(call),
      preferences: UNUSED_PREFERENCES,
      connection: () => before ?? { home: "", generation: -1 },
    };

    const listed = await listAgentRecords(port);
    let after: EngineFacts | null = null;

    try {
      after = options.facts();
    } catch {
      after = null;
    }

    if (after === null || after.home !== before.home || after.generation !== before.generation) {
      log("SEARCH_SCOPE_AGENTS_STALE", {});

      return {
        ok: false,
        reason: "stale",
        detail: "the engine home or connection changed while the agent listing was read",
      };
    }

    if (!listed.ok) {
      log("SEARCH_SCOPE_AGENTS_UNREADABLE", { reason: listed.code });

      return listed.code === "REFUSED"
        ? { ok: false, reason: "refused", detail: listed.detail }
        : { ok: false, reason: "request-failed", detail: listed.detail };
    }

    return {
      ok: true,
      agents: listed.value.map((agent) => ({
        id: agent.id,
        name: agent.name === "" ? agent.id : agent.name,
        ...(agent.description === null ? {} : { description: agent.description }),
      })),
    };
  };
}

/* ------------------------------------------------------------------------- */
/* The decision                                                              */
/* ------------------------------------------------------------------------- */

/** Why a chosen set was not applied. */
export type SearchScopeRefusalReason =
  /** The host cannot name the home or generation this pane belongs to. */
  | "no-binding"
  /** The agents this home lists could not be read. */
  | "agent-list-unavailable"
  /** The reader named no agent. */
  | "empty-selection"
  /** None of the chosen agents is listed in this home. */
  | "no-visible-agent"
  /** The binding, home or activation moved while the set was being confirmed. */
  | "stale";

/** One agent set the confirmation names, and the sentence that asks. */
export interface SearchScopeProposal {
  /** The scope that would apply after a yes. */
  readonly scope: SearchScope;
  /** Every agent the proposal covers, in the host listing's order. */
  readonly agents: readonly HostAgent[];
  /** Chosen ids this home does not list, in the order the reader named them. */
  readonly unlisted: readonly string[];
  /** The one sentence the dialog shows, naming every covered agent. */
  readonly text: string;
}

/** What one rewrite of the applied scope is allowed to do. */
export type SearchScopeDecision =
  | { readonly status: "propose"; readonly proposal: SearchScopeProposal }
  | {
      readonly status: "refuse";
      readonly reason: SearchScopeRefusalReason;
      /** The host's own sentence; never empty. */
      readonly message: string;
    };

/** One flat list of the agent ids a scope covers. */
export function coveredAgentIds(scope: SearchScope): readonly string[] {
  return scope.kind === "single" ? [scope.agentId] : scope.agentIds;
}

/**
 * Whether two scopes cover the same agents.
 *
 * @param a one scope @param b another scope
 * @returns whether they are the same grant
 */
export function sameSearchScope(a: SearchScope, b: SearchScope): boolean {
  if (a.kind !== b.kind) return false;

  const first = coveredAgentIds(a);
  const second = coveredAgentIds(b);

  if (first.length !== second.length) return false;

  const covered = new Set(first);

  return second.every((id) => covered.has(id));
}

/**
 * Whether one scope covers one agent.
 *
 * @param scope the scope @param agentId the agent a result names
 * @returns whether the scope may show and open that agent's result
 */
export function searchScopeCovers(scope: SearchScope, agentId: string): boolean {
  return scope.kind === "single" ? scope.agentId === agentId : scope.agentIds.includes(agentId);
}

/** @param agentId a host-listed id @returns the sentence that names one agent */
function agentText(agentId: string): string {
  return `agent ${agentId}`;
}

/** @param agentIds the ids to name @returns them as one readable list */
function agentListText(agentIds: readonly string[]): string {
  return agentIds.map(agentText).join(", ");
}

/**
 * Describe the scope a reader currently has, for the sentence that asks to
 * replace it.
 *
 * @param scope the scope being replaced
 * @returns the phrase the confirmation uses
 */
function previousText(scope: SearchScope): string {
  return scope.kind === "single"
    ? `${agentText(scope.agentId)} alone`
    : agentListText(scope.agentIds);
}

/**
 * Decide what a widening to a chosen set would cover.
 *
 * The intersection with the host's listing is the whole rule: an id the home
 * does not list cannot be searched, and a set that survives as one agent is
 * stated as the `single` scope it now is. The unlisted ids travel in the
 * proposal so the reader learns their selection was narrower than they asked,
 * instead of reading fewer results as complete ones.
 *
 * @param inputs the chosen ids, the scope in force and the host's listing
 * @returns the proposal, or the refusal naming the missing fact
 */
export function decideChosenScope(inputs: {
  readonly agentIds: readonly string[];
  readonly previous: SearchScope;
  readonly listing: HostAgentListing;
}): SearchScopeDecision {
  const seen = new Set<string>();
  const wanted: string[] = [];

  for (const id of inputs.agentIds) {
    if (typeof id !== "string" || id.trim() === "") continue;
    if (seen.has(id)) continue;

    seen.add(id);
    wanted.push(id);
  }

  if (wanted.length === 0) {
    return {
      status: "refuse",
      reason: "empty-selection",
      message: `No agent was named, so the search stays on ${previousText(inputs.previous)}.`,
    };
  }

  const listing = inputs.listing;

  if (!listing.ok) {
    return {
      status: "refuse",
      reason: "agent-list-unavailable",
      message: `The agents this home lists could not be read (${listing.detail}), so the search stays on ${previousText(inputs.previous)}.`,
    };
  }

  const listed = new Set(listing.agents.map((agent) => agent.id));
  const agents = listing.agents.filter((agent) => seen.has(agent.id));
  const unlistedIds = wanted.filter((id) => !listed.has(id));
  const unlisted = unlistedIds.length;

  if (agents.length === 0) {
    return {
      status: "refuse",
      reason: "no-visible-agent",
      message: `None of the chosen agents is listed in this home, so the search stays on ${previousText(inputs.previous)}.`,
    };
  }

  // A chosen set is kept as a set even when one id survives: the reader chose
  // agents explicitly, and a later listing change must not silently turn that
  // choice into the pane's default agent.
  const scope: SearchScope = { kind: "restricted", agentIds: agents.map((agent) => agent.id) };

  const covered = coveredAgentIds(scope);
  const suffix =
    unlisted === 0
      ? ""
      : ` Chosen agents this home does not list are left out: ${agentListText(unlistedIds)}.`;

  return {
    status: "propose",
    proposal: {
      scope,
      agents,
      unlisted: unlistedIds,
      // The scope stores these ids and nothing else, so the sentence has to say
      // what the ids are a snapshot of: the home's listing at the moment the
      // reader confirmed. An agent created afterwards is not covered, and the
      // confirmation must not imply it is.
      text: `Search ${agentListText(covered)} instead of ${previousText(inputs.previous)}? This search will cover ${covered.length} ${covered.length === 1 ? "agent" : "agents"} as this home lists them now; an agent created afterwards is not included.${suffix}`,
    },
  };
}

/* ------------------------------------------------------------------------- */
/* The policy                                                                */
/* ------------------------------------------------------------------------- */

/** What one scope request did. */
export type SearchScopeOutcome =
  | {
      readonly status: "widened";
      /** The scope that applies after the confirmation. */
      readonly scope: SearchScope;
      /** The chosen set the reader confirmed; empty means the default single agent. */
      readonly selected: readonly string[];
      /** The agents the confirmation named, in the listing's order. */
      readonly agents: readonly HostAgent[];
      /** The sentence the reader confirmed. */
      readonly text: string;
    }
  | {
      readonly status: "unchanged";
      readonly reason: "already" | "declined";
      /** The chosen set in force before and after: a cancel changes nothing. */
      readonly selected: readonly string[];
      /** The question shown, or `null` when no dialog was opened. */
      readonly text: string | null;
    }
  | {
      readonly status: "refused";
      readonly reason: SearchScopeRefusalReason;
      /** The chosen set in force; a refusal never applies the request. */
      readonly selected: readonly string[];
      /** The host's sentence; never empty. */
      readonly message: string;
    };

/** One scope a reader confirmed, and the binding it belongs to. */
interface AppliedScope {
  /** The binding key the scope was confirmed under. */
  readonly key: string;
  /** The pane pair the scope belongs to, without the connection. */
  readonly pairKey: string;
  /** The scope itself. */
  readonly scope: SearchScope;
  /** The ids the confirmation named. */
  readonly selected: readonly string[];
}

/** What one control is built from. */
export interface SearchScopeControlPorts {
  /** The home and generation in force, or `null` when not known. */
  readonly facts: () => EngineFacts | null;
  /** Reads the agents the home in force lists. */
  readonly listAgents: () => Promise<HostAgentListing>;
  /** Shows the confirmation sentence; `false` is a dismissal and cancels. */
  readonly confirm: (text: string) => Promise<boolean>;
  /** Diagnostic sink. */
  readonly log?: SearchScopeLog;
}

/** The scope decisions one search surface consults. */
export interface SearchScopeControl {
  /**
   * The scope a search for this pane would cover right now.
   *
   * `unstable` is the answer when a widening was confirmed earlier but the
   * current connection cannot be named; a surface must refuse rather than fall
   * back to the pane's single agent.
   */
  snapshot(pair: SearchPair): SearchScopeSnapshot;
  /**
   * Ask for one chosen set.
   *
   * Reads the host's listing, names every agent the set would cover, asks the
   * reader, and applies the set only on a yes. Never rejects.
   */
  widen(pair: SearchPair, agentIds: readonly string[]): Promise<SearchScopeOutcome>;
  /** Forget a confirmed widening, falling back to the pane's single agent. */
  reset(): void;
}

/**
 * The key one pane pair is remembered under, without the connection.
 *
 * Two runs of the same pane under two engines share this key and differ in the
 * binding key, which is how a surface tells "this pane's grant needs re-reading"
 * from "this grant belongs to another pane".
 *
 * @param pair the pane pair @returns a stable key
 */
function pairKeyOf(pair: SearchPair): string {
  return JSON.stringify([pair.agentId, pair.conversationId]);
}

/**
 * The key a confirmed scope is remembered under.
 *
 * @param binding the binding to key @returns a stable key
 */
function scopeKeyOf(binding: SearchScopeBinding): string {
  return JSON.stringify([
    binding.agentId,
    binding.conversationId,
    binding.home,
    binding.generation,
  ]);
}

/**
 * Build the scope control one window's search consults.
 *
 * @param ports the facts, the listing read and the confirmation
 * @returns the control the search route and its scope frames read
 */
export function createSearchScopeControl(ports: SearchScopeControlPorts): SearchScopeControl {
  const log = ports.log ?? ((): void => undefined);

  /** The one scope a reader confirmed, with the binding it belongs to. */
  let applied: AppliedScope | null = null;

  /**
   * The binding in force for one pane pair.
   *
   * @param pair the verified pane pair
   * @returns the binding, or `null` when the host cannot name the connection
   */
  function bindingOf(pair: SearchPair): SearchScopeBinding | null {
    let facts: EngineFacts | null = null;

    try {
      facts = ports.facts();
    } catch {
      facts = null;
    }

    if (facts === null || facts.home.trim() === "") return null;
    if (!Number.isSafeInteger(facts.generation)) return null;

    return {
      agentId: pair.agentId,
      conversationId: pair.conversationId,
      home: facts.home,
      generation: facts.generation,
    };
  }

  /**
   * The scope in force for one binding.
   *
   * A stored scope is only the answer while the key still matches; the moment
   * it does not, the stored grant is dropped rather than kept for a binding that
   * may never come back.
   *
   * @param binding the binding in force @returns the scope in force
   */
  function scopeFor(binding: SearchScopeBinding): SearchScope {
    if (applied !== null && applied.key === scopeKeyOf(binding)) return applied.scope;

    if (applied !== null) {
      applied = null;
      log("SEARCH_SCOPE_RESET", {});
    }

    return { kind: "single", agentId: binding.agentId };
  }

  /**
   * Ask the reader to confirm one proposal; only a literal `true` widens.
   *
   * @param proposal the sentence and the scope behind it
   * @returns whether the reader confirmed it
   */
  async function askReader(proposal: SearchScopeProposal): Promise<boolean> {
    try {
      return (await ports.confirm(proposal.text)) === true;
    } catch {
      log("SEARCH_SCOPE_CONFIRM_FAILED", {});

      return false;
    }
  }

  /**
   * The chosen set currently applied for one pair, or empty for the default.
   *
   * @param pair the verified pair @returns the ids the reader chose
   */
  function selectedFor(pair: SearchPair): readonly string[] {
    const binding = bindingOf(pair);

    if (binding === null || applied === null) return [];
    if (applied.key !== scopeKeyOf(binding)) return [];

    return applied.selected;
  }

  return {
    snapshot(pair: SearchPair): SearchScopeSnapshot {
      const binding = bindingOf(pair);

      if (binding === null)
        return applied === null ? { kind: "single", agentId: pair.agentId } : { kind: "unstable" };

      if (applied !== null) {
        if (applied.key === scopeKeyOf(binding)) {
          const scope = applied.scope;

          return scope.kind === "single"
            ? { kind: "single", agentId: scope.agentId }
            : { kind: "restricted", agentIds: scope.agentIds };
        }

        // The same pane under another home or generation: the confirmed set is
        // not a fact about the engine serving it now, and narrowing it to the
        // pane's own agent would read as the reader's chosen answer. Refuse
        // until a new confirmation re-reads the listing.
        if (applied.pairKey === pairKeyOf(pair)) return { kind: "unstable" };

        applied = null;
        log("SEARCH_SCOPE_RESET", {});
      }

      return { kind: "single", agentId: binding.agentId };
    },

    async widen(pair: SearchPair, agentIds: readonly string[]): Promise<SearchScopeOutcome> {
      const start = bindingOf(pair);

      if (start === null) {
        log("SEARCH_SCOPE_REFUSED", { reason: "no-binding" });

        return {
          status: "refused",
          reason: "no-binding",
          selected: [],
          message:
            "This window cannot name the engine home and connection this search runs on, so a wider search scope cannot be applied.",
        };
      }

      const previous = scopeFor(start);

      // A request that names no agent cannot narrow or widen anything, so it is
      // refused before the engine is asked for a listing.
      if (!agentIds.some((id) => typeof id === "string" && id.trim() !== "")) {
        log("SEARCH_SCOPE_REFUSED", { reason: "empty-selection" });

        return {
          status: "refused",
          reason: "empty-selection",
          selected: selectedFor(pair),
          message: `No agent was named, so the search stays on ${previousText(previous)}.`,
        };
      }

      let listing: HostAgentListing;

      try {
        listing = await ports.listAgents();
      } catch (error) {
        listing = {
          ok: false,
          reason: "request-failed",
          detail:
            error instanceof Error && error.message !== "" ? error.message : "the listing threw",
        };
      }

      const afterListing = bindingOf(pair);

      if (afterListing === null || scopeKeyOf(afterListing) !== scopeKeyOf(start)) {
        applied = null;
        log("SEARCH_SCOPE_STALE", { step: "listing" });

        return {
          status: "refused",
          reason: "stale",
          selected: [],
          message:
            "The conversation or the engine changed while the agents were being read, so nothing was changed.",
        };
      }

      const decision = decideChosenScope({ agentIds, previous, listing });

      if (decision.status === "refuse") {
        log("SEARCH_SCOPE_REFUSED", { reason: decision.reason });

        return {
          status: "refused",
          reason: decision.reason,
          selected: selectedFor(pair),
          message: decision.message,
        };
      }

      const proposal = decision.proposal;

      if (sameSearchScope(proposal.scope, previous) && proposal.unlisted.length === 0) {
        return {
          status: "unchanged",
          reason: "already",
          selected: coveredAgentIds(proposal.scope),
          text: null,
        };
      }

      const confirmed = await askReader(proposal);
      const afterConfirm = bindingOf(pair);

      if (afterConfirm === null || scopeKeyOf(afterConfirm) !== scopeKeyOf(afterListing)) {
        applied = null;
        log("SEARCH_SCOPE_STALE", { step: "confirm" });

        return {
          status: "refused",
          reason: "stale",
          selected: [],
          message:
            "The conversation or the engine changed while the scope was being confirmed, so nothing was changed.",
        };
      }

      if (!confirmed) {
        log("SEARCH_SCOPE_DECLINED", {});

        return {
          status: "unchanged",
          reason: "declined",
          selected: selectedFor(pair),
          text: proposal.text,
        };
      }

      applied = {
        key: scopeKeyOf(afterConfirm),
        pairKey: pairKeyOf(pair),
        scope: proposal.scope,
        selected: coveredAgentIds(proposal.scope),
      };

      log("SEARCH_SCOPE_WIDENED", {
        kind: proposal.scope.kind,
        agents: proposal.agents.length,
      });

      return {
        status: "widened",
        scope: proposal.scope,
        selected: coveredAgentIds(proposal.scope),
        agents: proposal.agents,
        text: proposal.text,
      };
    },

    reset(): void {
      applied = null;
    },
  };
}

/* ------------------------------------------------------------------------- */
/* The open re-check                                                         */
/* ------------------------------------------------------------------------- */

/** The three ids one result row names. */
export interface SearchHitTarget {
  /** The agent that owns the message. */
  readonly agentId: string;
  /** The conversation the message is in. */
  readonly conversationId: string;
  /** The message the row showed. */
  readonly messageId: string;
}

/** The facts one settled search was produced under. */
export interface SettledSearchFacts {
  /** The scope the query was sent under. */
  readonly scope: SearchScope;
  /** The engine home the query was sent to. */
  readonly home: string;
  /** The connection generation the query was sent under. */
  readonly generation: number;
}

/** @param value any value @returns the non-blank string, or `null` */
function readId(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/**
 * Read the triple one hit names.
 *
 * @param value whatever the page posted as the row to open
 * @returns the triple, or `null` when it names none
 */
export function readSearchHitTarget(value: unknown): SearchHitTarget | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;

  const record = value as Record<string, unknown>;
  const agentId = readId(record["agentId"]);
  const conversationId = readId(record["conversationId"]);
  const messageId = readId(record["messageId"]);

  if (agentId === null || conversationId === null || messageId === null) return null;

  return { agentId, conversationId, messageId };
}

/** What one hit's re-check produced. */
export type SearchHitVerdict =
  | { readonly ok: true; readonly target: SearchHitTarget }
  | {
      readonly ok: false;
      readonly reason: "unreadable" | "unsettled" | "stale" | "out-of-scope";
      /** The host's own sentence; never empty. */
      readonly message: string;
    };

/** The sentence for a row this build cannot read. */
const UNREADABLE_HIT_TEXT =
  "The result did not name an agent, a conversation and a message this host can read, so nothing was opened.";

/** The sentence for a row with no settled search behind it. */
const UNSETTLED_HIT_TEXT =
  "This result does not belong to the search on screen, so nothing was opened.";

/** The sentence for a row produced under an engine the host has left. */
const STALE_HIT_TEXT =
  "The engine home or connection changed after this search ran, so this result is no longer proven and nothing was opened.";

/** The sentence for a row the applied scope no longer covers. */
const OUT_OF_SCOPE_TEXT =
  "The applied search scope does not cover this result's agent, so nothing was opened.";

/**
 * The sentence that asks before opening another agent's result.
 *
 * Opening changes whose conversation the reader is in, so the question names
 * both agents and the result itself: the reader can decline without having to
 * remember which row was pressed. It is a host sentence, not a page one -- the
 * dialog is drawn by the shell that owns the window, before anything opens.
 *
 * @param target the row the reader pressed
 * @param boundAgentId the agent this pane's conversation belongs to
 * @returns the question
 */
export function searchHitConfirmationText(target: SearchHitTarget, boundAgentId: string): string {
  return `Open the message from agent ${target.agentId} (conversation ${target.conversationId})? This pane's conversation belongs to agent ${boundAgentId}, so opening it shows a message from another agent.`;
}

/**
 * Re-check one row against the search that produced it and the facts in force.
 *
 * The four questions are asked in the order a reader would ask them: is this a
 * requestable row at all, is there a settled search it belongs to, is that
 * search still about the engine in force, and does the applied scope still
 * cover the agent the row names. The row is handed back only when all four
 * answers agree.
 *
 * @param hit whatever the page posted as the row to open
 * @param settled the facts the search that produced the row settled under
 * @param facts the home and generation in force now
 * @param current the scope in force now, or `null` when it cannot be determined
 * @returns the target to open, or the refusal with the host's sentence
 */
export function checkSearchHitOpening(
  hit: unknown,
  settled: SettledSearchFacts | null,
  facts: EngineFacts | null,
  current: SearchScope | null,
): SearchHitVerdict {
  const target = readSearchHitTarget(hit);

  if (target === null) return { ok: false, reason: "unreadable", message: UNREADABLE_HIT_TEXT };

  if (settled === null) return { ok: false, reason: "unsettled", message: UNSETTLED_HIT_TEXT };

  if (
    facts === null ||
    facts.home !== settled.home ||
    facts.generation !== settled.generation ||
    current === null
  ) {
    return { ok: false, reason: "stale", message: STALE_HIT_TEXT };
  }

  if (!sameSearchScope(current, settled.scope)) {
    return { ok: false, reason: "stale", message: STALE_HIT_TEXT };
  }

  if (!searchScopeCovers(current, target.agentId)) {
    return { ok: false, reason: "out-of-scope", message: OUT_OF_SCOPE_TEXT };
  }

  return { ok: true, target };
}
