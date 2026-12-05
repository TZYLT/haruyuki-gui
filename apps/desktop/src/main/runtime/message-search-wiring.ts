/**
 * The desktop's composition of the shared message search.
 *
 * Why this module exists
 *   `registerMessageSearchIpc` owns attribution: it re-resolves the pane claim,
 *   builds the runtime scope from it, and classifies the answer. What it
 *   deliberately does not own is the command client, and a capability literal
 *   written in a shell file is the wiring smell the capability gate refuses. This
 *   module is the seam between the two: it composes the shared search action over
 *   the lifecycle's command invoker and registers the route, so
 *   `main/services.ts` names one function and stays inside its size budget.
 *
 * Why the capability name comes from core
 *   `MESSAGE_SEARCH_CAPABILITY` is exported by the engine client's barrel, the
 *   one table that may spell a capability. No capability name or wire id appears
 *   below: the sender only turns the action's transport request into the command
 *   envelope and folds the reply back into the port's shape. The body keeps the
 *   command's documented body spelling because the command layer forwards it
 *   verbatim.
 *
 * What the sender refuses to invent
 *   The action hands over a request whose runtime was already the verified
 *   claim's. A widened search has no agent, and the command layer picks its
 *   scoped connection by agent, so there is no connection to send it on: the
 *   sender answers `REJECTED` instead of choosing a channel the caller did not
 *   name. The widening is also gated twice, by the route before the action runs
 *   and by the action's own port; both read the same host policy function, so a
 *   surface cannot widen through one door and not the other.
 *
 * What a failure keeps
 *   The command layer can fail with its own codes and the engine client can fail
 *   with its seven. The action's port only accepts the latter, so the five
 *   command-layer codes are classified here: a missing channel is
 *   `NOT_CONNECTED`, an unknown capability is `UNKNOWN_COMMAND`, and a call the
 *   layer refused before sending is `REJECTED`. The engine's own sentence
 *   (`engineText`) travels beside the code untouched and is never parsed.
 *
 * How the widening is authorized
 *   The composition may hand over the host's permission port for the current
 *   home instead of a ready-made predicate. The standard rule turns it into the
 *   one function both gates read -- the route before the action runs and the
 *   action's own port -- so a surface cannot widen through one door and be
 *   refused by the other for a different reason. The rule is composed once per
 *   registration and reads the home on each call, so a home switch is
 *   re-evaluated rather than inheriting the previous home's grant.
 *
 * Why returned hits are re-checked
 *   The route forwards a settled reading without rebuilding its hits, and a
 *   surface navigates by the triple a hit names. The reading handed to the route
 *   is therefore filtered once through the same rule the other shell uses: a hit
 *   that cannot prove agent, conversation and message is dropped and counted,
 *   not shown under a guessed owner.
 */

import {
  createMessageSearch,
  MESSAGE_SEARCH_CAPABILITY,
  type EngineClientError,
  type MessageSearchPorts,
  type MessageSearchTransportReply,
  type MessageSearchWireRequest,
} from "@haruyuki/core";
import type { CommandReply } from "@haruyuki/core";

import type {
  MessageSearchClaimRegistry,
  MessageSearchIpcMain,
  MessageSearchSenderLedger,
} from "./message-search-ipc.js";
import { registerMessageSearchIpc } from "./message-search-ipc.js";
import {
  createSearchAllAgentsPolicy,
  searchReadingWithAttributableHits,
  type SearchAllAgentsPolicyPorts,
} from "./search-all-agents-policy.js";

