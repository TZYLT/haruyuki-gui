/**
 * The search page's host half, as this shell builds it.
 *
 * ## What this module owns
 *
 * `./search-page-messages.ts` answers one search request with one reading and
 * owns no shell: it is handed a sender, a subscription, a search port and the
 * widening policy, and every rule about the frame stays there. This module is
 * where a VS Code panel gets those four things, and it is the whole of the
 * page's host wiring for this page:
 *
 * - the panel's own `postMessage` for answers;
 * - the link's one inbound stream for requests;
 * - the shared search action, composed over the host's command invoker;
 * - this shell's answer to the widening question (none, today);
 * - the one hand-off a result row needs when the reader opens it.
 *
 * ## Why the page link builds it, not the panel skeleton
 *
 * `createPageLink` is the one point that holds a panel, the conversation the
 * host confirmed for it and the core pipe. `./panel-assembly.ts` runs before any
 * of those exist -- it receives a finished link from its caller and owns only
 * the document, the frame path and the inbound subscription. The search page is
 * a page direction like the topic channel, so it is built beside them and
 * released by the same `dispose`.
 *
 * ## Why the scope is the host's, never the frame's
 *
 * A search request names a query and whether the reader asked for every agent,
 * and nothing else. The agent and conversation come from the pair the host
 * confirmed for this panel, the same pair the command path trusts. A panel with
 * no confirmed pair answers a failure instead of sending a guess: a search sent
 * without a scope would be refused by the engine and cost a round trip to learn
 * a fact the host already knew.
 *
 * ## Why the search action is composed here
 *
 * `createMessageSearch` is the shared action: it validates the request, applies
 * the second widening key, sends through the injected transport and decodes the
 * answer. Composing it here rather than re-implementing a request means this
 * panel and the desktop shell cannot disagree about what a search is.
 *
 * ## Why the sender classifies command failures
 *
 * The command layer and the engine client each have a failure vocabulary, and
 * the action's port accepts only the engine client's. The five command-layer
 * codes are translated here -- an unavailable channel is disconnected, an
 * unknown capability is a build problem, a refusal is rejected -- and the
 * layer's own sentence travels beside the code, never parsed. A widening has no
 * agent to address a channel with, so it is refused rather than sent without
 * the scope that makes a connection possible.
 *
 * ## Why an opened result is answered even when there is no opener
 *
 * Activating a result is a request, and a request that produces nothing is a
 * control that looks broken. This build has no host action that opens a
 * conversation at one message, so the frame is answered with the failure the
 * page already reads, carrying the host's own sentence; the log keeps the
 * reason after the sentence is gone. A frame that names no request id has no
 * one to answer and is logged only: inventing an id would answer an ask the page
 * never made.
 *
 * ## What an opener's answer means
 *
 * An opener that supplied one answers with what happened. `opened`, `cancelled`
 * and `stale` are silent: the first leaves the results where they are because the
 * reader was moved, and the other two moved nothing, so a failure banner would
 * describe an attempt the reader already ended. A refusal is the one arm the page
 * can draw, and it carries the host's own sentence -- the host is the side that
 * knows which id failed to prove -- so the page prints it verbatim like every
 * other failure in this family. An opener that throws, or rejects, is answered
 * with this module's own sentence because there is no better one to print.
 *
 * The triple is handed over untouched and in the engine's own identifiers. This
 * module does not check that the reader may open it, does not substitute the
 * panel's own conversation and does not navigate: opening is the host action's
 * decision, and this side only carries the three ids the engine reported.
 *
 * ## How a restricted set is searched
 *
 * The scope the host applied can name several agents. The engine still answers
 * one scope per call, so a restricted search is one call per chosen agent, each
 * with that agent's own runtime scope; the answers are merged, rows from the same
 * conversation and message are kept once, and the merged reading carries which
 * agents answered. A failure for one agent does not abort the others, but the
 * reading states the loss; when no agent answered there is no reading at all.
 * Every call re-checks the captured set first, and the committed re-check runs
 * once more on the merged answer, so a home, activation or scope move anywhere in
 * the run refuses the whole answer instead of drawing part of it as complete.
 *
 * ## Why the scope control is a request, not a state the page owns
 *
 * The page may list the agents a widening could cover, but it can neither see the
 * engine home nor ask the reader to confirm a scope. Both belong to the host: the
 * listing is read here and pinned to the connection in force, and the reader's
 * selection is handed to the committed policy, which names every agent in its own
 * confirmation and changes nothing when the reader declines.
 */

