/**
 * The restricted-scope family: which agents a search may cover, and the three
 * frames the page may post about it.
 *
 * ## Why the family is its own module
 *
 * The search route owns attribution -- which pane asked -- and the wiring owns
 * every engine fact. The scope port is the seam between them: the route reads a
 * frame, verifies the pane's claim, and asks this family what to answer. The
 * types here are the seam's vocabulary, so a shell can implement the port without
 * importing the route's handler, and the route can decide a scope without knowing
 * how the shell lists agents.
 *
 * ## Why an unverifiable scope is refused, never narrowed
 *
 * A widened request is either a granted "every agent" or a reader-confirmed set;
 * there is no third, quieter answer. This build has no form for "whatever the
 * pane can see", so when the scope cannot be named the search is refused rather
 * than run on the pane's own agent: a narrower answer presented under a wider
 * request is a lie the reader cannot detect. A scope port that throws answers
 * `unstable` for the same reason.
 *
 * ## What this module does not own
 *
 * It does not list agents, confirm a set or run a fan-out: those are the wiring's
 * facts, injected through {@link MessageSearchScopePort}. It also does not decide
 * whether a widening is authorized -- the route asks the host's policy before
 * this family is consulted -- so this module cannot turn an unauthorized request
 * into a permitted one.
 */

import type { MessageSearchActionOutcome, MessageSearchMode } from "./message-search-reading.js";
import {
  CLAIM_MISMATCH_TEXT,
  NOT_CLAIMED_TEXT,
  readClaim,
  verifyClaim,
  type MessageSearchClaim,
  type MessageSearchClaimPorts,
} from "./message-search-claim.js";
import {
  mapOutcome,
  refusal,
  type MessageSearchFailureCode,
  type MessageSearchIpcReply,
} from "./message-search-reply.js";
import type { MessageSearchIpcRequest } from "./message-search-request.js";

/** The scope frames this route answers, beside the search family. */
export type MessageSearchScopeFrameKind = "scope.list" | "scope.choose" | "scope.open";

/** The search fields a restricted run forwards; the runtime is built per agent. */
export interface MessageSearchScopeQuery {
  readonly query: string;
  readonly searchMode?: MessageSearchMode;
  readonly limit?: number;
  readonly startDate?: string;
  readonly endDate?: string;
}

/** Which agents a search would cover right now, as the host decided it. */
export type MessageSearchAppliedScope =
  /** The one agent the pane's claim verified; an ordinary single search. */
  | { readonly kind: "single"; readonly agentId: string }
  /**
   * A widening the host granted. It covers every agent the home lists, so it is
   * never described as the pane's own agent: recording it as `single` would
   * misstate the answer's coverage and make another agent's row look
   * out-of-scope when it is opened.
   */
  | { readonly kind: "all" }
  /**
   * A chosen set the reader confirmed. The home and generation it was confirmed
   * under travel with it, so the run can tell the engine changed under it out.
   */
  | {
      readonly kind: "restricted";
      readonly agentIds: readonly string[];
      readonly home: string;
      readonly generation: number;
    }
  /**
   * A widening was confirmed earlier but the current connection cannot be
   * named, so this build cannot prove it still applies. Refused, never narrowed.
   */
  | { readonly kind: "unstable" };

/** The verified pane pair a scope frame is answered for. */
export interface MessageSearchBinding {
  readonly agentId: string;
  readonly conversationId: string;
}

/**
 * The restricted-scope family, as the shell's wiring serves it.
 *
 * The route owns attribution -- which pane asked -- and the wiring owns every
 * engine fact. This port is the seam: it answers which agents a search covers,
 * runs the per-agent fan-out, records the facts a settled answer belongs to, and
 * answers the three scope frames the page may post.
 */
export interface MessageSearchScopePort {
  /** Which agents the search for this pane would cover right now. */
  applied(binding: MessageSearchBinding): MessageSearchAppliedScope;
  /**
   * Run the applied restricted set: one engine call per chosen agent, merged.
   *
   * The failure is the action's own vocabulary, so this route classifies it the
   * same way it classifies a single search.
   */
  runRestricted(
    binding: MessageSearchBinding,
    scope: {
      readonly agentIds: readonly string[];
      readonly home: string;
      readonly generation: number;
    },
    query: MessageSearchScopeQuery,
  ): Promise<MessageSearchActionOutcome>;
  /** Record that one answer settled, so an open can be re-checked against it. */
  noteSettled(binding: MessageSearchBinding): void;
  /** Answer one scope frame; the route already verified the pane claim. */
  handle(
    kind: MessageSearchScopeFrameKind,
    raw: unknown,
    binding: MessageSearchBinding,
  ): Promise<unknown>;
}

