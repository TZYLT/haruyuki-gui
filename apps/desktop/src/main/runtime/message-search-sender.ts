/**
 * The desktop's transport for the shared search action.
 *
 * ## What this module turns a request into
 *
 * The shared action owns what a search is -- the query vocabulary, the default
 * mode, the page-size bounds, the date rules and the reading of the answer. What
 * it does not own is the command envelope: this module adds the capability name
 * (imported from core, the one table that may spell it), keeps the body in the
 * wire's own spelling because the command layer forwards it verbatim, and hands
 * back the response payload untouched so the action's decoder is the only reader
 * of it.
 *
 * ## What the sender refuses to invent
 *
 * The action hands over a request whose runtime was already the verified claim's.
 * A widened search has no agent, and the command layer picks its scoped
 * connection by agent, so there is no connection to send it on: the sender
 * answers `REJECTED` instead of choosing a channel the caller did not name.
 *
 * ## What a failure keeps
 *
 * The command layer can fail with its own codes and the engine client can fail
 * with its seven. The action's port only accepts the latter, so the five
 * command-layer codes are classified here: a missing channel is `NOT_CONNECTED`,
 * an unknown capability is `UNKNOWN_COMMAND`, and a call the layer refused before
 * sending is `REJECTED`. The engine's own sentence (`engineText`) travels beside
 * the code untouched and is never parsed.
 */

import {
  MESSAGE_SEARCH_CAPABILITY,
  type CommandReply,
  type EngineClientError,
  type MessageSearchPorts,
  type MessageSearchTransportReply,
  type MessageSearchWireRequest,
} from "@haruyuki/core";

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

/** The slice of the lifecycle's command invoker this sender needs. */
export interface MessageSearchCommandPort {
  invoke(call: unknown): Promise<CommandReply>;
}

/**
 * Read one action request as the command envelope's body.
 *
 * The runtime stays out of the body: it is the envelope's sibling, and the
 * command layer writes it there. Field names keep the wire's spelling because the
 * body is forwarded verbatim.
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
export function createSearchSender(command: MessageSearchCommandPort): MessageSearchPorts["send"] {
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
