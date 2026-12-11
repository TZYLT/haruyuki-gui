/**
 * The search page's host half: one request in, one answer out.
 *
 * ## What this module owns
 *
 * The shared body in `packages/ui/src/page/search` draws one `SearchPageState`
 * and owns no transport. Its panel-side container
 * (`../webview/search-page-container.tsx`) posts one request per search and
 * draws the answer it is handed under the id it asked with. This module is the
 * host end of that pair: it reads the request the document posted, refuses or
 * forwards it, and posts exactly one answer for it -- a reading, or a failure
 * with the host's own sentence.
 *
 * ## Why the message shapes are declared again here
 *
 * The panel document and the extension host are two bundles, and this shell's
 * other page channels (`./topic-channel.ts`, `./model-channel.ts`) each declare
 * the family they answer rather than importing the document's module. The
 * shapes below are therefore the host's statement of the same wire, and the
 * webview container's readers are the panel's. A change to one without the other
 * is caught by the tests on both sides, which carry the same frames.
 *
 * ## Why an answer names its request
 *
 * A document can have a second search in flight before the host owes it the
 * first answer. An answer for any id but the one now being waited for is not
 * news about the query on screen, so it is dropped rather than painted. The
 * check is on this side too, not only in the document: the two sides can
 * disagree about which query is current for a moment, and the host must not
 * hand the document an answer it will apply to the wrong query.
 *
 * ## Why a widening is decided here
 *
 * `allAgents` reaches this module as the document's statement that the reader
 * asked for every agent. That is half of the grant; the other half is the
 * host's policy port, because a flag in a payload is not a permission. A stated
 * widening without the grant is refused -- never silently narrowed -- so the
 * reader learns the scope did not widen instead of reading narrow results as
 * complete ones. The policy port is the same question the desktop shell's
 * shared decision answers, and a port that throws is a refusal: an unanswerable
 * policy must not widen anything.
 *
 * ## Why an unreadable frame is answered when it can be, and dropped when it
 * ## cannot
 *
 * A page that asked and heard nothing cannot tell "still working" from "there
 * is no engine", so a request that names itself but carries an unreadable field
 * is answered with a failure carrying that id. A message with no readable id has
 * nobody to answer, and a message that is not this family at all belongs to
 * another channel: both are dropped without a call to the search port or the
 * policy.
 *
 * ## What the host adds to the port's answer
 *
 * The search port is the side that may read an engine payload; this module never
 * decodes one. It re-checks that every returned row can still be addressed (the
 * agent, conversation and message triple) and drops a row that cannot, counting
 * it in the reading's `unattributed` total -- the same rule the shared search
 * policy applies after an answer. It then extracts the row's visible text with
 * the one snippet projection the core package publishes, because a result row
 * has room for a snippet and this is the side allowed to read the message. A
 * row this build cannot draw at all refuses the whole answer rather than
 * becoming a partial list: a silently trimmed result set looks like an engine
 * that matched less.
 *
 * The failures are mapped onto the four reasons the document distinguishes. The
 * engine's own refusal keeps its own words; everything else is done in this
 * module's words when the port supplied none, because the document draws the
 * sentence verbatim and an empty one is not a failure a reader can act on.
 */

import { extractMessageSearchSnippet } from "@haruyuki/core";
import type { MessageSearchReading, MessageSearchSettled } from "@haruyuki/core";
import type {
  SearchPageCoverage,
  SearchPageCoverageFailure,
  SearchPageHit,
  SearchPageReading,
} from "@haruyuki/ui";

/* ------------------------------------------------------------------------- */
/* The messages this module speaks                                           */
/* ------------------------------------------------------------------------- */

/**
 * Why a search produced no reading, in the host's terms.
 *
 * `refused` is an answer the engine (or the host's own authorization) wrote;
 * the other three are the host's account of a search that did not finish. The
 * sentence that travels with each is the one the page draws.
 */
export type SearchPageFailureReason = "refused" | "error" | "timeout" | "disconnected";