import {
  createMessageSearch,
  MESSAGE_SEARCH_CAPABILITY,
  type CommandReply,
  type EngineClientError,
  type MessageSearchPorts,
  type MessageSearchRequest,
  type MessageSearchSettled,
  type MessageSearchTransportReply,
  type MessageSearchWireRequest,
} from "@haruyuki/core";
import type { CommandCall } from "@haruyuki/core";

import type { TrustedBinding } from "./command-path.js";
import type { SearchScopeAnswerContext } from "./search-scope-hits.js";
import type { SearchScopeWiring } from "./search-scope-wiring.js";
import { createSearchPageScopeControl, runRestrictedSearch } from "./search-page-scope.js";
import type { SearchPageScopeAnswerMessage } from "./search-page-scope.js";
import {
  createSearchPageForwarder,
  type SearchAllAgentsPolicyPort,
  type SearchPageAnswerMessage,
  type SearchPageQuery,
  type SearchPageQueryPort,
  type SearchPageQuerySettled,
} from "./search-page-messages.js";

/* ------------------------------------------------------------------------- */
/* What the page link supplies                                               */
/* ------------------------------------------------------------------------- */

/**
 * The three ids every result row already carries.
 *
 * A hit is addressed by all three because each alone is ambiguous across
 * agents; the opening surface navigates by the triple and not by the row's
 * position in a reading.
 */
export interface SearchPageHitTriple {
  /** The agent the message belongs to. */
  readonly agentId: string;
  /** The conversation the message belongs to. */
  readonly conversationId: string;
  /** The message the row showed. */
  readonly messageId: string;
}

/**
 * What one open did, as the search page needs to hear it.
 *
 * Only a refusal is a message for the page: an open that happened, and one the
 * reader cancelled, both leave the results on screen exactly as they were. The
 * refusal carries the host's own sentence because the host is the side that knows
 * which id failed to prove -- the page draws it verbatim like every other failure
 * in this family.
 */
export type SearchPageOpenResult =
  | { readonly status: "opened" }
  | { readonly status: "cancelled" }
  | { readonly status: "stale" }
  | { readonly status: "refused"; readonly message: string };

/**
 * The host action that opens one search result.
 *
 * This build passes none: the shell has no route that lands a tab on one
 * message, and opening the conversation without the message would look like the
 * row ignored the reader. The port exists so the composition that adds that
 * route does not have to reopen this module, and so the absence is a stated
 * answer rather than a dropped message.
 */
export type SearchPageOpenPort = (
  hit: SearchPageHitTriple,
) => SearchPageOpenResult | Promise<SearchPageOpenResult>;

/** What one search page link is built from. */
export interface SearchPageLinkDeps {
  /** Post one answer to this panel's document. */
  readonly post: (message: unknown) => void;
  /** Send one command to the child that hosts the engine. */
  readonly invoke: (call: CommandCall) => Promise<CommandReply>;
  /** The conversation the host confirmed for this panel, or `null` before one. */
  readonly binding: () => TrustedBinding | null;
  /**
   * Whether a search in this window may cover every agent.
   *
   * Absent means not granted, and this shell has no grant to supply today: the
   * policy that decides it lives in the desktop's main process and the panel has
   * no equivalent port yet. A stated widening is therefore refused by the
   * forwarder, with its own sentence, before any search runs.
   */
  readonly allowsAllAgents?: () => boolean;
  /**
   * The window's scope policy, when this build has one.
   *
   * Present, every search is sent under a captured scope and its answer is
   * re-checked against the scope and activation in force; absent, the reading is
   * what the engine said and this module adds nothing. The policy also decides
   * whether a widening is granted, through the port above.
   */
  readonly scope?: SearchScopeWiring;
  /** The host action that opens one result, when this build has one. */
  readonly openHit?: SearchPageOpenPort;
  /** Diagnostic sink: codes and ids, never a query or a snippet. */
  readonly log: (code: string, detail?: Record<string, unknown>) => void;
}

