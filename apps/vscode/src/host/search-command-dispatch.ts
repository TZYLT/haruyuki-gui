/**
 * The panel's search command: the one `/search` word, run against the child the
 * panel is bound to, and the receipt the input area draws.
 *
 * Why the word is a module rather than a block in the chain
 *   A direct command runs from the panel command channel, so it needs three things
 *   the page link next door already has for the search *page*: the confirmed
 *   binding it must not widen, the live connection it must send on, and the
 *   vocabulary that turns an engine answer into one reader-facing sentence. This
 *   module is the dispatch half of that; it opens no page, so the word is answered
 *   without moving the reader away from the conversation they typed it in.
 *
 * Why the scope is the panel's own and not the page's
 *   The channel hands this dispatcher the pair the host verified before the run
 *   was routed, so the request carries that pair as its runtime and nothing else.
 *   No agent is derived from the query, no conversation is defaulted, and a
 *   widening is refused before the send: `--all-agents` is a syntactically valid
 *   request this surface cannot authorize, and narrowing it into a single-agent
 *   search would answer a request to read every agent with one agent's messages.
 *
 * Why the answer is re-checked here
 *   The engine confines a scoped search to the asking agent, and this module still
 *   verifies it: a row owned by another agent is a scope violation, and a receipt
 *   that printed it would present another agent's message as this conversation's
 *   result. One row outside the scope refuses the whole answer instead of being
 *   dropped quietly, because a list with a hole reads as complete.
 *
 * Why a failure keeps the reader's line
 *   A classified refusal that proves nothing ran is answered `REJECTED` with the
 *   engine's own sentence, which the page keeps in front of the reader. A send
 *   that may have left without an answer is `TIMEOUT`, which the page draws as
 *   unknown rather than as a denial someone would retry needlessly.
 */

import {
  createMessageSearch,
  extractMessageSearchSnippet,
  MESSAGE_SEARCH_CAPABILITY,
  type CommandReply,
  type EngineClientError,
  type MessageSearchHit,
  type MessageSearchFailure,
  type MessageSearchPorts,
  type MessageSearchRequest,
  type MessageSearchTransportReply,
  type MessageSearchWireRequest,
} from "@haruyuki/core";
import {
  readSearchCommandArguments,
  searchCommandMatchOf,
  searchCommandReceipt,
  SEARCH_COMMAND_PATH,
  type SearchCommandMatch,
  type SearchCommandText,
} from "@haruyuki/ui";

import type { PanelCommandDispatch, PanelCommandScope } from "../shared/panel-command-messages.js";
import type { AgentCommandSource } from "./agent-command-owner.js";

/** The canonical paths, in the spellings the command tree declares. */
export const SEARCH_COMMAND_PATHS = Object.freeze({
  run: SEARCH_COMMAND_PATH,
} as const);

/** The panel's owner id for this row. */
export const SEARCH_COMMAND_OWNER = "search" as const;

/** The paths the panel's whitelist must carry for this command to arrive. */
export const SEARCH_COMMAND_ACTION_PATHS: readonly string[] = Object.freeze(
  Object.values(SEARCH_COMMAND_PATHS),
);

/** The sentence for a child this host is no longer serving. */
const NOT_CONNECTED_TEXT = "the engine is not connected, so the search was not sent.";

/** The sentence for a child that moved since the panel read it. */
const STALE_TEXT =
  "the connection moved since this panel read it, so the search was not sent. Run the command again once the panel is bound to the live connection.";

/** The sentence for an answer that may have left without producing one. */
const NO_ANSWER_TEXT = "the search answer did not arrive, so no receipt was drawn.";

/** The sentence for rows the engine placed outside the scope the panel holds. */
const SCOPE_MISMATCH_TEXT =
  "the engine answered with a message outside this conversation's agent, so no row was drawn.";

/** The sentence for a row this build cannot address. */
const UNADDRESSABLE_TEXT =
  "the engine answered a result this window cannot address, so no receipt was drawn.";