/** The ports one scope frame or scope decision is read through. */
export interface MessageSearchScopeFramePorts extends MessageSearchClaimPorts {
  /** The restricted-set family, when this window can widen a search. */
  readonly scope?: MessageSearchScopePort;
  /** Diagnostic sink; never receives a query or a request body. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** The refusal when the scope a widening was confirmed under cannot be verified. */
export const UNVERIFIABLE_SCOPE_TEXT =
  "the scope applied to this search can no longer be verified, so the search was not run";

/** The refusal for a restricted run whose action broke before it answered. */
export const RESTRICTED_FAILED_TEXT = "the restricted search failed before it could answer";

/** The answer for a scope frame this build has no wiring to serve. */
export const SCOPE_UNAVAILABLE_TEXT = "This window cannot widen the search scope.";

/** The answer for a scope frame whose selection cannot be read. */
export const SCOPE_UNREADABLE_TEXT = "The scope request could not be read.";

/** The answer for a scope frame whose handler broke. */
export const SCOPE_FAILED_TEXT = "The scope request could not be completed.";

/**
 * Decide one request's applied scope.
 *
 * A request that stated the widening literally was already authorized by the
 * route, and its answer covers every agent the home lists: the one scope this
 * function may not name is the pane's own agent, because that is a narrower
 * answer than the reader asked for. The scope control is consulted only for a
 * request that stayed in the pane's agent or a reader-confirmed set.
 *
 * @param request the decoded page request
 * @param binding the pair the claim verified
 * @param ports the host ports
 * @returns the applied scope, never a silent narrowing
 */
export function resolveAppliedScope(
  request: Pick<MessageSearchIpcRequest, "allAgents">,
  binding: MessageSearchBinding,
  ports: Pick<MessageSearchScopeFramePorts, "scope">,
): MessageSearchAppliedScope {
  if (request.allAgents) return { kind: "all" };

  const scope = ports.scope;

  if (scope === undefined) return { kind: "single", agentId: binding.agentId };

  try {
    return scope.applied(binding);
  } catch {
    return { kind: "unstable" };
  }
}

/**
 * Run one restricted search through the wiring and classify its answer.
 *
 * @param ports the host ports
 * @param request the decoded page request
 * @param binding the verified claim
 * @param applied the chosen set the reader confirmed
 * @returns the merged reading with its coverage, or the classified failure
 */
export async function runRestrictedScope(
  ports: Pick<MessageSearchScopeFramePorts, "scope">,
  request: MessageSearchScopeQuery,
  binding: MessageSearchBinding,
  applied: Extract<MessageSearchAppliedScope, { readonly kind: "restricted" }>,
): Promise<MessageSearchIpcReply> {
  const scope = ports.scope;

  if (scope === undefined) return refusal("scope-unavailable", SCOPE_UNAVAILABLE_TEXT);

  try {
    const outcome = await scope.runRestricted(
      binding,
      { agentIds: applied.agentIds, home: applied.home, generation: applied.generation },
      {
        query: request.query,
        ...(request.searchMode === undefined ? {} : { searchMode: request.searchMode }),
        ...(request.limit === undefined ? {} : { limit: request.limit }),
        ...(request.startDate === undefined ? {} : { startDate: request.startDate }),
        ...(request.endDate === undefined ? {} : { endDate: request.endDate }),
      },
    );

    return mapOutcome(outcome);
  } catch {
    return refusal("transport-failed", RESTRICTED_FAILED_TEXT);
  }
}

/**
 * Read the kind of one restricted-scope frame.
 *
 * The scope family shares the search channel because it shares the pane claim
 * and the attribution rule; the kind is the one field that says which family a
 * payload belongs to, so only an exact name routes a frame here.
 *
 * @param raw what the page posted
 * @returns the frame's kind, or `null` when it is not a scope frame
 */
export function scopeFrameKindOf(raw: unknown): MessageSearchScopeFrameKind | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;

  const kind = (raw as Record<string, unknown>)["kind"];

  return kind === "scope.list" || kind === "scope.choose" || kind === "scope.open" ? kind : null;
}

/** One scope frame's refusal, in the shape the page reads it as. */
function scopeRefusal(code: MessageSearchFailureCode, message: string): unknown {
  return { ok: false, code, message };
}

/**
 * Answer one restricted-scope frame.
 *
 * The claim is read and verified exactly as a search's is: a listing is about
 * the agents of one pane's home, and a set may only be applied for a pane this
 * process has confirmed. The frame's own decode and every policy check belong to
 * the wiring behind the port.
 *
 * @param ports the host ports
 * @param sender the event's sender
 * @param raw the frame
 * @param kind the family the frame belongs to
 * @returns the host's answer
 */
export async function answerScopeFrame(
  ports: MessageSearchScopeFramePorts,
  sender: unknown,
  raw: unknown,
  kind: MessageSearchScopeFrameKind,
): Promise<unknown> {
  const log = ports.log ?? ((): void => undefined);
  const claim = readScopeClaim(raw);

  if (claim === null) {
    log("message.search.scope-unreadable");

    return scopeRefusal("invalid-request", SCOPE_UNREADABLE_TEXT);
  }

  const verdict = verifyClaim(ports, sender, claim);

  if (verdict.kind === "not-claimed") {
    log("message.search.scope-claim-refused");

    return scopeRefusal("not-claimed", NOT_CLAIMED_TEXT);
  }

  if (verdict.kind === "mismatch") {
    log("message.search.scope-claim-mismatch");

    return scopeRefusal("claim-mismatch", CLAIM_MISMATCH_TEXT);
  }

  const scope = ports.scope;

  if (scope === undefined) {
    log("message.search.scope-unavailable");

    return scopeRefusal("scope-unavailable", SCOPE_UNAVAILABLE_TEXT);
  }

  try {
    return await scope.handle(kind, raw, verdict.binding);
  } catch {
    log("message.search.scope-failed");

    return scopeRefusal("transport-failed", SCOPE_FAILED_TEXT);
  }
}

/**
 * Read the claim one scope frame presents.
 *
 * @param raw what the page posted @returns the claim, or `null` when unreadable
 */
function readScopeClaim(raw: unknown): MessageSearchClaim | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;

  return readClaim((raw as Record<string, unknown>)["claim"]);
}