/** The directions one search page needs, with the panel's lifetime. */
export interface SearchPageLink {
  /**
   * Take one raw message from the document.
   *
   * Search frames are answered by the forwarder; an open frame is handled here
   * before the forwarder sees it, because it is a different question.
   *
   * @param raw whatever reached the panel's inbound subscription
   */
  receive(raw: unknown): void;
  /** Stop listening and stop answering. Idempotent. */
  dispose(): void;
}

/* ------------------------------------------------------------------------- */
/* The host's sentences                                                      */
/* ------------------------------------------------------------------------- */

/** A request that arrived before the panel had a confirmed conversation. */
const NO_BINDING_TEXT = "The search has no confirmed conversation to run on.";

/** A widened search has no agent channel to run on. */
const NO_AGENT_CONNECTION: EngineClientError = {
  code: "REJECTED",
  detail: "a search that names no agent has no pane connection to run on",
};

/** An accepted receipt where a correlated answer was owed. */
const NO_ANSWER: EngineClientError = {
  code: "MALFORMED_RESPONSE",
  detail: "the search command reported acceptance where an answer was owed",
};

/** An opened result this build has no action for. */
const OPEN_UNAVAILABLE_TEXT = "This build cannot open a search result yet.";

/** An opener that failed. */
const OPEN_FAILED_TEXT = "The search result could not be opened.";

/** An open frame whose triple this build cannot read. */
const OPEN_UNREADABLE_TEXT = "The search result could not be read.";

/** A search this build cannot tie to the scope the panel shows. */
const UNSCOPED_SEARCH_TEXT = "The search cannot be scoped to the conversation this panel shows.";

/** An open whose search is no longer the one on the document's screen. */
const NO_SETTLED_SEARCH_TEXT = "This result does not belong to the search on screen.";

/* ------------------------------------------------------------------------- */
/* Reading an open                                                           */
/* ------------------------------------------------------------------------- */

/** @param value any value @returns whether it is a plain record */
function readRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;

  return value as Record<string, unknown>;
}

/**
 * Read one value as a non-blank string.
 *
 * @param value any value @returns the string, or `null` when it is not one
 */