/** Webview to host: one search, named so its answer can be matched. */
export interface SearchPageRequestMessage {
  readonly kind: "search.page.request";
  /** The document's id for the request; unique within the page's lifetime. */
  readonly requestId: string;
  /** The query exactly as it was typed. */
  readonly query: string;
  /** `true` only when the reader explicitly asked to search every agent. */
  readonly allAgents: boolean;
  /**
   * The lower date bound, exactly as the reader stated it.
   *
   * Absent when the reader stated none. The engine ignores a bound it cannot
   * parse -- which silently widens the search -- so the value is forwarded
   * unchanged and the shared action refuses an unreadable one before the send.
   */
  readonly startDate?: string;
  /** The upper date bound, exactly as the reader stated it; absent when none. */
  readonly endDate?: string;
}

/** Host to webview: a finished search, already narrowed and text-extracted. */
export interface SearchPageResultMessage {
  readonly kind: "search.page.result";
  readonly requestId: string;
  /** Hits that can still be addressed, with their visible text. */
  readonly reading: SearchPageReading;
}

/** Host to webview: no reading, and the host's own sentence saying why. */
export interface SearchPageFailedMessage {
  readonly kind: "search.page.failed";
  readonly requestId: string;
  readonly reason: SearchPageFailureReason;
  /** Non-empty: the engine's sentence for a refusal, the host's otherwise. */
  readonly message: string;
}

/** Every answer this module posts, as one closed union. */
export type SearchPageAnswerMessage = SearchPageResultMessage | SearchPageFailedMessage;

/* ------------------------------------------------------------------------- */
/* The ports this module is built from                                       */
/* ------------------------------------------------------------------------- */

/**
 * Whether this window may search every agent right now.
 *
 * The same grant the desktop shell builds with `createSearchAllAgentsPolicy`:
 * it reads the home in force on every call, and answers `false` when it cannot
 * answer at all. Declared here as a structural port so this shell shares the
 * decision without importing it from another application.
 */
export interface SearchAllAgentsPolicyPort {
  /** @returns whether a search may cover every agent of the current home */
  readonly allowsAllAgents: () => boolean;
}

/** One search the panel asked for, in product terms rather than wire terms. */
export interface SearchPageQuery {
  /** The query exactly as the document posted it. */
  readonly query: string;
  /** `true` only when both the reader asked for the widening and the policy granted it. */
  readonly allAgents: boolean;
  /** The lower date bound the document stated, exactly as posted. */
  readonly startDate?: string;
  /** The upper date bound the document stated, exactly as posted. */
  readonly endDate?: string;
}

/**
 * The search port: run one query and answer with the action's settled union.
 *
 * The wiring composes the core search action (its visibility re-check included)
 * and hands its `search` here, so this module never decodes a payload. The port
 * is a boundary all the same: a sender that throws, or answers a shape that is
 * not the settled union, becomes a failure rather than an exception.
 *
 * A restricted scope makes the port send one query per agent and merge the
 * answers, so the second arm is the shaper a multi-agent reading arrives in: the
 * rows are the merged set and `coverage` says which agents answered. The page
 * draws that coverage, so a partial answer is never presented as the whole one.
 */
export type SearchPageQuerySettled =
  | MessageSearchSettled
  | {
      readonly ok: true;
      readonly reading: MessageSearchReading & { readonly coverage: SearchPageCoverage };
    };

export type SearchPageQueryPort = (request: SearchPageQuery) => Promise<SearchPageQuerySettled>;

/** The four collaborators every forwarder needs. */
export interface SearchPageForwarderPorts {
  /** Hand one answer to the document that asked. */
  readonly sendToPanel: (message: SearchPageAnswerMessage) => void;
  /**
   * Listen for the document's messages.
   *
   * The listener receives whatever reached the panel, still unvalidated; the
   * narrowing belongs to this module.
   *
   * @param listener called once per message that reaches the document
   * @returns a function that stops the listening
   */
  readonly onPanelMessage: (listener: (raw: unknown) => void) => () => void;
  /** Where one search goes. */
  readonly searchPort: SearchPageQueryPort;
  /** The host's answer to the widening question. */
  readonly allAgentsPolicy: SearchAllAgentsPolicyPort;
}

/** The one object a host mounts. */
export interface SearchPageForwarder {
  /** Release the panel subscription and stop answering. Idempotent. */
  dispose(): void;
}

/* ------------------------------------------------------------------------- */
/* The host's sentences                                                      */
/* ------------------------------------------------------------------------- */

