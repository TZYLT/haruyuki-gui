/**
 * The search page's webview half: host readings in, search requests out.
 *
 * ## What this module owns
 *
 * The shared body in `packages/ui/src/page/search` draws one `SearchPageState`
 * and owns no transport: it hands a query to whoever mounted it and draws the
 * state it is given. This module is that owner inside a panel document. It holds
 * the state machine -- idle, waiting for one answer, results, failed -- posts one
 * request per search and one open per activated row, and turns the host's answer
 * into the state the body draws. Retrying is the same request again under a new
 * id, so the page's failed arm can offer the one control it draws.
 *
 * ## What it refuses to own
 *
 * It does not read an engine payload. A search hit on the wire is a whole
 * message, and which part of a message a result row shows is a decision for the
 * side that may read the message: the host sends finished `snippet` strings and
 * this module checks their shape and forwards them untouched. Extracting text
 * here would be a second extractor with a second idea of what "visible" means,
 * and the two shells would then disagree about one result.
 *
 * ## Why an answer carries the request's id
 *
 * Every request names itself, and an answer for any other id is dropped. A page
 * can have a second search in flight while the host still owes it the first
 * answer; that late answer is not news about the query on screen. Without the id
 * the page would paint the previous query's results under the current query's
 * wait. An unreadable frame is dropped the same way: a malformed reading, a
 * missing sentence or an unknown kind leaves the last drawn state alone rather
 * than inventing an arm for it.
 *
 * ## Why a failure is drawn, not paraphrased
 *
 * A refusal, a failed run, a timeout and a dropped channel are different facts.
 * The body has one heading for a refusal and one for everything else, and the
 * host's sentence below it; this module composes neither. The host writes the
 * sentence -- the engine's own text for a refusal, the host's account of a
 * timeout or a closed channel -- and this module draws it verbatim. That is why
 * the answer's reason is kept as four values even though the body has two
 * headings: the distinction survives in the sentence, and a comment here is the
 * only place allowed to say so.
 *
 * ## Opening a result is the same channel's second question
 *
 * A row the body draws a focus stop for is a control, so activating one posts
 * `search.page.open` with the row's triple untouched and a page-local id. That
 * id is what makes the host's failure drawable: the host answers a failed open
 * in the failed arm this page already owns, under the id the open named, and a
 * receipt whose id this page is not waiting on is dropped like a late search
 * answer. An open is offered only while a host handle exists -- a supplied
 * channel counts, the panel's own channel counts once the editor installed its
 * handle -- because a plain browser has nowhere to send one, and the body draws
 * no hint for a control that can do nothing.
 *
 * ## Widening is stated, never inferred
 *
 * `allAgents` arrives as a prop and is `false` unless the host says the reader
 * explicitly asked to search every agent and may. The container never derives it
 * from a missing agent, a blank scope or a previous request. The body prints the
 * effective scope above the results, so a narrow page says in text that it is
 * narrow; a request that claims a widening this document was not authorized for
 * is clamped back to `false` before it is posted, which is the second half of the
 * same rule. A widening the host refused is not silently narrowed either: the
 * host answers it as a refusal and its own sentence reaches the page.
 *
 * ## Where the body comes from
 *
 * The body and its state types come from the `@haruyuki/ui` page entry, the same
 * place the definitions and the rest of the shell's vocabulary come from. A deep
 * path into the renderer package's source would break the moment that directory
 * moves and would couple this panel to a file layout rather than to a contract.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";

import { SearchPageBody, useT, type PageDefinition, type PageProps } from "@haruyuki/ui";
import type {
  SearchPageAgentChoices,
  SearchPageAgentOption,
  SearchPageCoverage,
  SearchPageCoverageFailure,
  SearchPageHit,
  SearchPageReading,
  SearchPageRequest,
  SearchPageState,
  SearchTranslate,
} from "@haruyuki/ui";

import { webviewApi } from "./bridge.js";

/* ------------------------------------------------------------------------- */
/* The messages this document speaks                                         */
/* ------------------------------------------------------------------------- */

/**
 * Why a search produced no reading, in the host's terms.
 *
 * `refused` is an answer the engine wrote itself. The other three are the host's
 * account of a search that did not finish, and the sentence that travels with
 * each is the one the page draws.
 */
