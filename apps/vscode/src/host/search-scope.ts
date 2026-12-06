/**
 * Which agents one search may cover, and what a reader has to do to widen it.
 *
 * ## Why the host owns this question
 *
 * A search request reaches the host as a query plus, at most, the document's
 * claim that the reader asked for a wider answer. That claim is not a
 * permission: the page cannot see the engine home, cannot list its agents and
 * cannot know whether this reader may read all of them. The scope is therefore
 * decided here, from facts the host holds, and the decision has exactly three
 * shapes:
 *
 * - `single`: the agent the panel's confirmed binding names. This is the default
 *   and the answer whenever the reader asked for nothing wider.
 * - `restricted`: an explicitly chosen set of agents, intersected with the
 *   agents the host can see. A chosen id the home does not list is left out, and
 *   the confirmation says so.
 * - `all`: every agent the home lists, granted only when the host holds a
 *   whole-home permission for the home in force *and* the reader explicitly
 *   confirmed the widening.
 *
 * ## Why the widening is a confirmation, never a default
 *
 * Crossing agents changes whose words the reader is about to read. A value the
 * host could reach by itself would make that change look like a default, so a
 * widening is proposed with a sentence that names every agent the applied scope
 * would cover, and it is applied only after the reader answers yes. A dismissal
 * keeps the previous scope exactly as it was: there is no "narrower but maybe
 * still useful" fallback, because a reader who declined must not read results
 * from an agent they did not choose.
 *
 * ## Why the decision is pure and the policy is a small state machine
 *
 * The rules above are pure functions over the request, the binding, the host's
 * agent listing and the permission port. The state machine around them owns two
 * things only: the scope a reader already confirmed, and the fact that it
 * belongs to one binding. That makes every refusal reachable in a test without
 * an engine, and it keeps the sentence the reader sees beside the rule that
 * produced it.
 *
 * ## Why a confirmed widening is not remembered across a binding change
 *
 * A widened scope names agents of one home, confirmed against one activation.
 * When the panel's binding moves to another agent or conversation, or the home
 * or child generation changes, the previous grant is no longer about anything
 * the reader can still see: the policy falls back to the new binding's single
 * agent. A reader who wants the wider scope again confirms it again.
 *
 * ## Why an unknown permission is a refusal
 *
 * There is no arm in which missing information widens a search. An absent
 * permission port, a home that cannot be named and a permission port that
 * throws each produce a classified refusal reason with the host's sentence; only
 * a port that answers `true` for the home in force allows the `all` scope.
 */

import type { HostAgent, HostAgentListing, HostAgentLister } from "./search-scope-agents.js";

/* ------------------------------------------------------------------------- */
/* The scope                                                                 */
/* ------------------------------------------------------------------------- */

/** Which agents one search may cover. */
export type SearchScope =
  /** The one agent the panel's confirmed binding names. */
  | { readonly kind: "single"; readonly agentId: string }
  /** An explicitly chosen set of agents the host can see. Never empty. */
  | { readonly kind: "restricted"; readonly agentIds: readonly string[] }
  /** Every agent the home lists, granted by permission and explicit consent. */
  | { readonly kind: "all" };

/**
 * The binding a scope belongs to.
 *
 * The home and the generation are part of it on purpose: an agent id is only
 * meaningful inside one home, and a child that restarted serves the same ids in
 * what is, for this purpose, a new engine. Either may be `null` when the host
 * has not settled one yet; then only the `single` scope can be answered, and a
 * widening that needs the home is refused.
 */
export interface SearchScopeBinding {
  /** The agent the panel's search runs under. */
  readonly agentId: string;
  /** The conversation the panel confirmed. */
  readonly conversationId: string;
  /** The engine home in force, or `null` before one is known. */
  readonly home: string | null;
  /** The child activation in force, or `null` before one is known. */
  readonly generation: number | null;
}

