/**
 * The renderer route over the shell's message search.
 *
 * Why the route is separate from the search itself
 *   The shared search action owns what a search is: the query vocabulary, the
 *   default mode, the page-size bounds, the date rules, the explicit widening,
 *   and the reading of the engine's answer. What it cannot own is the identity of
 *   the caller. A renderer can send any object on any channel, and every tab of
 *   one window arrives over the same `event.sender`, so a request that named its
 *   own agent and conversation could search another pane's scope. This module is
 *   the attribution: the request presents the claim the pane's own bind issued,
 *   the claim is re-resolved through the same ledger and pane registry every other
 *   route uses, and the runtime scope handed to the action is built from that
 *   verified claim -- never from the page. No other scope rule is introduced here:
 *   the claim is the whole fact, exactly as it is for the write routes beside it.
 *
 * Why the widening is decided here
 *   `all_agents` is the one request that leaves the agent scope behind, and the
 *   capability says that flag is the only way to ask for it. Two keys open it: the
 *   page states `all_agents: true` literally (nothing is inferred from a missing
 *   or falsy field, and a string is refused rather than coerced), and the host's
 *   own policy grants it. With no policy port the grant is absent, so a surface
 *   that never wired it cannot widen by accident. A granted widening leaves the
 *   agent out of the runtime instead of sending a scope that would contradict the
 *   request; the conversation stays, because every command call carries the scope
 *   it was issued in.
 *
 * Why the answer is re-checked before it is returned
 *   A search can outlive the claim that asked for it: the pane re-binds, the
 *   renderer reloads, the reader switches conversation. The answer still exists,
 *   but it belongs to the pane that asked, not to the one on screen now. The route
 *   re-resolves the claim after the action settles and answers `stale` instead of
 *   the reading, so a late hit can never be painted onto another conversation.
 *   The same re-check covers a refusal: it is the answer to a request this pane
 *   made, and a page that has since moved must not attribute it to the new one.
 *
 * What the route classifies
 *   A successful action is a reading: the hits (or none, which is a successful
 *   empty answer, not a refusal), how many the visibility re-check hid, and how
 *   many results could not be attributed. A failed one becomes one code:
 *   `invalid-scope` when the engine refused the request's scope, `refused` for
 *   another engine sentence, `timeout` when the engine did not answer in time,
 *   `disconnected` when there was no live link to send on, and
 *   `unreadable-answer` / `transport-failed` when the answer or the action broke
 *   its own contract. The engine's own words travel beside the code
 *   (`engineText`) and are never parsed for control flow.
 *
 * Why the capability name is not in this file
 *   The shell reaches commands by name only where the command layer is the one
 *   place a wire name belongs; a capability-shaped literal in a shell module is a
 *   wiring smell the capability gate rejects. This route therefore takes an
 *   action port instead of a command client: the wiring composes the shared
 *   search action (which names the capability in its own sender) and passes its
 *   `search` here. That keeps this file testable without Electron, without the
 *   client data plane and without the command layer, and it keeps the capability
 *   vocabulary in one place when the wiring lands.
 */

/**
 * The one channel this route answers on.
 *
 * Declared here so this file compiles and is testable on its own; the shell's
 * wiring must add the same name to the shared channel catalogue and its preload
 * allowlist, and that catalogue is the place it should finally live. A second
 * literal in the preload or the renderer is how a route that works in the main
 * process fails silently from the page.
 */
import {
  readReading,
  SEARCH_MODES,
  type MessageSearchAction,
  type MessageSearchActionOutcome,
  type MessageSearchActionRequest,
  type MessageSearchMode,
  type MessageSearchReadingView,
} from "./message-search-reading.js";

// Re-exported so a caller keeps naming the action's vocabulary through the
// route that drives it; the definitions live beside the reading they describe.
export type {
  MessageSearchAction,
  MessageSearchActionOutcome,
  MessageSearchActionRequest,
  MessageSearchCoverageFailureView,
  MessageSearchCoverageView,
  MessageSearchMode,
  MessageSearchReadingView,
} from "./message-search-reading.js";