export type SearchPageAnswerFailureReason = "refused" | "error" | "timeout" | "disconnected";

/** Webview to host: one search, named so its answer can be matched. */
export interface SearchPageRequestMessage {
  readonly kind: "search.page.request";
  /** This document's id for the request; unique within the page's lifetime. */
  readonly requestId: string;
  /** The query exactly as it was typed. */
  readonly query: string;
  /** `true` only when this document was authorized and the reader asked for it. */
  readonly allAgents: boolean;
}

/**
 * Webview to host: open one result the reader activated.
 *
 * The triple is the row's own identifiers, forwarded untouched so the host can
 * place the message exactly as the engine reported it. The request id is
 * optional on the wire because an open is an action and not a reading: a host
 * that can honour it answers nothing, and the host this page talks to logs an
 * open that names no id. This document always sends one, because that id is how
 * a failed open reaches the failed arm below.
 */
export interface SearchPageOpenMessage {
  readonly kind: "search.page.open";
  /** This document's id for the open, so a failure can be matched. */
  readonly requestId?: string;
  /** The agent the row's message belongs to. */
  readonly agentId: string;
  /** The conversation inside that agent. */
  readonly conversationId: string;
  /** The message the row showed. */
  readonly messageId: string;
}

/** Every message this document posts, as one closed union. */
export interface SearchPageScopeListMessage {
  readonly kind: "search.page.scope.list";
  /** This document's id for the read, so its answer can be matched. */
  readonly requestId: string;
}

/** Webview to host: apply a chosen agent set to this document's search scope. */
export interface SearchPageScopeChooseMessage {
  readonly kind: "search.page.scope.choose";
  /** This document's id for the request, so its answer can be matched. */
  readonly requestId: string;
  /** The agents the reader selected; the host re-lists and confirms them. */
  readonly agentIds: readonly string[];
}

export type SearchPageOutboundMessage =
  | SearchPageRequestMessage
  | SearchPageOpenMessage
  | SearchPageScopeListMessage
  | SearchPageScopeChooseMessage;

/** Host to webview: a finished search, already narrowed and text-extracted. */
export interface SearchPageResultMessage {
  readonly kind: "search.page.result";
  readonly requestId: string;
  /** Hits that passed the host's visibility re-check, with their visible text. */
  readonly reading: SearchPageReading;
}

/** Host to webview: no reading, and the host's own sentence saying why. */
export interface SearchPageFailedMessage {
  readonly kind: "search.page.failed";
  readonly requestId: string;
  readonly reason: SearchPageAnswerFailureReason;
  /** The engine's sentence for a refusal, the host's account otherwise. */
  readonly message: string;
}

/** Every answer this document accepts, as one closed union. */
export type SearchPageAnswerMessage = SearchPageResultMessage | SearchPageFailedMessage;

/** Host to webview: the agents a restricted widening may cover. */
export interface SearchPageScopeListedMessage {
  readonly kind: "search.page.scope.listed";
  readonly requestId: string;
  /** Every agent the host verified for the home in force. */
  readonly agents: readonly SearchPageAgentOption[];
  /** The restricted set applied now, empty for the panel's own single agent. */
  readonly selected: readonly string[];
}

/** Host to webview: what one request to change the applied scope did. */
export interface SearchPageScopeChosenMessage {
  readonly kind: "search.page.scope.chosen";
  readonly requestId: string;
  readonly status: "widened" | "unchanged" | "refused";
  readonly selected: readonly string[];
  /** The host's own sentence for a refusal, or `null`. */
  readonly message: string | null;
}

/** Host to webview: the agent list cannot be offered, and the host says why. */
export interface SearchPageScopeFailedMessage {
  readonly kind: "search.page.scope.failed";
  readonly requestId: string;
  /** The host's own sentence; never empty. */
  readonly message: string;
}

/** Every answer from the restricted-set control, as one closed union. */
export type SearchPageScopeAnswerMessage =
  SearchPageScopeListedMessage | SearchPageScopeChosenMessage | SearchPageScopeFailedMessage;

/* ------------------------------------------------------------------------- */
/* The channel                                                               */
/* ------------------------------------------------------------------------- */

