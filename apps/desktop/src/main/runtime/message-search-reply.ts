/**
 * What one search answers with, and how a settled outcome becomes that answer.
 *
 * ## The two arms
 *
 * A successful action is a reading: the hits (or none, which is a successful
 * empty answer, not a refusal), how many the visibility re-check hid, and how
 * many results could not be attributed. A failed one becomes one code:
 * `invalid-scope` when the engine refused the request's scope, `refused` for
 * another engine sentence, `timeout` when the engine did not answer in time,
 * `disconnected` when there was no live link to send on, and
 * `unreadable-answer` / `transport-failed` when the answer or the action broke
 * its own contract. The engine's own words travel beside the code
 * (`engineText`) and are never parsed for control flow.
 *
 * ## Why the mapping is a table
 *
 * The action's failure vocabulary is the shared one: its own refusals, the
 * engine client's classified codes, and the engine's refusal split out as
 * `invalid-scope` / `refused`. Reading it once here -- rather than at each
 * caller -- keeps a new engine code from becoming a silent `refused` on one
 * surface and a distinct code on another. An engine code this table does not
 * know is still a refusal, with the action's sentence preserved.
 *
 * ## Why a throw is a value
 *
 * One attempt, no retry: a silent retry on a read is a second scan the caller did
 * not ask for. A throwing action is `transport-failed`; every foreseeable failure
 * is a value, so no caller above this module needs a try block.
 */

import {
  readReading,
  type MessageSearchAction,
  type MessageSearchActionOutcome,
  type MessageSearchActionRequest,
  type MessageSearchReadingView,
} from "./message-search-reading.js";
import type { MessageSearchClaimBinding } from "./message-search-claim.js";
import type { MessageSearchIpcRequest } from "./message-search-request.js";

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

/** The reading shape the reply carries; the definitions live beside the reading. */
export type { MessageSearchReadingView };

/** The one search port the route drives. */
export interface MessageSearchSearchPorts {
  /** The shared search action, composed by the wiring over a naming sender. */
  readonly search: MessageSearchAction;
}

/** The one refusal policy the route consults for a widening. */
export interface MessageSearchWideningPorts {
  /** Whether the host authorizes searching every agent; absent means no. */
  readonly allAgentsAllowed?: () => boolean;
}

/** One refusal with an English detail and no engine text. */
export function refusal(
  code: MessageSearchFailureCode,
  detail: string,
  engineText: string | null = null,
): MessageSearchIpcReply {
  return { ok: false, code, detail, engineText };
}

/**
 * @param ports the host ports
 * @returns the policy's answer, `false` when absent or when it throws
 */
export function allowsAllAgents(ports: MessageSearchWideningPorts): boolean {
  const policy = ports.allAgentsAllowed;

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
export function actionRequestOf(
  request: MessageSearchIpcRequest,
  binding: MessageSearchClaimBinding,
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
 * @param code the action's failure code
 * @param message the action's sentence
 * @returns the reply
 */
export function mapFailure(code: string, message: string): MessageSearchIpcReply {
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
export function mapOutcome(outcome: MessageSearchActionOutcome): MessageSearchIpcReply {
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
 * @param ports the host ports
 * @param request the decoded page request
 * @param binding the verified claim
 * @returns the reply before the late-answer re-check
 */
export async function runSearch(
  ports: MessageSearchSearchPorts,
  request: MessageSearchIpcRequest,
  binding: MessageSearchClaimBinding,
): Promise<MessageSearchIpcReply> {
  try {
    return mapOutcome(await ports.search(actionRequestOf(request, binding)));
  } catch {
    return refusal("transport-failed", "the search action failed before it could answer");
  }
}