function readId(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/** One open frame, read far enough to say what to do with it. */
type OpenRead =
  | { readonly kind: "open"; readonly requestId: string | null; readonly hit: SearchPageHitTriple }
  | { readonly kind: "refused"; readonly requestId: string | null };

/**
 * Read one panel message as a request to open a result.
 *
 * The kind is checked first so a search request -- or another family's message
 * -- is answered with `null` and reaches the forwarder untouched. The request id
 * is optional: it is how a page can hear about a failure it may still draw, and
 * a page that sends none is answered only in the log.
 *
 * A frame that names the kind but carries no usable triple is `refused` rather
 * than ignored, because a page waiting on an id would otherwise never hear back.
 * No field falls back: a blank id is a missing id, and substituting the panel's
 * own conversation would open something the reader did not ask for.
 *
 * @param raw whatever reached the panel's inbound subscription
 * @returns the open, the refusal, or `null` when this message is not an open
 */
function readOpen(raw: unknown): OpenRead | null {
  const record = readRecord(raw);

  if (record === null || record["kind"] !== "search.page.open") return null;

  const requestId = readId(record["requestId"]);
  const agentId = readId(record["agentId"]);
  const conversationId = readId(record["conversationId"]);
  const messageId = readId(record["messageId"]);

  if (agentId === null || conversationId === null || messageId === null) {
    return { kind: "refused", requestId };
  }

  return { kind: "open", requestId, hit: { agentId, conversationId, messageId } };
}

/* ------------------------------------------------------------------------- */
/* The engine port                                                           */
/* ------------------------------------------------------------------------- */

/**
 * Read one action request as the command envelope's body.
 *
 * The runtime stays out of the body: it is the envelope's sibling. Field names
 * keep the wire's spelling because the command layer forwards the body verbatim.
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
 * The engine client's codes pass through unchanged; the five command-layer
 * codes have no meaning on the search port, so each is mapped onto the client
 * code that names the same fact. The command layer's own sentence is kept as
 * `detail`, and the engine's `engineText` travels beside it when it exists.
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
 * Build the action's sender over the host's command invoker.
 *
 * @param invoke the command route to the child
 * @returns the port the shared action sends through
 */
function createSender(
  invoke: (call: CommandCall) => Promise<CommandReply>,
): MessageSearchPorts["send"] {
  return async (request): Promise<MessageSearchTransportReply> => {
    const agentId = request.runtime.agent_id;

    // A widened search has no agent. The command layer addresses its connection
    // by agent, so sending anyway would pick a channel nobody named.
    if (agentId === undefined || agentId === null) return { ok: false, error: NO_AGENT_CONNECTION };

    const reply = await invoke({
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

/* ------------------------------------------------------------------------- */
/* The link                                                                  */
/* ------------------------------------------------------------------------- */

/**
 * Build the host half of one search page.
 *
 * @param deps the panel channel, the trusted binding, the command route and the
 *   optional opener
 * @returns the directions the page link drives and releases
 */
export function createSearchPageLink(deps: SearchPageLinkDeps): SearchPageLink {
  /** This document's inbound listeners; the forwarder is the only one today. */
  const listeners = new Set<(raw: unknown) => void>();

  /** `true` after disposal, so a late answer posts into a released panel. */
  let closed = false;

  /**
   * The scope and activation the last settled search was sent under.
   *
   * Kept per document because an open addresses a row the document is drawing,
   * and the only search that row can belong to is the last one that settled here.
   * A later answer the forwarder drops does not overwrite it: the row on screen
   * still belongs to the context that produced it.
   */
  let settledContext: SearchScopeAnswerContext | null = null;

  /**
   * Whether a search may now cover every agent.
   *
   * A port that throws is a refusal, never a grant: an unanswerable policy must
   * not widen a search. Absent means not granted.
   *
   * @returns `true` only for an explicit grant
   */
  function allowsAllAgents(): boolean {
    return deps.allowsAllAgents?.() === true;
  }

  const allAgentsPolicy: SearchAllAgentsPolicyPort = { allowsAllAgents };

  /**
   * Run one search against the panel's own scope.
   *
   * @param action the shared search action
   * @param request what the document asked for
   * @returns the settled union the action answered with
   */
  async function runSearch(
    action: ReturnType<typeof createMessageSearch>,
    request: SearchPageQuery,
  ): Promise<SearchPageQuerySettled> {
    const binding = deps.binding();

    if (binding === null) {
      return { ok: false, failure: { code: "invalid-request", message: NO_BINDING_TEXT } };
    }

    // Captured before the engine is asked: the answer is only about the scope and
    // the activation the query was sent under, so the context has to be the one
    // that existed when it left. A build with no policy sends no context.
    const context = deps.scope === undefined ? null : deps.scope.capture();

    if (deps.scope !== undefined && context === null) {
      return { ok: false, failure: { code: "invalid-scope", message: UNSCOPED_SEARCH_TEXT } };
    }

    // The date bounds are the query's, not the scope's: every per-agent call of a
    // restricted run carries the same range, and a request that stated none adds
    // no field at all (an empty bound would be a malformed frame).
    const dates = {
      ...(request.startDate === undefined ? {} : { startDate: request.startDate }),
      ...(request.endDate === undefined ? {} : { endDate: request.endDate }),
    };

    // A restricted set names several agents, and the engine answers one runtime
    // scope per call: the run is one call per agent, merged and re-checked. The
    // committed gate decides whether the merged reading is still the scope's.
    if (deps.scope !== undefined && context !== null && context.scope.kind === "restricted") {
      const restricted = await runRestrictedSearch(request.query, {
        search: (scoped) => action.search({ ...scoped, ...dates }),
        wiring: deps.scope,
        binding,
        context,
      });

      if (restricted.ok) settledContext = context;

      return restricted;
    }

    // A widened search keeps the conversation as the scope every call carries
    // and leaves the agent out: an agent beside `all_agents` would contradict
    // the widening.
    const scoped: MessageSearchRequest = request.allAgents
      ? {
          query: request.query,
          ...dates,
          allAgents: true,
          runtime: { conversationId: binding.conversationId },
        }
      : {
          query: request.query,
          ...dates,
          runtime: { agentId: binding.agentId, conversationId: binding.conversationId },
        };

    const settled = await action.search(scoped);

    if (deps.scope === undefined || context === null || !settled.ok) return settled;

    // The reading is re-checked against the facts in force when it arrives: a row
    // from another activation is stale, and a row outside the scope the search was
    // sent under is subtracted rather than drawn.
    const filtered = deps.scope.filter(settled.reading, context);

    if (filtered.status === "refused") {
      return {
        ok: false,
        failure: {
          code: filtered.reason === "scope-changed" ? "invalid-scope" : "unreadable-answer",
          message: filtered.message,
        },
      };
    }

    settledContext = context;

    return { ok: true, reading: filtered.reading };
  }

  const action = createMessageSearch({
    send: createSender(deps.invoke),
    allAgentsAllowed: allowsAllAgents,
  });

  const searchPort: SearchPageQueryPort = (request) => runSearch(action, request);

  /**
   * Post one answer, without letting a released panel throw into the search
   * flow. A disposed panel refuses every message; there is nothing to retry.
   *
   * @param message the answer to post
   */
  function post(message: SearchPageAnswerMessage): void {
    if (closed) return;

    try {
      deps.post(message);
    } catch {
      // A disposed panel is a panel with no document: the answer has nowhere to
      // go, and the failure is not one the search flow can act on.
    }
  }

  /**
   * Post one scope answer, with the same released-panel rule as a search answer.
   *
   * @param message the scope answer to post
   */
  function postScope(message: SearchPageScopeAnswerMessage): void {
    if (closed) return;

    try {
      deps.post(message);
    } catch {
      // A disposed panel is a panel with no document: there is nowhere to retry.
    }
  }

  // The restricted-set control. It answers only frames from its own family, and
  // it is built even without a policy so that a request on a build that cannot
  // widen is answered with a sentence instead of silence.
  const scopeControl = createSearchPageScopeControl({
    scope: deps.scope,
    binding: deps.binding,
    post: postScope,
    onWidened: () => {
      // Results on screen were produced under the previous set, so no row of
      // them may be opened as part of the new one.
      settledContext = null;
      deps.log("SEARCH_SCOPE_WIDENED", {});
    },
    log: deps.log,
  });

  /**
   * Explain an open that produced no navigation.
   *
   * The page's only failure family is `search.page.failed`, so it is answered
   * there under the id the open named; a dedicated open-answer kind would be a
   * second wire the document does not read. An open with no readable id has
   * nobody to answer, and the log is the only place left to say what happened.
   *
   * @param requestId the id the open named, when it named one
   * @param message the non-empty sentence the page draws
   */
  function answerOpenFailure(requestId: string | null, message: string): void {
    if (requestId === null) {
      deps.log("SEARCH_OPEN_UNANSWERED", {});
      return;
    }

    post({ kind: "search.page.failed", requestId, reason: "error", message });
  }

  /**
   * Report what the host action answered.
   *
   * A refusal is the only arm the page can draw: an open that happened leaves the
   * results on screen, and a cancelled or stale open moved nothing either. Both of
   * the silent arms are logged, because a row that produced no navigation still has
   * to be explainable from the log after the sentence is gone.
   *
   * @param requestId the id the open named, when it named one
   * @param result what the opener answered
   */
  function settleOpen(requestId: string | null, result: SearchPageOpenResult): void {
    switch (result.status) {
      case "cancelled":
        deps.log("SEARCH_OPEN_CANCELLED", {});
        return;
      case "stale":
        deps.log("SEARCH_OPEN_STALE", {});
        return;
      case "refused":
        answerOpenFailure(requestId, result.message);
        return;
      default:
        return;
    }
  }

  /**
   * Handle one open a document posted.
   *
   * @param read the open as it was read from the frame
   */
  function open(read: OpenRead): void {
    if (read.kind === "refused") {
      deps.log("SEARCH_OPEN_UNREADABLE", {});
      answerOpenFailure(read.requestId, OPEN_UNREADABLE_TEXT);
      return;
    }

    const scope = deps.scope;
    const opener = deps.openHit;

    // With a policy the gate holds the committed opener, so a row cannot reach an
    // opener through a path that skipped the re-check; without one the document's
    // own opener is the only route this build has.
    if (scope === undefined && opener === undefined) {
      deps.log("SEARCH_OPEN_UNAVAILABLE", {});
      answerOpenFailure(read.requestId, OPEN_UNAVAILABLE_TEXT);
      return;
    }

    const context = settledContext;

    try {
      // A row is opened through the policy's own gate, which re-checks it against
      // the scope and activation in force before the committed opener is called.
      // Without a settled search there is no row on screen the open could belong
      // to, so the answer is a refusal rather than an open.
      const answer: SearchPageOpenResult | Promise<SearchPageOpenResult> =
        scope !== undefined
          ? context === null
            ? { status: "refused", message: NO_SETTLED_SEARCH_TEXT }
            : scope.openHit(read.hit, context)
          : (opener as SearchPageOpenPort)(read.hit);

      // An opener may answer either way; a rejected promise is the same failure
      // as a synchronous throw, and neither may leave the row waiting.

      void Promise.resolve(answer)
        .then(
          (result) => {
            settleOpen(read.requestId, result);
          },
          () => {
            deps.log("SEARCH_OPEN_FAILED", {});
            answerOpenFailure(read.requestId, OPEN_FAILED_TEXT);
          },
        )
        // A result this side cannot read is the same failure as an opener that
        // threw: the row is waiting, and only a failure sentence releases it.
        .catch(() => {
          deps.log("SEARCH_OPEN_UNREADABLE_ANSWER", {});
          answerOpenFailure(read.requestId, OPEN_FAILED_TEXT);
        });
    } catch {
      deps.log("SEARCH_OPEN_FAILED", {});
      answerOpenFailure(read.requestId, OPEN_FAILED_TEXT);
    }
  }

  const forwarder = createSearchPageForwarder({
    sendToPanel: post,
    onPanelMessage: (listener) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    searchPort,
    allAgentsPolicy,
  });

  return {
    receive(raw: unknown): void {
      if (closed) return;

      // A scope frame is the control's own question; it is answered there and
      // never reaches the search forwarder, which would answer it as unreadable.
      if (scopeControl.receive(raw)) return;

      const opened = readOpen(raw);

      if (opened !== null) {
        open(opened);
        return;
      }

      for (const listener of [...listeners]) listener(raw);
    },
    dispose(): void {
      if (closed) return;

      closed = true;

      forwarder.dispose();
      listeners.clear();
    },
  };
}