/** A request that names itself but carries a field this build cannot read. */
const UNREADABLE_REQUEST_TEXT = "The search request could not be read.";

/** An answer from the search port that is not the settled union. */
const UNREADABLE_ANSWER_TEXT = "The search answer could not be read.";

/** A stated widening this window was not authorized for. */
const NOT_AUTHORIZED_TEXT = "Searching every agent is not authorized for this window.";

/** A search port that threw before the engine answered anything. */
const UNSENT_TEXT = "The search request could not be sent.";

/**
 * The sentence for a failure whose port supplied none.
 *
 * The page draws the failure's sentence verbatim, so every reason needs one of
 * its own: an empty string would be a failure with nothing a reader can act on,
 * and reusing another reason's sentence would erase the distinction.
 */
const UNEXPLAINED_TEXT: Readonly<Record<SearchPageFailureReason, string>> = {
  refused: "The search was refused without a reason.",
  error: "The search failed.",
  timeout: "The search did not finish in time.",
  disconnected: "The connection to the engine is closed.",
};

/* ------------------------------------------------------------------------- */
/* Reading the panel's frames                                                */
/* ------------------------------------------------------------------------- */

/**
 * Read one value as a record.
 *
 * @param value anything a frame carried
 * @returns the record, or `null` when the value is not a non-array object
 */
function readRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;

  return value as Record<string, unknown>;
}

/**
 * Read one value as a non-blank string.
 *
 * @param value anything a frame carried
 * @returns the string, or `null` when it is not a non-blank string
 */
function readId(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/**
 * Read one value as a count.
 *
 * A count is a non-negative integer. A missing count is not read as zero: "no
 * results were dropped" and "the search port did not say" are different facts.
 *
 * @param value anything a frame carried
 * @returns the count, or `null` when the value is not one
 */
function readCount(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) return null;

  return value;
}

/** One request this module will run. */
interface SearchPageRequest {
  readonly requestId: string;
  readonly query: string;
  readonly allAgents: boolean;
  readonly startDate?: string;
  readonly endDate?: string;
}

/**
 * Read one optional date bound from a panel frame.
 *
 * Absent and blank both mean "no bound": the engine drops a frame whose date it
 * cannot parse, so an empty string is not forwarded as a condition nobody
 * stated. A present non-string is a field this build cannot read.
 *
 * @param value what the frame carried
 * @returns the bound to forward, absent, or a refusal
 */
function readDateBound(
  value: unknown,
): { readonly ok: true; readonly value: string | undefined } | { readonly ok: false } {
  if (value === undefined || value === null) return { ok: true, value: undefined };
  if (typeof value !== "string") return { ok: false };

  return { ok: true, value: value.trim() === "" ? undefined : value };
}

/**
 * What one raw panel message turned out to be.
 *
 * `refused` is a frame that names its request but carries a field this build
 * cannot read: it is answered, because a page waiting on that id would
 * otherwise keep its control disabled forever.
 */
type RequestRead =
  | { readonly kind: "request"; readonly request: SearchPageRequest }
  | { readonly kind: "refused"; readonly requestId: string };

/**
 * Read one panel message as a search request.
 *
 * Only the three members the family declares are read; unknown members are
 * ignored, because a document may carry a newer field than this build knows and
 * dropping the whole request over it would be a version check nobody asked for.
 * The kind is checked first so another family's message -- this host dispatches
 * every kind to every channel -- is answered with `null` rather than a refusal.
 *
 * @param raw whatever reached the listener, unvalidated
 * @returns the request, the refusal that can still be answered, or `null` when
 *   this message does not belong to this family or names no request
 */