/** The panel channel this page needs: one send, one subscription. */
export interface SearchPagePort {
  /** Hand one search request or one open to the extension host. */
  post(message: SearchPageOutboundMessage): void;
  /**
   * Listen for answers.
   *
   * The listener receives whatever reached the window, still unvalidated: the
   * narrowing belongs to this module, next to the state it changes.
   *
   * @param listener called once per message that reaches the document
   * @returns a function that stops the listening
   */
  subscribe(listener: (message: unknown) => void): () => void;
}

/**
 * The panel's own channel.
 *
 * A document without a host handle posts nothing and hears nothing, which is the
 * honest state for a plain browser: there is no engine behind it to answer. The
 * bridge owns the handle, so this module never calls `acquireVsCodeApi` itself.
 *
 * @returns the channel backed by the panel bridge
 */
export function createWebviewSearchPagePort(): SearchPagePort {
  return {
    post(message: SearchPageOutboundMessage): void {
      webviewApi()?.postMessage(message);
    },
    subscribe(listener: (message: unknown) => void): () => void {
      const onMessage = (event: MessageEvent): void => {
        listener(event.data);
      };

      globalThis.addEventListener?.("message", onMessage);

      return () => {
        globalThis.removeEventListener?.("message", onMessage);
      };
    },
  };
}

/* ------------------------------------------------------------------------- */
/* Reading the host's frames                                                 */
/* ------------------------------------------------------------------------- */

/**
 * Read one value as a non-empty string.
 *
 * @param value anything a frame carried
 * @returns the string, or `null` when the frame did not carry one
 */
function readText(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/**
 * Read one value as a count.
 *
 * A count is a non-negative integer. The reading is the host's statement, so a
 * missing count is not read as zero: "no results were hidden" and "the host did
 * not say" are different facts, and only the first one may be printed.
 *
 * @param value anything a frame carried
 * @returns the count, or `null` when the frame did not carry a usable one
 */
function readCount(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    return null;
  }

  return value;
}

/**
 * Read one value as a result row.
 *
 * The snippet may be empty: an empty visible text is a row with nothing to show,
 * not a row to drop, and dropping it would be a silent subtraction from the
 * engine's answer.
 *
 * @param value anything a frame carried
 * @returns the hit, or `null` when any part of the row is unreadable
 */
function readHit(value: unknown): SearchPageHit | null {
  if (typeof value !== "object" || value === null) return null;

  const record = value as Record<string, unknown>;
  const agentId = readText(record["agentId"]);
  const conversationId = readText(record["conversationId"]);
  const messageId = readText(record["messageId"]);
  const createdAt = readText(record["createdAt"]);
  const snippet = record["snippet"];

  if (agentId === null || conversationId === null) return null;
  if (messageId === null || createdAt === null) return null;

  // A snippet that is not a string is not "no snippet": the host states the text
  // it extracted, so a missing one is an unreadable frame rather than an empty
  // row.
  if (typeof snippet !== "string") return null;

  return { agentId, conversationId, messageId, createdAt, snippet };
}

/**
 * Read one agent a multi-agent search could not cover.
 *
 * @param value one element of a coverage's `failed` list
 * @returns the failure, or `null` when it is not a readable one
 */
function readCoverageFailure(value: unknown): SearchPageCoverageFailure | null {
  if (typeof value !== "object" || value === null) return null;

  const record = value as Record<string, unknown>;
  const agentId = readText(record["agentId"]);
  const message = readText(record["message"]);

  return agentId === null || message === null ? null : { agentId, message };
}

/** What one coverage field read produced. */
type CoverageRead =
  { readonly ok: true; readonly coverage: SearchPageCoverage | undefined } | { readonly ok: false };

/**
 * Read the coverage a multi-agent reading states.
 *
 * Absent coverage is a single-agent answer and stays absent. Coverage that is
 * present but unreadable refuses the whole reading: dropping it would draw a
 * partial result as a complete one.
 *
 * @param value the reading's `coverage` member, if it carried one
 * @returns the coverage, its absence, or the refusal
 */
