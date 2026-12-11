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
 *   it was issued in. The answer is recorded as covering every agent, never as
 *   this pane's own: a widening narrowed on the record would misstate what was
 *   read and make the other agents' rows look out of scope.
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
 * Why this file is only the handler
 *   The request's decode, the claim's two readings, the reply's classification
 *   and the restricted-scope family each live in their own module beside this
 *   one. This file is the seam that names them in one order: decode, verify,
 *   decide the widening, decide the scope, run, re-check, record. Keeping the
 *   order here -- and nothing else -- is what lets a reader audit the route
 *   without first auditing the rules it calls.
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

import {
  CLAIM_MISMATCH_TEXT,
  NOT_CLAIMED_TEXT,
  claimMoved,
  isRecord,
  verifyClaim,
  type MessageSearchClaimPorts,
} from "./message-search-claim.js";
import { readMessageSearchIpcRequest } from "./message-search-request.js";
import {
  allowsAllAgents,
  refusal,
  runSearch,
  type MessageSearchSearchPorts,
  type MessageSearchWideningPorts,
} from "./message-search-reply.js";
import {
  answerScopeFrame,
  resolveAppliedScope,
  runRestrictedScope,
  scopeFrameKindOf,
  UNVERIFIABLE_SCOPE_TEXT,
  type MessageSearchScopeFramePorts,
  type MessageSearchScopePort,
} from "./message-search-scope-frames.js";

// Re-exported so a caller keeps naming the whole family through the route that
// composes it; the definitions live beside the rules they belong to.
export {
  MESSAGE_SEARCH_FAILURE_CODES,
  type MessageSearchFailureCode,
  type MessageSearchIpcReply,
} from "./message-search-reply.js";
export {
  readMessageSearchIpcRequest,
  type MessageSearchIpcRequest,
} from "./message-search-request.js";
export {
  resolveAppliedScope,
  type MessageSearchAppliedScope,
  type MessageSearchBinding,
  type MessageSearchScopeFrameKind,
  type MessageSearchScopePort,
  type MessageSearchScopeQuery,
} from "./message-search-scope-frames.js";
export type {
  MessageSearchClaim,
  MessageSearchClaimRegistry,
  MessageSearchSenderLedger,
} from "./message-search-claim.js";
export type {
  MessageSearchAction,
  MessageSearchActionOutcome,
  MessageSearchActionRequest,
  MessageSearchCoverageFailureView,
  MessageSearchCoverageView,
  MessageSearchMode,
  MessageSearchReadingView,
} from "./message-search-reading.js";

/**
 * The one channel this route answers on.
 *
 * Declared here so this file compiles and is testable on its own; the shell's
 * wiring must add the same name to the shared channel catalogue and its preload
 * allowlist, and that catalogue is the place it should finally live. A second
 * literal in the preload or the renderer is how a route that works in the main
 * process fails silently from the page.
 */
export const MESSAGE_SEARCH_IPC_CHANNEL = "bridge:control.message-search.run" as const;

/* ------------------------------------------------------------------------- */
/* What the process supplies                                                 */
/* ------------------------------------------------------------------------- */

/** The slice of `ipcMain` this route needs, so a test can pass a fake. */
export interface MessageSearchIpcMain {
  handle(channel: string, listener: (event: unknown, request?: unknown) => unknown): void;
  removeHandler(channel: string): void;
}

/** What the route needs from the process that owns it. */
export interface MessageSearchIpcDeps extends MessageSearchClaimPorts, MessageSearchSearchPorts {
  /** Electron's `ipcMain`, or a fake with the same pair. */
  readonly ipc: MessageSearchIpcMain;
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
   * Absent means not granted, so a surface that never wired the policy cannot
   * widen by accident. A throwing policy is a refusal, never a grant.
   */
  readonly allAgentsAllowed?: () => boolean;
  /** Diagnostic sink; never receives a query or a request body. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/* ------------------------------------------------------------------------- */
/* The route                                                                 */
/* ------------------------------------------------------------------------- */

/** The refusal when the payload is not a search with a claim. */
const BAD_REQUEST_TEXT = "the request is not a search with a readable claim";

/** The refusal for a widening the host did not grant. */
const ALL_AGENTS_TEXT = "searching every agent is not authorized on this surface";

/** The refusal for an answer that outlived its claim. */
const STALE_TEXT = "the conversation changed while the search was running";

/** The route's handler, as a plain function over the injected ports. */
export type MessageSearchRoute = (event: unknown, raw?: unknown) => Promise<unknown>;

/**
 * Build the route over the injected ports.
 *
 * Pure composition: no Electron, no IPC registration and no module state, so a
 * test can drive it with a fake event and a fake action, and the shell can
 * register it on whatever `ipcMain` it holds.
 *
 * The order is the route's whole contribution: a payload that names no search is
 * refused before a claim is read; a claim that no longer resolves is refused
 * before the engine is addressed; a widening the host did not grant is refused
 * before the action may build a wider request; and a settled answer is delivered
 * only while the pane that asked is still the one on screen.
 *
 * @param deps the host ports
 * @returns the handler the channel answers with
 */
export function createMessageSearchRoute(deps: MessageSearchIpcDeps): MessageSearchRoute {
  const log = deps.log ?? ((): void => undefined);

  return async (event, raw) => {
    const sender = isRecord(event) ? event["sender"] : null;
    const scopeKind = scopeFrameKindOf(raw);

    if (scopeKind !== null) {
      return answerScopeFrame(deps as MessageSearchScopeFramePorts, sender, raw, scopeKind);
    }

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

    const widening: MessageSearchWideningPorts = deps;

    if (request.allAgents && !allowsAllAgents(widening)) {
      log("message.search.widening-refused");

      return refusal("all-agents-not-authorized", ALL_AGENTS_TEXT);
    }

    const applied = resolveAppliedScope(request, verdict.binding, deps);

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
    // recorded only once the pane it belongs to is still the one in force. A
    // widened answer is not recorded: the scope control can name one agent or a
    // chosen set, and writing the pane's own agent there would claim the reading
    // covered less than it does. The open re-check then answers `unsettled` for
    // such a row instead of mis-describing the search that produced it.
    if (reply.ok && deps.scope !== undefined && applied.kind !== "all") {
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

  return (): void => {
    deps.ipc.removeHandler(MESSAGE_SEARCH_IPC_CHANNEL);
  };
}