function readRequest(raw: unknown): RequestRead | null {
  const record = readRecord(raw);

  if (record === null || record["kind"] !== "search.page.request") return null;

  const requestId = readId(record["requestId"]);

  // No id means nobody to answer: inventing one would answer an ask the page
  // never made, and the page would drop it anyway.
  if (requestId === null) return null;

  const query = record["query"];
  const allAgents = record["allAgents"];

  // Both are required, and neither has a fallback. Reading a missing widening as
  // `false` would be this host deciding a scope the document did not state; and
  // a query that is not a string is not a query. A frame this shape is refused
  // without a search.
  //
  // A blank query is a string, so it is forwarded: the search action refuses it
  // with its own sentence, and pre-judging it here would be a second validation
  // rule with a second wording for the same refusal.
  if (typeof query !== "string" || typeof allAgents !== "boolean") {
    return { kind: "refused", requestId };
  }

  const startDate = readDateBound(record["startDate"]);
  const endDate = readDateBound(record["endDate"]);

  if (!startDate.ok || !endDate.ok) return { kind: "refused", requestId };

  return {
    kind: "request",
    request: {
      requestId,
      query,
      allAgents,
      ...(startDate.value === undefined ? {} : { startDate: startDate.value }),
      ...(endDate.value === undefined ? {} : { endDate: endDate.value }),
    },
  };
}

/* ------------------------------------------------------------------------- */
/* Reading the search port's answer                                          */
/* ------------------------------------------------------------------------- */

/**
 * Read one list of agent ids.
 *
 * @param value anything the answer carried
 * @returns the non-blank ids, or `null` when the value is not a list of them
 */
function readIdList(value: unknown): readonly string[] | null {
  if (!Array.isArray(value)) return null;

  const ids: string[] = [];

  for (const element of value) {
    const id = readId(element);

    if (id === null) return null;

    ids.push(id);
  }

  return ids;
}

/**
 * Read one agent a multi-agent search could not cover.
 *
 * @param value one element of a coverage's `failed` list
 * @returns the failure, or `null` when it is not a readable one
 */
function readCoverageFailure(value: unknown): SearchPageCoverageFailure | null {
  const record = readRecord(value);

  if (record === null) return null;

  const agentId = readId(record["agentId"]);
  const message = record["message"];

  if (agentId === null || typeof message !== "string" || message.trim() === "") return null;

  return { agentId, message };
}

/** What one coverage field read produced. */
type CoverageRead =
  { readonly ok: true; readonly coverage: SearchPageCoverage | undefined } | { readonly ok: false };

/**
 * Read the coverage a multi-agent reading states.
 *
 * Absent coverage is a single-agent answer and stays absent. Coverage that is
 * present but unreadable refuses the whole answer: dropping it would make a
 * partial reading draw as a complete one, which is the failure this record
 * exists to prevent.
 *
 * @param value the reading's `coverage` member, if it carried one
 * @returns the coverage, its absence, or the refusal
 */
function readCoverage(value: unknown): CoverageRead {
  if (value === undefined) return { ok: true, coverage: undefined };

  const record = readRecord(value);

  if (record === null) return { ok: false };

  const requested = readIdList(record["requested"]);
  const answered = readIdList(record["answered"]);
  const rawFailed = record["failed"];

  if (requested === null || answered === null || !Array.isArray(rawFailed)) return { ok: false };

  const failed: SearchPageCoverageFailure[] = [];

  for (const element of rawFailed) {
    const failure = readCoverageFailure(element);

    if (failure === null) return { ok: false };

    failed.push(failure);
  }

  return { ok: true, coverage: { requested, answered, failed } };
}

/**
 * Whether every row of a reading can still be addressed and drawn.
 *
 * The port already decoded the engine's answer, so this step does not read the
 * wire again: it re-checks the one thing a host must not take on trust across a
 * port -- that each row still names the triple a surface needs to place and open
 * it -- and extracts the visible text from the message the row kept.
 *
 * @param value anything the port answered a reading with
 * @returns the reading, or `null` when a row cannot be read at all
 */
function readReading(value: unknown): SearchPageReading | null {
  const record = readRecord(value);

  if (record === null) return null;

  const rows = record["hits"];
  const hidden = readCount(record["hidden"]);
  const unattributed = readCount(record["unattributed"]);
  const coverage = readCoverage(record["coverage"]);

  if (!Array.isArray(rows) || hidden === null || unattributed === null || !coverage.ok) {
    return null;
  }

  const hits: SearchPageHit[] = [];
  let dropped = 0;

  for (const row of rows) {
    const read = readHit(row);

    // A row this build cannot read at all refuses the whole answer, the same way
    // the decoder refuses a result set with an element it cannot parse: a
    // silently trimmed list looks like an engine that matched less.
    if (read === null) return null;

    if (read === "unattributed") {
      dropped += 1;
      continue;
    }

    hits.push(read);
  }

  return {
    hits,
    hidden,
    unattributed: unattributed + dropped,
    ...(coverage.coverage === undefined ? {} : { coverage: coverage.coverage }),
  };
}