function readCoverage(value: unknown): CoverageRead {
  if (value === undefined) return { ok: true, coverage: undefined };

  if (typeof value !== "object" || value === null) return { ok: false };

  const record = value as Record<string, unknown>;
  const requested = readIdList(record["requested"]);
  const answered = readIdList(record["answered"]);
  const rows = record["failed"];

  if (requested === null || answered === null || !Array.isArray(rows)) return { ok: false };

  const failed: SearchPageCoverageFailure[] = [];

  for (const row of rows) {
    const failure = readCoverageFailure(row);

    if (failure === null) return { ok: false };

    failed.push(failure);
  }

  return { ok: true, coverage: { requested, answered, failed } };
}

/**
 * Read one value as the post-recheck reading the body draws.
 *
 * @param value anything a frame carried
 * @returns the reading, or `null` when the frame did not carry a usable one
 */
function readReading(value: unknown): SearchPageReading | null {
  if (typeof value !== "object" || value === null) return null;

  const record = value as Record<string, unknown>;
  const rows = record["hits"];
  const hidden = readCount(record["hidden"]);
  const unattributed = readCount(record["unattributed"]);
  const coverage = readCoverage(record["coverage"]);

  if (!Array.isArray(rows) || hidden === null || unattributed === null || !coverage.ok) {
    return null;
  }

  const hits: SearchPageHit[] = [];

  for (const row of rows) {
    const hit = readHit(row);

    if (hit === null) return null;

    hits.push(hit);
  }

  return {
    hits,
    hidden,
    unattributed,
    ...(coverage.coverage === undefined ? {} : { coverage: coverage.coverage }),
  };
}

/**
 * Read one value as a failure reason.
 *
 * @param value anything a frame carried
 * @returns the reason, or `null` when the frame named another one
 */
function readReason(value: unknown): SearchPageAnswerFailureReason | null {
  switch (value) {
    case "refused":
    case "error":
    case "timeout":
    case "disconnected":
      return value;
    default:
      return null;
  }
}

/**
 * Narrow one window message to an answer this page may apply.
 *
 * @param raw whatever reached the listener, unvalidated
 * @returns the answer, or `null` when this message is not one
 */
export function readSearchPageAnswer(raw: unknown): SearchPageAnswerMessage | null {
  if (typeof raw !== "object" || raw === null) return null;

  const record = raw as Record<string, unknown>;
  const requestId = readText(record["requestId"]);

  if (requestId === null) return null;

  const kind = record["kind"];

  if (kind === "search.page.result") {
    const reading = readReading(record["reading"]);

    return reading === null ? null : { kind, requestId, reading };
  }

  if (kind === "search.page.failed") {
    const reason = readReason(record["reason"]);
    const message = readText(record["message"]);

    if (reason === null || message === null) return null;

    return { kind, requestId, reason, message };
  }

  return null;
}

/**
 * Read one list of agent ids.
 *
 * @param value anything a frame carried
 * @returns the non-blank ids, or `null` when the value is not a list of them
 */
function readIdList(value: unknown): readonly string[] | null {
  if (!Array.isArray(value)) return null;

  const ids: string[] = [];

  for (const element of value) {
    const id = readText(element);

    if (id === null) return null;

    ids.push(id);
  }

  return ids;
}

/**
 * Read one agent a widening may cover.
 *
 * @param value one element of a listing
 * @returns the agent, or `null` when the frame did not carry a usable one
 */
function readAgentOption(value: unknown): SearchPageAgentOption | null {
  if (typeof value !== "object" || value === null) return null;

  const record = value as Record<string, unknown>;
  const id = readText(record["id"]);
  const name = readText(record["name"]);
  const description = record["description"];

  if (id === null || name === null) return null;
  if (description !== undefined && typeof description !== "string") return null;

  return {
    id,
    name,
    ...(typeof description === "string" ? { description } : {}),
  };
}

/**
 * Narrow one window message to a restricted-set answer this page may apply.
 *
 * The two answer kinds carry different states -- a listing or an outcome -- so
 * the kind is checked first and each arm validates exactly what it draws. A
 * malformed answer is dropped like any other unreadable frame: the page keeps
 * what it had rather than inventing a scope.
 *
 * @param raw whatever reached the listener, unvalidated
 * @returns the scope answer, or `null` when this message is not one
 */