/**
 * What the reader asked for.
 *
 * `keep` is the state a page posts when its scope control was not touched: it
 * is not a widening and must not open a dialog. `choose` names ids, never a
 * listing row, so the request cannot smuggle a page-side idea of which agents
 * exist. `every-agent` is the one request that needs the whole-home permission.
 */
export type SearchScopeAsk =
  | { readonly kind: "keep" }
  | { readonly kind: "choose"; readonly agentIds: readonly string[] }
  | { readonly kind: "every-agent" };

/** Why a scope request was not applied. */
export type SearchScopeRefusalReason =
  /** The panel has no confirmed binding, so no scope can be answered. */
  | "no-binding"
  /** The host could not read which agents its home lists. */
  | "agent-list-unavailable"
  /** The reader named no agent. */
  | "empty-selection"
  /** None of the chosen agents is listed in this home. */
  | "no-visible-agent"
  /** The host cannot name the home whose permission a widening needs. */
  | "permission-unknown"
  /** The host holds no permission to read every agent of that home. */
  | "permission-refused"
  /** The permission could not be read; an unanswerable policy never widens. */
  | "permission-failed"
  /** The binding, home or activation moved while the scope was being confirmed. */
  | "stale";

/**
 * The host's whole-home permission for one engine home.
 *
 * The same question the desktop shell's policy asks, declared structurally so
 * this shell shares the decision without importing another application. A host
 * cannot get a grant by leaving the port absent: absent is
 * `permission-unknown`.
 */
export interface SearchScopePermissionPort {
  /** @param home the engine home a widened search would read @returns whether every agent there is readable */
  readonly isAllAgentsReadable: (home: string) => boolean;
}

/** Diagnostic sink: codes and ids, never a query or a message. */
export type SearchScopeLog = (code: string, detail?: Record<string, unknown>) => void;

/* ------------------------------------------------------------------------- */
/* The decision                                                              */
/* ------------------------------------------------------------------------- */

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

/** What one rewrite of the scope is allowed to do. */
export type SearchScopeDecision =
  | { readonly status: "keep" }
  | { readonly status: "propose"; readonly proposal: SearchScopeProposal }
  | {
      readonly status: "refuse";
      readonly reason: SearchScopeRefusalReason;
      /** The host's own sentence; never empty. */
      readonly message: string;
    };

/** The permission answer for the `all` arm. */
export type SearchScopePermissionDecision =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly reason: Extract<
        SearchScopeRefusalReason,
        "permission-unknown" | "permission-refused" | "permission-failed"
      >;
      /** The host's own sentence; never empty. */
      readonly message: string;
    };

/** The facts one decision is made from. */
export interface SearchScopeDecisionInputs {
  /** What the reader asked for. */
  readonly ask: SearchScopeAsk;
  /** The binding the scope would belong to. */
  readonly binding: SearchScopeBinding;
  /** The scope in force now; what an applied change would replace. */
  readonly previous: SearchScope;
  /** The host's own listing of the agents in force, when one was read. */
  readonly listing: HostAgentListing | null;
  /** The host's whole-home permission port, or `null` when it wired none. */
  readonly permissions: SearchScopePermissionPort | null;
}

/** @param agentId a host-listed id @returns the sentence that names one agent */
function agentText(agentId: string): string {
  return `agent ${agentId}`;
}

/**
 * @param agentIds the ids to name @returns them as one readable list
 */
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
  switch (scope.kind) {
    case "single":
      return `${agentText(scope.agentId)} alone`;
    case "restricted":
      return agentListText(scope.agentIds);
    default:
      return "every agent this home lists";
  }
}

/**
 * Decide what a widening to a restricted set would cover.
 *
 * The intersection with the host's listing is the whole rule: an id the home
 * does not list cannot be searched, and a set that survives as one agent is
 * stated as the `single` scope it now is. The unlisted ids are kept in the
 * proposal so the reader learns their selection was narrower than they asked,
 * instead of reading fewer results as complete ones.
 *
 * @param inputs the request, the binding and the host's listing
 * @returns the proposal, or the refusal naming the missing fact
 */