/**
 * Read one returned row as a drawable hit.
 *
 * The row must prove the triple a result is addressed by, exactly as the shared
 * policy re-checks it after an answer. A row that does not is dropped and
 * counted -- never shown with a guessed owner -- because a surface navigates by
 * those three ids and a row without them can neither be attributed nor opened.
 *
 * The snippet is empty when the message has no text a reader may see; keeping
 * the row is deliberate, because an empty visible text is a result with nothing
 * to show, not a result to subtract.
 *
 * @param value one element of a reading's `hits`
 * @returns the hit, the `unattributed` verdict, or `null` when the row is unreadable
 */
function readHit(value: unknown): SearchPageHit | "unattributed" | null {
  const row = readRecord(value);

  if (row === null) return null;

  // The creation time is required by the panel's own reader; a row without a
  // usable one would make the whole frame unreadable on the document side, which
  // is a failure this host should report instead of posting a frame it knows the
  // page will drop.
  const createdAt = readId(row["createdAt"]);

  if (createdAt === null) return null;

  const triple = readRecord(row["triple"]);

  if (triple === null) return "unattributed";

  const agentId = readId(triple["agentId"]);
  const conversationId = readId(triple["conversationId"]);
  const messageId = readId(triple["messageId"]);

  if (agentId === null || conversationId === null || messageId === null) {
    return "unattributed";
  }

  return {
    agentId,
    conversationId,
    messageId,
    createdAt,
    snippet: extractMessageSearchSnippet(row["raw"]).text,
  };
}

/**
 * Map one failure code onto the reason the document branches on.
 *
 * The two codes that mean "the engine (or the host's rule) refused this" keep
 * the refusal heading, so the page says it was refused rather than that it
 * failed. `TIMEOUT` and `NOT_CONNECTED` are the two client failures that are
 * not the engine's answer at all; every other code, including a failed write on
 * a live channel, is an error.
 *
 * @param code the failure code the port settled with
 * @returns the reason the panel draws
 */
function reasonOf(code: string): SearchPageFailureReason {
  switch (code) {
    case "refused":
    case "invalid-scope":
    case "all-agents-not-authorized":
      return "refused";
    case "TIMEOUT":
      return "timeout";
    case "NOT_CONNECTED":
      return "disconnected";
    default:
      return "error";
  }
}

/**
 * Read the sentence for one failure.
 *
 * The port's text is kept verbatim when it wrote one: a refusal's own words are
 * the reason a reader is reading. Only a blank sentence is replaced, because the
 * page has no fallback of its own and an empty one would be a failure with
 * nothing to act on.
 *
 * @param failure the failure record the port settled with
 * @param reason the reason the failure maps onto
 * @returns a non-empty sentence
 */
function failureText(failure: Record<string, unknown>, reason: SearchPageFailureReason): string {
  const message = failure["message"];

  if (typeof message === "string" && message.trim() !== "") return message;

  return UNEXPLAINED_TEXT[reason];
}

/**
 * Build the answer for one settled query.
 *
 * @param requestId the request this answer settles
 * @param settled whatever the search port answered with, unvalidated
 * @returns the one message to post
 */
function answerOf(requestId: string, settled: unknown): SearchPageAnswerMessage {
  const record = readRecord(settled);

  if (record === null || typeof record["ok"] !== "boolean") {
    return failed(requestId, "error", UNREADABLE_ANSWER_TEXT);
  }

  if (record["ok"]) {
    const reading = readReading(record["reading"]);

    return reading === null
      ? failed(requestId, "error", UNREADABLE_ANSWER_TEXT)
      : { kind: "search.page.result", requestId, reading };
  }

  const failure = readRecord(record["failure"]);
  const code = failure === null ? null : readId(failure["code"]);

  if (failure === null || code === null) {
    return failed(requestId, "error", UNREADABLE_ANSWER_TEXT);
  }

  const reason = reasonOf(code);

  return failed(requestId, reason, failureText(failure, reason));
}

/**
 * Build one failure answer.
 *
 * @param requestId the request this failure settles
 * @param reason the reason the document branches on
 * @param message a non-empty sentence
 * @returns the message to post
 */