export const MESSAGE_SEARCH_IPC_CHANNEL = "bridge:control.message-search.run" as const;

/** Longest agent id, conversation id or claim token this route accepts. */
const MAX_ID_CHARS = 512;

/**
 * Longest query this route forwards.
 *
 * The shared action enforces the same client-side ceiling; the bound is repeated
 * here so a malformed payload is refused before it reaches the action at all.
 */
const MAX_QUERY_CHARS = 4096;

/** Longest date bound this route forwards; the action owns what a date means. */
const MAX_DATE_CHARS = 64;

/* ------------------------------------------------------------------------- */
/* The restricted-scope family                                               */
/* ------------------------------------------------------------------------- */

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

/* ------------------------------------------------------------------------- */
/* What the page states                                                      */
/* ------------------------------------------------------------------------- */

/** The claim a pane presents: the token and the pair it was issued for. */
export interface MessageSearchClaim {
  /** The opaque value the pane's own bind returned. */
  readonly token: string;
  readonly agentId: string;
  readonly conversationId: string;
}

/** One decoded search request, in the spelling the capability documents. */
export interface MessageSearchIpcRequest {
  readonly query: string;
  readonly searchMode?: MessageSearchMode;
  readonly limit?: number;
  readonly startDate?: string;
  readonly endDate?: string;
  /** `true` only when the page stated the flag literally. */
  readonly allAgents: boolean;
  readonly claim: MessageSearchClaim;
}

/* ------------------------------------------------------------------------- */
/* What the page gets back                                                   */
/* ------------------------------------------------------------------------- */

/** The failure codes this route can answer with. */
export const MESSAGE_SEARCH_FAILURE_CODES = [
  /** The payload is not a search with a readable claim. */
  "invalid-request",
  /** The sender is not a window this process tracks, or the claim is gone. */
  "not-claimed",
  /** The claim still resolves, but to another agent or conversation. */
  "claim-mismatch",
  /** The page asked to search every agent and the host did not grant it. */
  "all-agents-not-authorized",
  /** The engine refused the request's scope. */
  "invalid-scope",
  /** The engine refused for another reason; its sentence travels as `engineText`. */
  "refused",
  /** The engine did not answer inside the request's budget. */
  "timeout",
  /** There was no live link to send the search on. */
  "disconnected",
  /** The answer arrived but could not be read as a reading. */
  "unreadable-answer",
  /** The action itself broke its port contract (it threw). */
  "transport-failed",
  /** The pane moved while the search was out; the answer is not delivered. */
  "stale",
  /** This window cannot offer a chosen set: the search stays on its own agent. */
  "scope-unavailable",
] as const;

/** One failure code from {@link MESSAGE_SEARCH_FAILURE_CODES}. */
export type MessageSearchFailureCode = (typeof MESSAGE_SEARCH_FAILURE_CODES)[number];

/** One answer: a reading, or a classified failure with the engine's words. */
export type MessageSearchIpcReply =
  | { readonly ok: true; readonly reading: MessageSearchReadingView }
  | {
      readonly ok: false;
      readonly code: MessageSearchFailureCode;
      /** English ASCII sentence for a log; never translated. */
      readonly detail: string;
      /**
       * The engine's own sentence when it wrote one, verbatim; `null` otherwise.
       * It is shown as text and never parsed for control flow.
       */
      readonly engineText: string | null;
    };

/* ------------------------------------------------------------------------- */
/* What the process supplies                                                 */
/* ------------------------------------------------------------------------- */

/** The slice of `ipcMain` this route needs, so a test can pass a fake. */
export interface MessageSearchIpcMain {
  handle(channel: string, listener: (event: unknown, request?: unknown) => unknown): void;
  removeHandler(channel: string): void;
}

/** The sender identity and document generation, read from the sender itself. */
export interface MessageSearchSenderLedger {
  keyOf(sender: unknown): string | null;
  generationOf(sender: unknown): number;
}