export function readSearchPageScopeAnswer(raw: unknown): SearchPageScopeAnswerMessage | null {
  if (typeof raw !== "object" || raw === null) return null;

  const record = raw as Record<string, unknown>;
  const requestId = readText(record["requestId"]);

  if (requestId === null) return null;

  const kind = record["kind"];

  if (kind === "search.page.scope.listed") {
    const rows = record["agents"];
    const selected = readIdList(record["selected"]);

    if (!Array.isArray(rows) || selected === null) return null;

    const agents: SearchPageAgentOption[] = [];

    for (const row of rows) {
      const agent = readAgentOption(row);

      if (agent === null) return null;

      agents.push(agent);
    }

    return { kind, requestId, agents, selected };
  }

  if (kind === "search.page.scope.chosen") {
    const status = record["status"];
    const selected = readIdList(record["selected"]);
    const message = record["message"];

    if (status !== "widened" && status !== "unchanged" && status !== "refused") return null;
    if (selected === null) return null;
    if (message !== null && typeof message !== "string") return null;

    return { kind, requestId, status, selected, message: message as string | null };
  }

  if (kind === "search.page.scope.failed") {
    const message = readText(record["message"]);

    return message === null ? null : { kind, requestId, message };
  }

  return null;
}

/* ------------------------------------------------------------------------- */
/* Building the request                                                      */
/* ------------------------------------------------------------------------- */

/**
 * Build the request message for one search.
 *
 * The widening is `requested && authorized`: the body echoes the scope it was
 * handed, but a page that claimed a widening this document was not authorized
 * for must not reach the host, so the clamp is here rather than in a comment.
 *
 * @param requestId this document's id for the request
 * @param request what the body asked for
 * @param authorized whether the host stated this document may search every agent
 * @returns the one message shape this page posts
 */
export function searchPageRequestMessage(
  requestId: string,
  request: SearchPageRequest,
  authorized: boolean,
): SearchPageRequestMessage {
  return {
    kind: "search.page.request",
    requestId,
    query: request.query,
    allAgents: request.allAgents && authorized,
  };
}

/* ------------------------------------------------------------------------- */
/* The container                                                             */
/* ------------------------------------------------------------------------- */

/** The prefix every request id this document mints begins with. */
const SEARCH_REQUEST_ID_PREFIX = "search";

/** The prefix every open id this document mints begins with. */
const SEARCH_OPEN_ID_PREFIX = "open";

/** The prefix every scope request id this document mints begins with. */
const SEARCH_SCOPE_ID_PREFIX = "scope";

/** What the page holds between one answer and the next. */
interface SearchPageView {
  /** The state the body draws. */
  readonly state: SearchPageState;
  /** The request a failure may be retried with, or `null` when there is none. */
  readonly retry: { readonly query: string; readonly allAgents: boolean } | null;
}

/** The container's props. */
export interface SearchPageContainerProps {
  /** Injected translator; the body types no sentence of its own. */
  readonly t: SearchTranslate;
  /**
   * Whether the reader explicitly widened the search to every agent, and was
   * allowed to. Omitted means this agent only; the container never widens on its
   * own and never reads the value from a previous request.
   */
  readonly allAgents?: boolean;
  /**
   * The channel to use, when a document or a test supplies its own.
   *
   * Omitted means the panel's own channel, which is what every real mount uses.
   * A supplied channel is also what makes the page offer its rows as controls:
   * an open posted into a channel that goes nowhere would be a dead control.
   */
  readonly port?: SearchPagePort;
}

/**
 * The search page inside a panel document.
 *
 * @param props injected translator, the authorized widening and an optional channel
 * @returns the shared body drawing this document's state
 */