function decideChosen(
  inputs: SearchScopeDecisionInputs,
  agentIds: readonly string[],
): SearchScopeDecision {
  const seen = new Set<string>();
  const wanted: string[] = [];

  for (const id of agentIds) {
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

  if (listing === null || !listing.ok) {
    const detail = listing === null ? "no listing was read" : listing.detail;

    return {
      status: "refuse",
      reason: "agent-list-unavailable",
      message: `The agents this home lists could not be read (${detail}), so the search stays on ${previousText(inputs.previous)}.`,
    };
  }

  const listed = new Set(listing.agents.map((agent) => agent.id));
  const agents = listing.agents.filter((agent) => seen.has(agent.id));
  const unlisted = wanted.filter((id) => !listed.has(id));

  if (agents.length === 0) {
    return {
      status: "refuse",
      reason: "no-visible-agent",
      message: `None of the chosen agents is listed in this home, so the search stays on ${previousText(inputs.previous)}.`,
    };
  }

  const scope: SearchScope =
    agents.length === 1
      ? { kind: "single", agentId: agents[0]?.id ?? inputs.binding.agentId }
      : { kind: "restricted", agentIds: agents.map((agent) => agent.id) };

  const covered = scope.kind === "restricted" ? scope.agentIds : [scope.agentId];
  const suffix =
    unlisted.length === 0
      ? ""
      : ` Chosen agents this home does not list are left out: ${agentListText(unlisted)}.`;

  return {
    status: "propose",
    proposal: {
      scope,
      agents,
      unlisted,
      // The scope stores this intersection and nothing else, so the sentence has
      // to say what the ids are a snapshot of: the home's listing at the moment
      // the reader confirmed. An agent created afterwards is not covered, and
      // the confirmation must not imply it is.
      text: `Search ${agentListText(covered)} instead of ${previousText(inputs.previous)}? This search will cover ${covered.length} ${covered.length === 1 ? "agent" : "agents"} as this home lists them now; an agent created afterwards is not included.${suffix}`,
    },
  };
}

/**
 * Decide whether the host may search every agent of the binding's home.
 *
 * Every arm but a true answer is a named refusal, because a widening is the one
 * direction missing information must not be read as consent.
 *
 * @param binding the binding in force
 * @param permissions the host's permission port, or `null`
 * @returns the permission decision
 */
export function decideAllAgentsPermission(
  binding: SearchScopeBinding,
  permissions: SearchScopePermissionPort | null,
): SearchScopePermissionDecision {
  const home = binding.home;

  if (home === null || home.trim() === "") {
    return {
      ok: false,
      reason: "permission-unknown",
      message:
        "This host cannot name the engine home whose permission a widened search needs, " +
        "so searching every agent is refused.",
    };
  }

  if (permissions === null) {
    return {
      ok: false,
      reason: "permission-unknown",
      message: "This host has no permission for that home, so searching every agent is refused.",
    };
  }

  try {
    return permissions.isAllAgentsReadable(home) === true
      ? { ok: true }
      : {
          ok: false,
          reason: "permission-refused",
          message:
            "This host may not read every agent of that home, so searching every agent is refused.",
        };
  } catch {
    return {
      ok: false,
      reason: "permission-failed",
      message:
        "The permission for that home could not be read, so searching every agent is refused.",
    };
  }
}

/**
 * Decide what one scope request would apply.
 *
 * Pure: every fact is an input, so the same request against the same listing and
 * permission answers the same decision in a test and in the shell. The order of
 * the checks is part of the answer: an unasked widening is reported as unasked
 * even when the host also lacks a permission, because the reader's missing
 * choice is the fact a surface can act on.
 *
 * @param inputs the request, binding, listing and permission facts
 * @returns the proposal, or the refusal naming the missing fact
 */
export function decideSearchScope(inputs: SearchScopeDecisionInputs): SearchScopeDecision {
  const ask = inputs.ask;

  if (ask.kind === "keep") return { status: "keep" };

  if (ask.kind === "choose") return decideChosen(inputs, ask.agentIds);

  const permission = decideAllAgentsPermission(inputs.binding, inputs.permissions);

  if (!permission.ok) {
    return { status: "refuse", reason: permission.reason, message: permission.message };
  }

  const listing = inputs.listing;

  if (listing === null || !listing.ok) {
    const detail = listing === null ? "no listing was read" : listing.detail;

    return {
      status: "refuse",
      reason: "agent-list-unavailable",
      message: `The agents this home lists could not be read (${detail}), so searching every agent is refused.`,
    };
  }

  if (listing.agents.length === 0) {
    return {
      status: "refuse",
      reason: "no-visible-agent",
      message:
        "This home lists no agent, so there is no wider set to search; the search stays on " +
        `${previousText(inputs.previous)}.`,
    };
  }

  const ids = listing.agents.map((agent) => agent.id);

  return {
    status: "propose",
    proposal: {
      scope: { kind: "all" },
      agents: listing.agents,
      unlisted: [],
      text: `Search every agent this home lists: ${agentListText(ids)}? This search will cover ${ids.length} ${ids.length === 1 ? "agent" : "agents"} instead of ${previousText(inputs.previous)}.`,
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
      readonly scope: SearchScope;
      /** Every agent the applied scope covers, in the host listing's order. */
      readonly agents: readonly HostAgent[];
      /** The sentence the reader confirmed. */
      readonly text: string;
    }
  | {
      readonly status: "unchanged";
      readonly reason: "kept" | "already" | "declined";
      /** The scope in force before and after: a cancel changes nothing. */
      readonly scope: SearchScope;
      /** The question shown, or `null` when no dialog was opened. */
      readonly text: string | null;
    }
  | {
      readonly status: "refused";
      readonly reason: SearchScopeRefusalReason;
      /** The scope in force; `null` only when there is no binding at all. */
      readonly scope: SearchScope | null;
      /** The host's sentence; never empty. */
      readonly message: string;
    };

/** What a page and its host action read the current scope through. */
export interface SearchScopePolicy {
  /** The scope a search would cover right now; `null` before a binding exists. */
  current(): SearchScope | null;
  /**
   * Ask for one scope change.
   *
   * `choose` and `every-agent` read the host's listing, ask the reader to
   * confirm a sentence naming every agent the applied scope would cover, and
   * apply it only on a yes. The promise never rejects: every failure is a
   * classified refusal or an unchanged scope.
   */
  widen(ask: SearchScopeAsk): Promise<SearchScopeOutcome>;
  /**
   * Whether a stated all-agents search may run right now.
   *
   * `true` only when the confirmed scope is `all` under the current binding and
   * the host's permission still answers yes for the current home. A port that
   * throws, a moved binding and a home that cannot be named are all `false`.
   */
  allowsAllAgents(): boolean;
  /** Forget a confirmed widening, falling back to the binding's single agent. */
  reset(): void;
}

/** One scope a reader confirmed, and the binding it belongs to. */
interface AppliedScope {
  /** The binding key the scope was confirmed under. */
  readonly key: string;
  /** The scope itself. */
  readonly scope: SearchScope;
  /** The agents the confirmation named. */
  readonly agents: readonly HostAgent[];
}

/** What one policy is built from. */
export interface SearchScopePolicyOptions {
  /** The trusted pair in force, with the home and generation serving it. */
  readonly binding: () => SearchScopeBinding | null;
  /** Reads the agents the home in force lists. */
  readonly listAgents: HostAgentLister;
  /** The whole-home permission port, or `null` when this host has none. */
  readonly permissions: SearchScopePermissionPort | null;
  /** Shows the confirmation sentence; `false` is a dismissal and cancels. */
  readonly confirm: (text: string) => Promise<boolean>;
  /** Diagnostic sink. */
  readonly log?: SearchScopeLog;
}

/**
 * @param a one scope @param b another scope @returns whether they cover the same agents
 */
export function sameSearchScope(a: SearchScope, b: SearchScope): boolean {
  if (a.kind !== b.kind) return false;

  if (a.kind === "single" && b.kind === "single") return a.agentId === b.agentId;

  if (a.kind === "restricted" && b.kind === "restricted") {
    // Order is not part of what a scope covers: two confirmations of the same
    // chosen agents are the same grant even when the listing order differed.
    if (a.agentIds.length !== b.agentIds.length) return false;

    const covered = new Set(a.agentIds);

    return b.agentIds.every((id) => covered.has(id));
  }

  return a.kind === "all";
}

/**
 * @param scope a scope @param agentId one agent @returns whether the scope covers it
 */
export function searchScopeCovers(scope: SearchScope, agentId: string): boolean {
  switch (scope.kind) {
    case "single":
      return scope.agentId === agentId;
    case "restricted":
      return scope.agentIds.includes(agentId);
    default:
      return true;
  }
}

/**
 * The key a confirmed scope is remembered under.
 *
 * Every part of the binding is in it: a scope confirmed for one agent in one
 * home under one activation is not a fact about any other, and comparing only
 * the pair would keep a widening open across a home switch.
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
 * Read one binding, treating a malformed or throwing getter as no binding.
 *
 * The value crosses a port, so its declared type is not proof: a blank id or a
 * generation that is not a safe integer cannot scope anything, and refusing to
 * answer is safer than applying a widening to a binding the host cannot name.
 *
 * @param value what the binding getter returned
 * @returns the binding, or `null` when it names none
 */
function readBindingValue(value: unknown): SearchScopeBinding | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;

  const record = value as Record<string, unknown>;
  const agentId = record["agentId"];
  const conversationId = record["conversationId"];
  const home = record["home"];
  const generation = record["generation"];

  if (typeof agentId !== "string" || agentId.trim() === "") return null;
  if (typeof conversationId !== "string" || conversationId.trim() === "") return null;
  if (home !== null && (typeof home !== "string" || home.trim() === "")) return null;
  if (generation !== null && (typeof generation !== "number" || !Number.isSafeInteger(generation)))
    return null;

  return { agentId, conversationId, home, generation };
}

/**
 * Build the scope policy one panel's search consults.
 *
 * @param options the binding, the host's listing, the permission port and the dialog
 * @returns the policy the page link and the host action read
 */
export function createSearchScopePolicy(options: SearchScopePolicyOptions): SearchScopePolicy {
  const log = options.log ?? ((): void => undefined);

  /** The one scope a reader confirmed, with the binding it belongs to. */
  let applied: AppliedScope | null = null;

  /**
   * Read the binding in force.
   *
   * @returns the binding, or `null` when the host has none
   */
  function readBinding(): SearchScopeBinding | null {
    try {
      return readBindingValue(options.binding());
    } catch {
      return null;
    }
  }

  /**
   * The scope the current binding has.
   *
   * A stored scope is only the answer while the binding key still matches; the
   * moment it does not, the stored grant is dropped rather than kept for a
   * binding that may never come back.
   *
   * @param binding the binding in force
   * @returns the scope in force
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
   * Read the host's listing, turning a throwing port into a failure value.
   *
   * @returns the listing, or the failure the refusal sentence names
   */
  async function readListing(): Promise<HostAgentListing> {
    try {
      return await options.listAgents();
    } catch (error) {
      return {
        ok: false,
        reason: "request-failed",
        detail:
          error instanceof Error && error.message !== "" ? error.message : "the listing threw",
      };
    }
  }

  /**
   * Ask the reader to confirm one proposal.
   *
   * A dialog that throws is a dismissal: only a literal `true` widens anything.
   *
   * @param proposal the sentence and the scope behind it
   * @returns whether the reader confirmed it
   */
  async function askReader(proposal: SearchScopeProposal): Promise<boolean> {
    try {
      return (await options.confirm(proposal.text)) === true;
    } catch {
      log("SEARCH_SCOPE_CONFIRM_FAILED", {});

      return false;
    }
  }

  return {
    current(): SearchScope | null {
      const binding = readBinding();

      return binding === null ? null : scopeFor(binding);
    },

    async widen(ask: SearchScopeAsk): Promise<SearchScopeOutcome> {
      const start = readBinding();

      if (start === null) {
        log("SEARCH_SCOPE_REFUSED", { reason: "no-binding" });

        return {
          status: "refused",
          reason: "no-binding",
          scope: null,
          message:
            "This panel has no confirmed conversation, so a wider search scope cannot be applied.",
        };
      }

      const previous = scopeFor(start);

      if (ask.kind === "keep")
        return { status: "unchanged", reason: "kept", scope: previous, text: null };

      const listing = await readListing();
      const afterListing = readBinding();

      if (afterListing === null || scopeKeyOf(afterListing) !== scopeKeyOf(start)) {
        applied = null;
        log("SEARCH_SCOPE_STALE", { step: "listing" });

        return {
          status: "refused",
          reason: "stale",
          scope: null,
          message:
            "The conversation or the engine changed while the agents were being read, so nothing was changed.",
        };
      }

      const decision = decideSearchScope({
        ask,
        binding: afterListing,
        previous,
        listing,
        permissions: options.permissions,
      });

      if (decision.status === "refuse") {
        log("SEARCH_SCOPE_REFUSED", { reason: decision.reason });

        return {
          status: "refused",
          reason: decision.reason,
          scope: previous,
          message: decision.message,
        };
      }

      if (decision.status === "keep") {
        return { status: "unchanged", reason: "kept", scope: previous, text: null };
      }

      const proposal = decision.proposal;

      if (sameSearchScope(proposal.scope, previous)) {
        return { status: "unchanged", reason: "already", scope: previous, text: null };
      }

      const confirmed = await askReader(proposal);
      const afterConfirm = readBinding();

      if (afterConfirm === null || scopeKeyOf(afterConfirm) !== scopeKeyOf(afterListing)) {
        applied = null;
        log("SEARCH_SCOPE_STALE", { step: "confirm" });

        return {
          status: "refused",
          reason: "stale",
          scope: null,
          message:
            "The conversation or the engine changed while the scope was being confirmed, so nothing was changed.",
        };
      }

      if (!confirmed) {
        log("SEARCH_SCOPE_DECLINED", {});

        return { status: "unchanged", reason: "declined", scope: previous, text: proposal.text };
      }

      // The permission is re-read after the dialog: a grant that was revoked
      // while the reader was deciding is not a grant when the scope applies.
      if (proposal.scope.kind === "all") {
        const permission = decideAllAgentsPermission(afterConfirm, options.permissions);

        if (!permission.ok) {
          log("SEARCH_SCOPE_REFUSED", { reason: permission.reason });

          return {
            status: "refused",
            reason: permission.reason,
            scope: previous,
            message: permission.message,
          };
        }
      }

      applied = {
        key: scopeKeyOf(afterConfirm),
        scope: proposal.scope,
        agents: proposal.agents,
      };

      log("SEARCH_SCOPE_WIDENED", {
        kind: proposal.scope.kind,
        agents: proposal.agents.length,
      });

      return {
        status: "widened",
        scope: proposal.scope,
        agents: proposal.agents,
        text: proposal.text,
      };
    },

    allowsAllAgents(): boolean {
      const binding = readBinding();

      if (binding === null) return false;
      if (scopeFor(binding).kind !== "all") return false;

      return decideAllAgentsPermission(binding, options.permissions).ok;
    },

    reset(): void {
      applied = null;
    },
  };
}