/** What the dispatcher needs from the extension host. */
export interface SearchCommandDispatchDeps {
  /** The live connection and the validated command port for the current child. */
  readonly source: AgentCommandSource;
  /** Diagnostic sink: codes only, never a query or a message. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** The panel channel's half of the search command. */
export interface SearchCommandDispatch extends PanelCommandDispatch {
  /**
   * @param path a canonical tree path
   * @returns whether this dispatcher carries it, i.e. only `/search`
   */
  handles(path: string): boolean;
}

/** The one owner entry the panel command chain registers. */
export interface SearchCommandOwner {
  /** The owner id the action table's row names. */
  readonly owner: typeof SEARCH_COMMAND_OWNER;
  /** The dispatcher, read when a path is routed. */
  readonly current: () => SearchCommandDispatch;
}

/* ------------------------------------------------------------------------- */
/* The engine port                                                           */
/* ------------------------------------------------------------------------- */

/**
 * Read one wire request as the command envelope's body.
 *
 * The runtime stays out of the body: it is the envelope's sibling. Names keep the
 * wire's own spelling because the command layer forwards the body verbatim.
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
 * The engine client's codes pass through unchanged; the command layer's own codes
 * say the same fact with less precision, so each is mapped onto the client code
 * that names it. The layer's sentence is kept as `detail` and the engine's text
 * travels beside it when there is one.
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
      return withText("NOT_CONNECTED", reply.detail ?? NOT_CONNECTED_TEXT);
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
      return withText(reply.code, reply.detail ?? "the command layer refused the search request");
  }
}

/**
 * Build the action's sender over the host's command invoker.
 *
 * The home is read when the command runs, not when the dispatcher is built: a
 * reconnect between two commands moves the child, and a captured home would send
 * a search to the connection the reader has left.
 *
 * @param source the live connection
 * @returns the port the shared action sends through
 */
function createSender(source: AgentCommandSource): MessageSearchPorts["send"] {
  return async (request): Promise<MessageSearchTransportReply> => {
    const live = source.connection();

    if (live.phase !== "connected" || live.home === "") {
      return { ok: false, error: { code: "NOT_CONNECTED", detail: NOT_CONNECTED_TEXT } };
    }

    const agentId = request.runtime.agent_id;

    // A request without an agent is a widening. This surface refuses one before
    // it is built, so reaching here means the caller skipped that rule; sending
    // it would address a connection nobody named.
    if (agentId === undefined || agentId === null) {
      return { ok: false, error: { code: "REJECTED", detail: SCOPE_MISMATCH_TEXT } };
    }

    const reply = await source.invoke(live.home, {
      capability: MESSAGE_SEARCH_CAPABILITY,
      body: bodyOf(request),
      runtime: { agent_id: agentId, conversation_id: request.runtime.conversation_id ?? "" },
    });

    if (!reply.ok) return { ok: false, error: engineFailureOf(reply) };

    // The search is a request/response capability, so `accepted` is a contract
    // violation rather than a result: nothing arrived that the decoder could read.
    return reply.completion === "answered"
      ? { ok: true, response: reply.data }
      : { ok: false, error: { code: "TIMEOUT", detail: NO_ANSWER_TEXT } };
  };
}

/* ------------------------------------------------------------------------- */
/* The receipts                                                              */
/* ------------------------------------------------------------------------- */

/** @param failure the action's classified failure @returns the panel's reply */
function replyOf(failure: MessageSearchFailure): CommandReply {
  const message = failure.message;

  switch (failure.code) {
    case "TIMEOUT":
    case "NOT_CONNECTED":
    case "SEND_FAILED":
    case "MALFORMED_RESPONSE":
    case "transport-failed":
      // The request may have left, so claiming it did not run is the one claim a
      // reader would act on. The page draws this arm as unknown.
      return { ok: false, code: "TIMEOUT", detail: message };
    default:
      // An engine refusal, a request this side would not forward, and an answer
      // this build could not read all prove nothing was drawn; the sentence is
      // the engine's own when it wrote one.
      return { ok: false, code: "REJECTED", detail: message };
  }
}

/** @param hits the engine's rows @returns whether every row is owned by one agent */
function ownedByOneAgent(hits: readonly MessageSearchHit[], agentId: string): boolean {
  return hits.every((hit) => hit.triple.agentId === agentId);
}

/** What a row's visible text is, from the shared projection. */
function textOf(raw: unknown): SearchCommandText {
  const snippet = extractMessageSearchSnippet(raw);

  return { text: snippet.text, truncated: snippet.truncated };
}

/**
 * Turn one settled reading into the receipt the input area draws.
 *
 * @param args the request the line named
 * @param reading the engine's answer
 * @param scope the pair the request was authorized under
 * @returns the receipt, or the sentence for an answer this side cannot present
 */
export function searchCommandReply(
  args: Parameters<typeof searchCommandReceipt>[0],
  reading: {
    readonly hits: readonly MessageSearchHit[];
    readonly hidden: number;
    readonly unattributed: number;
  },
  scope: PanelCommandScope,
): CommandReply {
  if (!ownedByOneAgent(reading.hits, scope.agentId)) {
    return { ok: false, code: "REJECTED", detail: SCOPE_MISMATCH_TEXT };
  }

  const matches: SearchCommandMatch[] = [];

  for (const hit of reading.hits) {
    const match = searchCommandMatchOf(hit, textOf);

    if (match === null) return { ok: false, code: "REJECTED", detail: UNADDRESSABLE_TEXT };

    matches.push(match);
  }

  return {
    ok: true,
    completion: "answered",
    data: {
      output: searchCommandReceipt(
        args,
        { matches, hidden: reading.hidden, unattributed: reading.unattributed },
        { agentId: scope.agentId, conversationId: scope.conversationId },
      ),
    },
  };
}

/**
 * The sentence for a panel stamped under an activation this host no longer
 * serves, or `null` when the live connection is the one it names.
 *
 * @param source the live connection @param scope the binding the panel asked for
 * @returns the refusal sentence, or `null`
 */
function staleReason(source: AgentCommandSource, scope: PanelCommandScope): string | null {
  const origin = scope.origin;

  if (origin === undefined) return null;

  const live = source.connection();

  if (live.phase !== "connected" || live.home === "") return NOT_CONNECTED_TEXT;

  return origin.homeId === live.home && origin.connectionGeneration === String(live.generation)
    ? null
    : STALE_TEXT;
}

/* ------------------------------------------------------------------------- */
/* The dispatcher                                                            */
/* ------------------------------------------------------------------------- */

/**
 * Build the search dispatcher over the live child.
 *
 * @param deps the live connection and the diagnostic sink
 * @returns the panel channel's half of the search command
 */
export function createSearchCommandDispatch(
  deps: SearchCommandDispatchDeps,
): SearchCommandDispatch {
  const log = deps.log ?? ((): void => undefined);

  const action = createMessageSearch({ send: createSender(deps.source) });

  /**
   * Run one `/search` line for the pair the host verified.
   *
   * @param scope the verified binding @param args everything after the path
   * @returns the receipt, the refusal, or the unknown arm the page draws
   */
  async function runFor(scope: PanelCommandScope, args: string): Promise<CommandReply> {
    const reading = readSearchCommandArguments(args);

    // The line is refused before the child is asked: a bare word, a widening and
    // a flag the tree does not declare are this side's answers, and none of them
    // is worth a round trip.
    if (!reading.ok) {
      log("SEARCH_COMMAND_REFUSED", { refusal: reading.refusal });

      return { ok: false, code: "REJECTED", detail: reading.reason };
    }

    const live = deps.source.connection();

    if (live.phase !== "connected" || live.home === "") {
      return { ok: false, code: "REJECTED", detail: NOT_CONNECTED_TEXT };
    }

    const stale = staleReason(deps.source, scope);

    if (stale !== null) return { ok: false, code: "REJECTED", detail: stale };

    const query: MessageSearchRequest = {
      query: reading.args.query,
      runtime: { agentId: scope.agentId, conversationId: scope.conversationId },
      ...(reading.args.mode === null ? {} : { searchMode: reading.args.mode }),
      ...(reading.args.limit === null ? {} : { limit: reading.args.limit }),
      ...(reading.args.from === null ? {} : { startDate: reading.args.from }),
      ...(reading.args.to === null ? {} : { endDate: reading.args.to }),
    };

    const settled = await action.search(query);

    if (!settled.ok) {
      log("SEARCH_COMMAND_FAILED", { code: settled.failure.code });

      return replyOf(settled.failure);
    }

    log("SEARCH_COMMAND_ANSWERED", { rows: settled.reading.hits.length });

    return searchCommandReply(reading.args, settled.reading, scope);
  }

  return {
    handles(path: string): boolean {
      return path === SEARCH_COMMAND_PATHS.run;
    },

    async run(scope: PanelCommandScope, path: string, args: string): Promise<CommandReply> {
      if (path !== SEARCH_COMMAND_PATHS.run) {
        return {
          ok: false,
          code: "COMMAND_UNKNOWN_CAPABILITY",
          detail: "this dispatcher carries only the search word",
        };
      }

      return runFor(scope, args);
    },
  };
}

/**
 * Build the one owner entry the panel command chain registers.
 *
 * @param deps the live connection and the diagnostic sink
 * @returns the owner id and the reader the chain calls
 */
export function createSearchCommandOwner(deps: SearchCommandDispatchDeps): SearchCommandOwner {
  const dispatch = createSearchCommandDispatch(deps);

  return { owner: SEARCH_COMMAND_OWNER, current: () => dispatch };
}