export function SearchPageContainer({
  t,
  allAgents = false,
  port,
}: SearchPageContainerProps): ReactElement {
  const channel = useMemo<SearchPagePort>(() => port ?? createWebviewSearchPagePort(), [port]);

  /**
   * Whether this document has a host to answer an open.
   *
   * A supplied channel is a host by definition. The panel's own channel is one
   * only once the editor installed its handle; in a plain browser it posts into
   * nothing, and a row that announces an action nothing can perform is worse
   * than a row that announces nothing.
   */
  const canOpen = useMemo<boolean>(() => port !== undefined || webviewApi() !== null, [port]);

  const [view, setView] = useState<SearchPageView>({ state: { kind: "idle" }, retry: null });

  /** The request the page is waiting for, so a stale answer can be dropped. */
  const asked = useRef<string | null>(null);

  /** The open the page is waiting on, so a stale receipt can be dropped. */
  const opened = useRef<string | null>(null);

  /** The sequence the next request id is taken from; page-local is enough. */
  const sequence = useRef(0);

  /** The sequence the next open id is taken from; page-local is enough. */
  const openSequence = useRef(0);

  /** The restricted-set control's view; it starts with no list asked for. */
  const [choices, setChoices] = useState<SearchPageAgentChoices>({
    status: "idle",
    agents: [],
    selected: [],
    message: null,
  });

  /** The listing request this page is waiting for, so a stale answer is dropped. */
  const listed = useRef<string | null>(null);

  /** The scope request this page is waiting for, so a stale answer is dropped. */
  const chosen = useRef<string | null>(null);

  /** The sequence the next scope request id is taken from; page-local is enough. */
  const scopeSequence = useRef(0);

  /**
   * Post one search and wait for its answer.
   *
   * @param query the query exactly as typed
   * @param widen whether the reader asked for every agent
   */
  const send = useCallback(
    (query: string, widen: boolean): void => {
      sequence.current += 1;

      const requestId = `${SEARCH_REQUEST_ID_PREFIX}-${String(sequence.current)}`;

      asked.current = requestId;

      // A pending open belongs to the results the reader has just left behind,
      // so a receipt for it must not paint over the wait for this query.
      opened.current = null;

      setView({ state: { kind: "loading", query }, retry: { query, allAgents: widen } });

      channel.post(searchPageRequestMessage(requestId, { query, allAgents: widen }, allAgents));
    },
    [allAgents, channel],
  );

  /**
   * Ask the host to open one result row.
   *
   * The row's triple travels untouched and in the engine's own identifiers; the
   * id names this click so the host's failure can reach the failed arm below.
   *
   * @param hit the row the reader activated
   */
  const open = useCallback(
    (hit: SearchPageHit): void => {
      openSequence.current += 1;

      const requestId = `${SEARCH_OPEN_ID_PREFIX}-${String(openSequence.current)}`;

      opened.current = requestId;

      channel.post({
        kind: "search.page.open",
        requestId,
        agentId: hit.agentId,
        conversationId: hit.conversationId,
        messageId: hit.messageId,
      });
    },
    [channel],
  );

  /**
   * Ask the host for the agents a restricted widening could cover.
   *
   * The list is the host's, and the answer is the only place it can come from:
   * this document cannot see an engine home and must not invent an agent.
   */
  const loadAgents = useCallback((): void => {
    scopeSequence.current += 1;

    const requestId = `${SEARCH_SCOPE_ID_PREFIX}-${String(scopeSequence.current)}`;

    listed.current = requestId;

    setChoices((current) => ({ ...current, status: "loading", message: null }));

    channel.post({ kind: "search.page.scope.list", requestId });
  }, [channel]);

  /**
   * Ask the host to widen to the reader's selection.
   *
   * The whole selection travels; the host is the side that reads the engine's
   * listing again and asks the reader to confirm a sentence naming every agent.
   * Nothing changes here until the host answers that it did.
   *
   * @param agentIds the agents the reader checked
   */
  const chooseAgents = useCallback(
    (agentIds: readonly string[]): void => {
      scopeSequence.current += 1;

      const requestId = `${SEARCH_SCOPE_ID_PREFIX}-${String(scopeSequence.current)}`;

      chosen.current = requestId;

      channel.post({ kind: "search.page.scope.choose", requestId, agentIds });
    },
    [channel],
  );

  useEffect(
    () =>
      channel.subscribe((raw: unknown): void => {
        const scopeAnswer = readSearchPageScopeAnswer(raw);

        if (scopeAnswer !== null) {
          if (scopeAnswer.requestId === listed.current) {
            listed.current = null;

            if (scopeAnswer.kind === "search.page.scope.listed") {
              setChoices({
                status: "listed",
                agents: scopeAnswer.agents,
                selected: scopeAnswer.selected,
                message: null,
              });
            } else if (scopeAnswer.kind === "search.page.scope.failed") {
              setChoices((current) => ({
                ...current,
                status: "unavailable",
                message: scopeAnswer.message,
              }));
            }

            return;
          }

          if (scopeAnswer.requestId !== chosen.current) return;

          chosen.current = null;

          if (scopeAnswer.kind === "search.page.scope.chosen") {
            if (scopeAnswer.status === "widened") {
              // The rows on screen were produced under the set that was just
              // replaced, so they are cleared rather than redrawn as if current.
              asked.current = null;
              opened.current = null;
              setView({ state: { kind: "idle" }, retry: null });
              setChoices((current) => ({
                ...current,
                selected: scopeAnswer.selected,
                message: null,
              }));
            } else if (scopeAnswer.status === "refused") {
              setChoices((current) => ({ ...current, message: scopeAnswer.message }));
            }
            // `unchanged` is a cancel: nothing on screen moves.

            return;
          }

          if (scopeAnswer.kind === "search.page.scope.failed") {
            setChoices((current) => ({ ...current, message: scopeAnswer.message }));
          }

          return;
        }

        const answer = readSearchPageAnswer(raw);

        if (answer === null) return;

        if (answer.requestId === asked.current) {
          // The answer is being applied, so a second copy of it is not news either.
          asked.current = null;

          if (answer.kind === "search.page.result") {
            setView({ state: { kind: "results", reading: answer.reading }, retry: null });

            return;
          }

          setView((current) => ({
            state: {
              kind: "failed",
              failure: {
                // Only an engine-written refusal gets the refusal heading; a
                // timeout and a closed channel are the other heading, told apart
                // by the host's sentence the page prints below it.
                kind: answer.reason === "refused" ? "refused" : "error",
                message: answer.message,
              },
            },
            retry: current.retry,
          }));

          return;
        }

        // An open produces an answer only when it failed, and that answer names
        // the open's id. A failure for any other id is not news about the click
        // on screen, so it is dropped like a late search answer.
        if (answer.kind !== "search.page.failed" || answer.requestId !== opened.current) return;

        opened.current = null;

        setView({
          state: {
            kind: "failed",
            failure: { kind: "error", message: answer.message },
          },
          // Retrying the search would not reopen the row, so this failure has
          // no retry to offer.
          retry: null,
        });
      }),
    [channel],
  );

  const onSearch = useCallback(
    (request: SearchPageRequest): void => {
      send(request.query, request.allAgents);
    },
    [send],
  );

  const retry = view.retry;
  const failed = view.state.kind === "failed";
  const onRetry = useMemo<(() => void) | undefined>(
    () =>
      failed && retry !== null
        ? () => {
            send(retry.query, retry.allAgents);
          }
        : undefined,
    [failed, retry, send],
  );

  return (
    <SearchPageBody
      t={t}
      state={view.state}
      allAgents={allAgents}
      agentChoices={choices}
      onLoadAgents={loadAgents}
      onChooseAgents={chooseAgents}
      onSearch={onSearch}
      // Spread rather than pass `undefined`: `exactOptionalPropertyTypes`
      // distinguishes "no retry" from "a retry whose value is undefined".
      {...(onRetry === undefined ? {} : { onRetry })}
      {...(canOpen ? { onOpenHit: open } : {})}
    />
  );
}

/**
 * Wrap the shared page definition so the panel draws this document's container.
 *
 * Registration is the host's call; this wrapper is the one line it calls, the
 * same shape the settings page uses to add this shell's own section. The shared
 * definition still supplies the id, title, icon and instance rule, so a page
 * added to the declaration list cannot point at a body that is not this one.
 *
 * @param shared the shared page definition to wrap
 * @returns the definition whose component is the panel's container
 */
export function withSearchPageContainer(shared: PageDefinition): PageDefinition {
  function SearchPageHost(_props: PageProps): ReactElement {
    const t = useT();

    return <SearchPageContainer t={t} />;
  }

  return { ...shared, component: SearchPageHost };
}