function failed(
  requestId: string,
  reason: SearchPageFailureReason,
  message: string,
): SearchPageFailedMessage {
  return { kind: "search.page.failed", requestId, reason, message };
}

/* ------------------------------------------------------------------------- */
/* The forwarder                                                             */
/* ------------------------------------------------------------------------- */

/**
 * Build the host forwarder for one search document.
 *
 * The subscription is installed here rather than by the caller so a document
 * that is replaced or disposed cannot leave a listener answering for it.
 *
 * @param ports the panel channel, the search port and the widening policy
 * @returns the one object the host mounts
 */
export function createSearchPageForwarder(ports: SearchPageForwarderPorts): SearchPageForwarder {
  /** The request the document is waiting for, or `null` when it waits for none. */
  let asked: string | null = null;

  /** `true` after disposal, so no late answer posts into a released panel. */
  let closed = false;

  /**
   * Post one answer, without letting a released panel throw into the search
   * flow. A disposed panel refuses every message; there is nothing to retry.
   *
   * @param message the answer to post
   */
  function post(message: SearchPageAnswerMessage): void {
    try {
      ports.sendToPanel(message);
    } catch {
      // A disposed panel is a panel with no document: the answer has nowhere to
      // go, and the failure is not one the search flow can act on.
    }
  }

  /**
   * Whether the policy grants the widening this request stated.
   *
   * A port that throws is a refusal, never a grant: an unanswerable policy must
   * not widen a search.
   *
   * @returns `true` only for an explicit grant
   */
  function allowsAllAgents(): boolean {
    try {
      return ports.allAgentsPolicy.allowsAllAgents() === true;
    } catch {
      return false;
    }
  }

  /**
   * Apply one settled answer, if it still answers the waited-for request.
   *
   * @param requestId the request the answer names
   * @param answer the answer to post
   */
  function settle(requestId: string, answer: SearchPageAnswerMessage): void {
    if (closed || asked !== requestId) return;

    // The request is answered, so a second copy of the same answer is not news
    // either, and the next request starts with a clean slate.
    asked = null;

    post(answer);
  }

  /**
   * Run one search and answer for it.
   *
   * @param request the request to run
   */
  async function run(request: SearchPageRequest): Promise<void> {
    let settled: unknown;

    try {
      settled = await ports.searchPort({
        query: request.query,
        allAgents: request.allAgents,
        ...(request.startDate === undefined ? {} : { startDate: request.startDate }),
        ...(request.endDate === undefined ? {} : { endDate: request.endDate }),
      });
    } catch {
      settle(request.requestId, failed(request.requestId, "error", UNSENT_TEXT));

      return;
    }

    settle(request.requestId, answerOf(request.requestId, settled));
  }

  /**
   * Take one raw message from the document.
   *
   * Every branch that has an id to answer does so: the document mints one id per
   * search and waits for that id, so a dropped request is a control that never
   * comes back.
   *
   * @param raw one message from the panel, unvalidated
   */
  function receive(raw: unknown): void {
    if (closed) return;

    const read = readRequest(raw);

    if (read === null) return;

    if (read.kind === "refused") {
      post(failed(read.requestId, "error", UNREADABLE_REQUEST_TEXT));

      return;
    }

    const request = read.request;

    // The same request arriving twice while it is in flight is one ask: starting
    // the search again would be a second engine scan nobody asked for.
    if (asked === request.requestId) return;

    // The newest request is the one the document waits for, so the previous
    // request's answer -- when it arrives -- is dropped by `settle`.
    asked = request.requestId;

    // A stated widening this window was not granted is refused outright rather
    // than narrowed: narrowing would paint narrow results under a query the
    // reader asked to widen, which is a lie the page cannot detect.
    if (request.allAgents && !allowsAllAgents()) {
      post(failed(request.requestId, "refused", NOT_AUTHORIZED_TEXT));

      return;
    }

    void run(request);
  }

  const unsubscribe = ports.onPanelMessage(receive);

  return {
    dispose(): void {
      if (closed) return;

      closed = true;
      asked = null;

      try {
        unsubscribe();
      } catch {
        // A panel that is already disposed may refuse the teardown; there is
        // nothing left to release.
      }
    },
  };
}