/** The one pane-claim lookup this route needs. */
export interface MessageSearchClaimRegistry {
  resolve(
    senderKey: string,
    generation: number,
    token: string,
  ): { readonly agentId: string; readonly conversationId: string } | null;
}

/** What the route needs from the process that owns it. */
export interface MessageSearchIpcDeps {
  /** Electron's `ipcMain`, or a fake with the same pair. */
  readonly ipc: MessageSearchIpcMain;
  /** The claims this process has verified, keyed by sender and document. */
  readonly bindings: MessageSearchClaimRegistry;
  /** The sender identity and document generation, read from the sender itself. */
  readonly ledger: MessageSearchSenderLedger;
  /** The shared search action, composed by the wiring over a naming sender. */
  readonly search: MessageSearchAction;
  /**
   * The restricted-scope family, when this window can widen a search.
   *
   * Absent means this build cannot offer a chosen set: the page still searches
   * its own agent, and every scope frame is answered with the host's sentence
   * saying so instead of being dropped.
   */
  readonly scope?: MessageSearchScopePort;
  /**
   * Whether the host authorizes searching every agent.
   *
   * Absent means not granted, so a surface that never wires the policy cannot
   * widen by accident. A throwing policy is a refusal, never a grant.
   */
  readonly allAgentsAllowed?: () => boolean;
  /** Diagnostic sink; never receives a query or a request body. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/* ------------------------------------------------------------------------- */
/* Reading untrusted values                                                  */
/* ------------------------------------------------------------------------- */

/** @param value any value @returns whether it is a plain record */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * A non-blank, length-bounded string, or `null`.
 *
 * The value is returned as sent: trimming an id or a query here would change
 * what the caller asked for. Whitespace-only counts as absent.
 *
 * @param value the value to read
 * @param max the length ceiling, inclusive
 * @returns the string, or `null`
 */
function textOf(value: unknown, max: number): string | null {
  return typeof value === "string" && value.trim() !== "" && value.length <= max ? value : null;
}

/**
 * @param value the value to narrow
 * @returns `true` for one of the capability's three mode names
 */
function isSearchMode(value: unknown): value is MessageSearchMode {
  return typeof value === "string" && (SEARCH_MODES as readonly string[]).includes(value);
}

/**
 * Read one date bound.
 *
 * Only the shape is checked: what a date means, whether it parses and whether the
 * pair is ordered belong to the shared action, which refuses an unusable bound
 * before it is sent. A bound longer than the transport's room is a caller bug and
 * is refused here.
 *
 * @param value the caller's value
 * @returns the value, or `null`
 */
function readDate(value: unknown): string | null {
  return typeof value === "string" && value.length <= MAX_DATE_CHARS ? value : null;
}

/**
 * Read the claim a request presents.
 *
 * All three members are required: a token without its pair is not a claim, and
 * the pair is what the resolved binding is compared against.
 *
 * @param value the request's `claim` field
 * @returns the claim, or `null`
 */
function readClaim(value: unknown): MessageSearchClaim | null {
  if (!isRecord(value)) return null;

  const token = textOf(value["token"], MAX_ID_CHARS);
  const agentId = textOf(value["agentId"], MAX_ID_CHARS);
  const conversationId = textOf(value["conversationId"], MAX_ID_CHARS);

  if (token === null || agentId === null || conversationId === null) return null;

  return { token, agentId, conversationId };
}

/**
 * Decode one renderer payload into a search request.
 *
 * Pure and total: any object, including a malformed one, is either a request or
 * `null`. Unknown members are ignored rather than refused -- a page may grow a
 * field before this route knows it -- but a known member of the wrong type is a
 * caller bug and refuses the whole request. `all_agents` is read strictly: only a
 * literal boolean is accepted, and anything else is refused rather than coerced,
 * because coercing `"yes"` would silently widen a search.
 *
 * @param raw what `invoke` delivered
 * @returns the decoded request, or `null`
 */
export function readMessageSearchIpcRequest(raw: unknown): MessageSearchIpcRequest | null {
  if (!isRecord(raw)) return null;

  const query = raw["query"];

  if (typeof query !== "string" || query.trim() === "" || query.length > MAX_QUERY_CHARS) {
    return null;
  }

  const mode = raw["search_mode"];

  if (mode !== undefined && !isSearchMode(mode)) return null;

  const limit = raw["limit"];

  if (limit !== undefined && (typeof limit !== "number" || !Number.isFinite(limit))) return null;

  const startDate = raw["start_date"];
  const start = startDate === undefined ? undefined : readDate(startDate);

  if (start === null) return null;

  const endDate = raw["end_date"];
  const end = endDate === undefined ? undefined : readDate(endDate);

  if (end === null) return null;

  const allAgents = raw["all_agents"];

  if (allAgents !== undefined && typeof allAgents !== "boolean") return null;

  const claim = readClaim(raw["claim"]);

  if (claim === null) return null;

  return {
    query,
    ...(mode === undefined ? {} : { searchMode: mode }),
    ...(limit === undefined ? {} : { limit }),
    ...(start === undefined ? {} : { startDate: start }),
    ...(end === undefined ? {} : { endDate: end }),
    allAgents: allAgents === true,
    claim,
  };
}

/* ------------------------------------------------------------------------- */
/* Claim verification                                                        */
/* ------------------------------------------------------------------------- */

/** What one presented claim verified to. */
type ClaimVerdict =
  | {
      readonly kind: "verified";
      readonly binding: { readonly agentId: string; readonly conversationId: string };
    }
  | { readonly kind: "not-claimed" }
  | { readonly kind: "mismatch" };

/**
 * Re-resolve one presented claim.
 *
 * The sender is read from the event, never from the payload: a renderer that
 * could name its own sender key could present another window's claims. A claim
 * that does not resolve is `not-claimed` (the pane must bind again); one that
 * resolves to another pair is `mismatch` (the reader may have switched panes).
 * A registry or ledger that throws is treated as a refusal here.
 *
 * @param deps the ledger and registry
 * @param sender the event's sender, as delivered
 * @param claim the claim the page presented
 * @returns what the claim verified to
 */
function verifyClaim(
  deps: MessageSearchIpcDeps,
  sender: unknown,
  claim: MessageSearchClaim,
): ClaimVerdict {
  try {
    const senderKey = deps.ledger.keyOf(sender);

    if (senderKey === null) return { kind: "not-claimed" };

    const binding = deps.bindings.resolve(senderKey, deps.ledger.generationOf(sender), claim.token);

    if (binding === null) return { kind: "not-claimed" };

    if (binding.agentId !== claim.agentId || binding.conversationId !== claim.conversationId) {
      return { kind: "mismatch" };
    }

    return {
      kind: "verified",
      binding: { agentId: binding.agentId, conversationId: binding.conversationId },
    };
  } catch {
    return { kind: "not-claimed" };
  }
}

/**
 * Whether the claim that asked for a search has moved since it was verified.
 *
 * Re-read through the ledger's current generation, so a reload or an engine
 * handover (which revokes every claim) counts as a move without the route
 * tracking either fact itself.
 *
 * @param deps the ledger and registry
 * @param sender the event's sender
 * @param claim the presented claim
 * @param binding the pair the claim verified to before the send
 * @returns `true` when the answer must not be delivered to the current pane
 */
function claimMoved(
  deps: MessageSearchIpcDeps,
  sender: unknown,
  claim: MessageSearchClaim,
  binding: { readonly agentId: string; readonly conversationId: string },
): boolean {
  try {
    const senderKey = deps.ledger.keyOf(sender);

    if (senderKey === null) return true;

    const current = deps.bindings.resolve(senderKey, deps.ledger.generationOf(sender), claim.token);

    return (
      current === null ||
      current.agentId !== binding.agentId ||
      current.conversationId !== binding.conversationId
    );
  } catch {
    return true;
  }
}

/* ------------------------------------------------------------------------- */
/* The answer                                                                */
/* ------------------------------------------------------------------------- */

/** One refusal with an English detail and no engine text. */
function refusal(
  code: MessageSearchFailureCode,
  detail: string,
  engineText: string | null = null,
): MessageSearchIpcReply {
  return { ok: false, code, detail, engineText };
}

/** @param deps the host ports @returns the policy's answer, `false` when absent */
function allowsAllAgents(deps: MessageSearchIpcDeps): boolean {
  const policy = deps.allAgentsAllowed;

  if (policy === undefined) return false;

  try {
    return policy() === true;
  } catch {
    return false;
  }
}

/**
 * Build the action's request from the verified binding.
 *
 * The runtime is the one the claim verified: the page never states it. When the
 * widening is granted the agent is left out rather than sent, because an agent
 * scope beside `all_agents` would contradict the widening; the conversation
 * stays as the scope every call carries.
 *
 * @param request the decoded page request
 * @param binding the verified claim
 * @returns the request the shared action receives
 */
function actionRequestOf(
  request: MessageSearchIpcRequest,
  binding: { readonly agentId: string; readonly conversationId: string },
): MessageSearchActionRequest {
  return {
    query: request.query,
    ...(request.searchMode === undefined ? {} : { searchMode: request.searchMode }),
    ...(request.limit === undefined ? {} : { limit: request.limit }),
    ...(request.startDate === undefined ? {} : { startDate: request.startDate }),
    ...(request.endDate === undefined ? {} : { endDate: request.endDate }),
    ...(request.allAgents ? { allAgents: true } : {}),
    runtime: request.allAgents
      ? { conversationId: binding.conversationId }
      : { agentId: binding.agentId, conversationId: binding.conversationId },
  };
}

/**
 * Map one failed outcome to this route's code.
 *
 * The action's failure codes are the shared vocabulary: its own refusals, the
 * engine client's classified codes, and the engine's refusal split out as
 * `invalid-scope` / `refused`. `engineText` is filled only where the action's
 * sentence is the engine's own words.
 *
 * @param code the action's failure code
 * @param message the action's sentence
 * @returns the reply
 */
function mapFailure(code: string, message: string): MessageSearchIpcReply {
  switch (code) {
    case "invalid-scope":
      return refusal("invalid-scope", "the engine refused the search scope", message);
    case "refused":
      return refusal("refused", "the engine refused the search", message);
    case "REJECTED":
      return refusal("refused", "the engine refused the command", message);
    case "all-agents-not-authorized":
      return refusal("all-agents-not-authorized", "searching every agent is not authorized here");
    case "invalid-request":
      return refusal("invalid-request", message);
    case "unreadable-answer":
      return refusal("unreadable-answer", message);
    case "transport-failed":
      return refusal("transport-failed", message);
    case "TIMEOUT":
      return refusal("timeout", message);
    case "NOT_CONNECTED":
    case "SEND_FAILED":
      return refusal("disconnected", message);
    default:
      // An engine code this route does not classify is still a refusal: the
      // action already wrote a sentence, and the code stays in its message.
      return refusal("refused", message);
  }
}

/**
 * Turn one settled outcome into the page's reply.
 *
 * @param outcome what the action answered
 * @returns the reply
 */
function mapOutcome(outcome: MessageSearchActionOutcome): MessageSearchIpcReply {
  if (outcome.ok) {
    const reading = readReading(outcome.reading);

    return reading === null
      ? refusal("unreadable-answer", "the action answered no readable reading")
      : { ok: true, reading };
  }

  return mapFailure(outcome.failure.code, outcome.failure.message);
}

/**
 * Run the search once and classify what happened.
 *
 * One attempt, no retry: a silent retry on a read is a second scan the caller did
 * not ask for. A throwing action is `transport-failed`; every foreseeable failure
 * is a value.
 *
 * @param deps the host ports
 * @param request the decoded page request
 * @param binding the verified claim
 * @returns the reply before the late-answer re-check
 */
async function runSearch(
  deps: MessageSearchIpcDeps,
  request: MessageSearchIpcRequest,
  binding: { readonly agentId: string; readonly conversationId: string },
): Promise<MessageSearchIpcReply> {
  try {
    return mapOutcome(await deps.search(actionRequestOf(request, binding)));
  } catch {
    return refusal("transport-failed", "the search action failed before it could answer");
  }
}

/* ------------------------------------------------------------------------- */
/* The route                                                                 */
/* ------------------------------------------------------------------------- */

/** The refusal when the payload is not a search with a claim. */
const BAD_REQUEST_TEXT = "the request is not a search with a readable claim";

/** The refusal for a sender or claim this process does not know. */
const NOT_CLAIMED_TEXT = "the search presents no current pane claim";

/** The refusal for a claim that resolves to another pair. */
const CLAIM_MISMATCH_TEXT = "the claim does not name the conversation it was issued for";

/** The refusal for a widening the host did not grant. */
const ALL_AGENTS_TEXT = "searching every agent is not authorized on this surface";

/** The refusal for an answer that outlived its claim. */
const STALE_TEXT = "the conversation changed while the search was running";

/** The refusal when the scope a widening was confirmed under cannot be verified. */
const UNVERIFIABLE_SCOPE_TEXT =
  "the scope applied to this search can no longer be verified, so the search was not run";

/** The refusal for a restricted run whose action broke before it answered. */
const RESTRICTED_FAILED_TEXT = "the restricted search failed before it could answer";

/** The answer for a scope frame this build has no wiring to serve. */
const SCOPE_UNAVAILABLE_TEXT = "This window cannot widen the search scope.";

/** The answer for a scope frame whose selection cannot be read. */
const SCOPE_UNREADABLE_TEXT = "The scope request could not be read.";

/** The answer for a scope frame whose handler broke. */
const SCOPE_FAILED_TEXT = "The scope request could not be completed.";

/** The route's handler, as a plain function over the injected ports. */
export type MessageSearchRoute = (event: unknown, raw?: unknown) => Promise<unknown>;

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
function scopeFrameKindOf(raw: unknown): MessageSearchScopeFrameKind | null {
  if (!isRecord(raw)) return null;

  const kind = raw["kind"];

  return kind === "scope.list" || kind === "scope.choose" || kind === "scope.open" ? kind : null;
}

/** One scope frame's refusal, in the shape the page reads it as. */
function scopeRefusal(code: MessageSearchFailureCode, message: string): unknown {
  return { ok: false, code, message };
}

/**
 * Ask the wiring which agents the search for this pane would cover.
 *
 * A port that throws is `unstable`, never a silent fall back to the pane's own
 * agent: an unreadable scope must not narrow a widening the reader confirmed.
 *
 * @param deps the host ports
 * @param binding the verified claim
 * @returns the applied scope
 */
function appliedScopeOf(
  deps: MessageSearchIpcDeps,
  binding: MessageSearchBinding,
): MessageSearchAppliedScope {
  const scope = deps.scope;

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
 * @param deps the host ports
 * @param request the decoded page request
 * @param binding the verified claim
 * @param applied the chosen set the reader confirmed
 * @returns the merged reading with its coverage, or the classified failure
 */
async function runRestrictedScope(
  deps: MessageSearchIpcDeps,
  request: MessageSearchIpcRequest,
  binding: MessageSearchBinding,
  applied: Extract<MessageSearchAppliedScope, { readonly kind: "restricted" }>,
): Promise<MessageSearchIpcReply> {
  const scope = deps.scope;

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
 * Answer one restricted-scope frame.
 *
 * The claim is read and verified exactly as a search's is: a listing is about
 * the agents of one pane's home, and a set may only be applied for a pane this
 * process has confirmed. The frame's own decode and every policy check belong to
 * the wiring behind the port.
 *
 * @param deps the host ports
 * @param sender the event's sender
 * @param raw the frame
 * @param kind the family the frame belongs to
 * @returns the host's answer
 */
async function answerScopeFrame(
  deps: MessageSearchIpcDeps,
  sender: unknown,
  raw: unknown,
  kind: MessageSearchScopeFrameKind,
): Promise<unknown> {
  const log = deps.log ?? ((): void => undefined);
  const claim = isRecord(raw) ? readClaim(raw["claim"]) : null;

  if (claim === null) {
    log("message.search.scope-unreadable");

    return scopeRefusal("invalid-request", SCOPE_UNREADABLE_TEXT);
  }

  const verdict = verifyClaim(deps, sender, claim);

  if (verdict.kind === "not-claimed") {
    log("message.search.scope-claim-refused");

    return scopeRefusal("not-claimed", NOT_CLAIMED_TEXT);
  }

  if (verdict.kind === "mismatch") {
    log("message.search.scope-claim-mismatch");

    return scopeRefusal("claim-mismatch", CLAIM_MISMATCH_TEXT);
  }

  const scope = deps.scope;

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
 * Build the route over the injected ports.
 *
 * Pure composition: no Electron, no IPC registration and no module state, so a
 * test can drive it with a fake event and a fake action, and the shell can
 * register it on whatever `ipcMain` it holds.
 *
 * @param deps the host ports
 * @returns the handler the channel answers with
 */
export function createMessageSearchRoute(deps: MessageSearchIpcDeps): MessageSearchRoute {
  const log = deps.log ?? ((): void => undefined);

  return async (event, raw) => {
    const sender = isRecord(event) ? event["sender"] : null;
    const scopeKind = scopeFrameKindOf(raw);

    if (scopeKind !== null) return answerScopeFrame(deps, sender, raw, scopeKind);

    const request = readMessageSearchIpcRequest(raw);

    if (request === null) {
      log("message.search.bad-request");

      return refusal("invalid-request", BAD_REQUEST_TEXT);
    }

    const verdict = verifyClaim(deps, sender, request.claim);

    if (verdict.kind === "not-claimed") {
      log("message.search.claim-refused");

      return refusal("not-claimed", NOT_CLAIMED_TEXT);
    }

    if (verdict.kind === "mismatch") {
      log("message.search.claim-mismatch");

      return refusal("claim-mismatch", CLAIM_MISMATCH_TEXT);
    }

    if (request.allAgents && !allowsAllAgents(deps)) {
      log("message.search.widening-refused");

      return refusal("all-agents-not-authorized", ALL_AGENTS_TEXT);
    }

    const applied: MessageSearchAppliedScope = request.allAgents
      ? { kind: "single", agentId: verdict.binding.agentId }
      : appliedScopeOf(deps, verdict.binding);

    if (applied.kind === "unstable") {
      log("message.search.scope-unverifiable");

      return refusal("stale", UNVERIFIABLE_SCOPE_TEXT);
    }

    const reply =
      applied.kind === "restricted"
        ? await runRestrictedScope(deps, request, verdict.binding, applied)
        : await runSearch(deps, request, verdict.binding);

    // The answer belongs to the pane that asked. If that pane moved while the
    // search was out, the reading is dropped rather than handed to the pane now
    // on screen; the surface is told to ask again.
    if (claimMoved(deps, sender, request.claim, verdict.binding)) {
      log("message.search.stale");

      return refusal("stale", STALE_TEXT);
    }

    // The settled answer is what a later open is re-checked against, so it is
    // recorded only once the pane it belongs to is still the one in force.
    if (reply.ok && deps.scope !== undefined) {
      try {
        deps.scope.noteSettled(verdict.binding);
      } catch {
        // A scope that cannot record the answer only costs the open re-check.
        log("message.search.settle-unrecorded");
      }
    }

    return reply;
  };
}

/**
 * Register the channel and return the unregister.
 *
 * @param deps the `ipcMain` pair and the route's own ports
 * @returns an idempotent disposer; a second call removes nothing
 */
export function registerMessageSearchIpc(deps: MessageSearchIpcDeps): () => void {
  const route = createMessageSearchRoute(deps);

  deps.ipc.handle(MESSAGE_SEARCH_IPC_CHANNEL, (event, raw) => route(event, raw));

  let disposed = false;

  return () => {
    if (disposed) return;

    disposed = true;
    deps.ipc.removeHandler(MESSAGE_SEARCH_IPC_CHANNEL);
  };
}