/** The optional policy and diagnostic sink; absent means not granted and silent. */
export interface MessageSearchWiringOptions {
  /**
   * Whether the host authorizes searching every agent.
   *
   * Absent means not granted. The same function is handed to the route and to the
   * action, so the two checks cannot disagree.
   */
  readonly allAgentsAllowed?: () => boolean;
  /**
   * The host's own grant rule, as the permission port for the current home.
   *
   * Used only when `allAgentsAllowed` is absent, so a composition that already
   * composed the rule keeps precedence. The factory reads the home on every
   * search and answers `false` when the home is unknown, the port is absent or
   * the port throws, so an unanswerable host never widens.
   */
  readonly allAgentsPolicy?: SearchAllAgentsPolicyPorts;
  /** Diagnostic sink; codes only, never a query. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** The refusal for a widened search, which has no agent connection to use. */
const NO_AGENT_CONNECTION: EngineClientError = {
  code: "REJECTED",
  detail: "a search that names no agent has no pane connection to run on",
};

/** The refusal for an accepted receipt where a correlated answer was owed. */
const NO_ANSWER: EngineClientError = {
  code: "MALFORMED_RESPONSE",
  detail: "the search command reported acceptance where an answer was owed",
};

/**
 * Read one action request as the command envelope's body.
 *
 * The runtime stays out of the body: it is the envelope's sibling, and the
 * command layer writes it there. Field names keep the wire's spelling because
 * the body is forwarded verbatim.
 *
 * @param request the action's transport request
 * @returns the body the command layer forwards
 */
function bodyOf(request: MessageSearchWireRequest): Record<string, unknown> {
  return {
    query: request.query,
    search_mode: request.search_mode,
    limit: request.limit,
    ...(request.start_date === undefined ? {} : { start_date: request.start_date }),
    ...(request.end_date === undefined ? {} : { end_date: request.end_date }),
    ...(request.conversation_id === undefined ? {} : { conversation_id: request.conversation_id }),
    ...(request.all_agents === undefined ? {} : { all_agents: request.all_agents }),
  };
}

/**
 * Classify one command failure for the search action's port.
 *
 * The engine client's codes pass through unchanged. The five command-layer codes
 * have no meaning on the search port, so each is mapped to the client code that
 * names the same fact; the command layer's own sentence is kept as `detail`.
 *
 * @param reply the failed command reply
 * @returns the classified failure the port reports
 */
function engineFailureOf(reply: Extract<CommandReply, { readonly ok: false }>): EngineClientError {
  const engineText = reply.engineText;

  const withText = (code: EngineClientError["code"], detail: string): EngineClientError => ({
    code,
    detail,
    ...(engineText === undefined ? {} : { engineText }),
  });

  switch (reply.code) {
    case "COMMAND_CHANNEL_UNAVAILABLE":
      return withText("NOT_CONNECTED", reply.detail ?? "the command channel has no engine");
    case "COMMAND_UNKNOWN_CAPABILITY":
      return withText(
        "UNKNOWN_COMMAND",
        reply.detail ?? "the command layer does not know the search",
      );
    case "COMMAND_CAPABILITY_UNAVAILABLE":
    case "COMMAND_SCOPE_REQUIRED":
    case "COMMAND_BAD_PAYLOAD":
      return withText("REJECTED", reply.detail ?? "the command layer refused the search request");
    default:
      // Every remaining code is an engine client code: the command layer carries
      // those unchanged, so the action's classification sees the real one.
      return withText(reply.code, reply.detail ?? "the command layer refused the search request");
  }
}

/**
 * Build the action's sender over the lifecycle's command invoker.
 *
 * @param command the command invoker
 * @returns the port the shared action sends through
 */
function senderOf(command: {
  invoke(call: unknown): Promise<CommandReply>;
}): MessageSearchPorts["send"] {
  return async (request): Promise<MessageSearchTransportReply> => {
    const agentId = request.runtime.agent_id;

    // A widened search has no agent. The command layer addresses its connection
    // by agent, so sending anyway would pick a channel nobody named.
    if (agentId === undefined) return { ok: false, error: NO_AGENT_CONNECTION };

    const reply = await command.invoke({
      capability: MESSAGE_SEARCH_CAPABILITY,
      body: bodyOf(request),
      runtime: { agent_id: agentId, conversation_id: request.runtime.conversation_id ?? "" },
    });

    if (!reply.ok) return { ok: false, error: engineFailureOf(reply) };

    // The search is a request/response capability, so `accepted` is a contract
    // violation, not a result: nothing arrived that the decoder could read.
    return reply.completion === "answered"
      ? { ok: true, response: reply.data }
      : { ok: false, error: NO_ANSWER };
  };
}

/**
 * Compose the shared action and register the renderer route.
 *
 * The four required facts are positional rather than one object so the
 * composition root can name them in one line beside its other registrars; the
 * size gate on that file leaves no room for a wrapped literal. The optional
 * policy and sink stay in an object because absent is the normal case.
 *
 * @param ipc the process's `ipcMain`
 * @param command the command invoker the lifecycle hosts
 * @param bindings the pane claims this process has verified
 * @param ledger the sender identity and document generation a claim is re-read through
 * @param options the widening policy and the diagnostic sink
 * @returns the channel's disposer; a second call removes nothing
 */
export function registerMessageSearchWiring(
  ipc: MessageSearchIpcMain,
  command: { invoke(call: unknown): Promise<CommandReply> },
  bindings: MessageSearchClaimRegistry,
  ledger: MessageSearchSenderLedger,
  options: MessageSearchWiringOptions = {},
): () => void {
  const policy =
    options.allAgentsAllowed ??
    (options.allAgentsPolicy === undefined
      ? undefined
      : createSearchAllAgentsPolicy(options.allAgentsPolicy));

  const action = createMessageSearch({
    send: senderOf(command),
    ...(policy === undefined ? {} : { allAgentsAllowed: policy }),
  });

  return registerMessageSearchIpc({
    ipc,
    bindings,
    ledger,
    search: async (request) => {
      const outcome = await action.search(request);

      // The route does not rebuild the hits it forwards, and a surface opens one
      // by its triple: filter the reading at the last place that can see both
      // the action's answer and the route's contract.
      return outcome.ok
        ? { ok: true, reading: searchReadingWithAttributableHits(outcome.reading) }
        : outcome;
    },
    ...(policy === undefined ? {} : { allAgentsAllowed: policy }),
    ...(options.log === undefined ? {} : { log: options.log }),
  });
}
