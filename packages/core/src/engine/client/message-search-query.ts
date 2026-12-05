/**
 * The message search request: the wire vocabulary, the bounds, and the pure
 * translation from a product-level search into the body its transport sends.
 *
 * ## What the wire says, and what follows from it
 *
 * Two wire facts decide this module:
 *
 * 1. **Scope is mandatory, or widened explicitly.** A request is answered only
 *    when it names `runtime.agent_id` or asks for every agent with
 *    `all_agents: true`. A request that names neither is refused with an
 *    `invalid_scope:` answer. `all_agents` is never inferred from a missing
 *    agent id: omitted means "not asked for", and this module will not build an
 *    unscoped request at all - the handler would refuse it, so sending it would
 *    cost a round trip to learn a fact the caller already knew.
 * 2. **A malformed frame is dropped without an answer.** The engine's inbound
 *    guard rejects a limit that is not a non-negative safe integer, a mode
 *    outside the three-name vocabulary, a date `Date.parse` cannot read, and an
 *    empty id string - and a rejected frame never reaches the handler, so no
 *    response is sent and the client sees a timeout. Every one of those rules is
 *    therefore checked here before the send, not learned from a timeout.
 *
 * ## Product rules, and where they are stricter than the engine
 *
 * - **An empty query is refused.** The backend answers `[]` for one; a surface
 *   has nothing to show and no reason to scan, so the request stops here.
 * - **Dates are validated and ordered.** The backend ignores a bound it cannot
 *   parse, which would silently widen the search to everything; an unreadable
 *   bound and a reversed pair are refused before the send instead.
 * - **The default limit is the terminal's 10, and the ceiling is 100.** The
 *   engine's own default is 100; the surface sends its page size explicitly so
 *   a page's result count cannot drift with the engine default. An
 *   out-of-range value is clamped, a non-integer is truncated, and a value that
 *   is not a number is refused - the guard would drop the frame otherwise.
 * - **The mode vocabulary is forwarded, not narrowed.** `vector`/`hybrid` are
 *   well-formed requests the shipped backend refuses with its own explanation;
 *   forwarding them keeps that sentence (and any future backend) reachable.
 *   An unknown mode is a malformed frame and is refused here.
 *
 * ## The two readers at the bottom
 *
 * Reading an untrusted value is the same operation on both sides of one search,
 * so the response decoder imports these readers instead of writing a second
 * definition of "a non-empty string". The request builders use the same two, and
 * the bounds they enforce live here beside them.
 *
 * No command id, frame id or frame type appears below: the injected transport
 * owns framing, `type` and `request_id`. What this module produces is the command
 * body plus its `runtime` object.
 */

/* ------------------------------------------------------------------------- */
/* Reading untrusted data                                                    */
/* ------------------------------------------------------------------------- */

/**
 * Longest agent, conversation or message id this module forwards or reads.
 *
 * Ids are opaque here; the bound exists so a truncated or hostile value cannot
 * become a filter term or a table cell. The response decoder enforces the same
 * ceiling on the ids it reads.
 */
export const MESSAGE_SEARCH_MAX_ID_CHARS = 256;

/**
 * Longest date bound this module forwards or reads.
 *
 * `64` is room for an ISO 8601 instant with a zone and an offset. The value is
 * never converted: the engine owns what a date means, and this module only
 * proves it parses and that the pair is ordered.
 */
export const MESSAGE_SEARCH_MAX_DATE_CHARS = 64;

/**
 * A plain record, or `null`.
 *
 * A reply is untrusted data: an array, a primitive or a function is one
 * unreadable answer, never a crash in the caller. The caller's own request gets
 * the same treatment, because a form can hand over a value TypeScript did not
 * see built.
 *
 * @param value the value to narrow
 * @returns the record, or `null`
 */
export function readRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * A non-empty, length-bounded string, or `null`.
 *
 * Whitespace-only values are refused: a blank query has nothing to search for
 * and a blank id is a missing id with a different spelling. The value is
 * returned as sent - trimming a query would change what it means.
 *
 * @param value the value to read
 * @param max the length ceiling, inclusive
 * @returns the string, or `null`
 */
export function readText(value: unknown, max: number): string | null {
  return typeof value === "string" && value.trim() !== "" && value.length <= max ? value : null;
}

/* ------------------------------------------------------------------------- */
/* Vocabulary and bounds                                                     */
/* ------------------------------------------------------------------------- */

/**
 * Every search mode the wire accepts.
 *
 * The three names are the engine's own vocabulary. `vector` and `hybrid` are
 * listed even though the shipped local backend refuses them: an unsupported but
 * well-formed mode is the backend's judgement to report, while an unknown name
 * is a malformed frame the engine would drop silently.
 */
export const MESSAGE_SEARCH_MODES = ["fts", "vector", "hybrid"] as const;

/** One wire-legal search mode. */
export type MessageSearchMode = (typeof MESSAGE_SEARCH_MODES)[number];

/**
 * The mode a request that omits one runs with.
 *
 * `fts` on purpose: the local backend refuses the other two, so a wider default
 * would fail the first search of every local session.
 */
export const MESSAGE_SEARCH_DEFAULT_MODE: MessageSearchMode = "fts";

/** The page size a request that omits one is sent with; the terminal's default. */
export const MESSAGE_SEARCH_DEFAULT_LIMIT = 10;

/** The most results one surface may ask for. */
export const MESSAGE_SEARCH_MAX_LIMIT = 100;

/** The fewest results one surface may ask for. */
export const MESSAGE_SEARCH_MIN_LIMIT = 1;

/**
 * Longest query this module forwards.
 *
 * A client-side transport bound, not an engine rule: the wire states no query
 * ceiling, and the bound only stops a hostile or accidental value from riding
 * along on a request.
 */
export const MESSAGE_SEARCH_MAX_QUERY_CHARS = 4096;

/* ------------------------------------------------------------------------- */
/* What the caller states                                                    */
/* ------------------------------------------------------------------------- */

/** The caller's own runtime, in the same terms the rest of the client uses. */
export interface MessageSearchCallerScope {
  /**
   * The agent the caller is acting as. Required unless `allAgents` is `true`;
   * a blank value is refused rather than sent as an unsearchable scope.
   */
  readonly agentId?: string;
  /**
   * The caller's own conversation, sent as `runtime.conversation_id` for family
   * consistency. It is **not** a filter: the search is not conversation-scoped
   * on the wire, and narrowing needs {@link MessageSearchRequest.conversationId}.
   */
  readonly conversationId?: string;
}

/** One search, in product terms rather than wire terms. */
export interface MessageSearchRequest {
  /** Free text to search for. A blank or whitespace-only value is refused. */
  readonly query: string;
  /** Omitted means {@link MESSAGE_SEARCH_DEFAULT_MODE}. */
  readonly searchMode?: MessageSearchMode;
  /** Omitted means {@link MESSAGE_SEARCH_DEFAULT_LIMIT}; clamped to the bounds. */
  readonly limit?: number;
  /** Lower bound, forwarded unparsed once it parses. */
  readonly startDate?: string;
  /** Upper bound, forwarded unparsed once it parses. */
  readonly endDate?: string;
  /** The caller's runtime; an agent is required unless `allAgents` is `true`. */
  readonly runtime?: MessageSearchCallerScope;
  /** Narrow the search to one conversation; the one filter that also narrows. */
  readonly conversationId?: string;
  /**
   * Explicit opt-in to search every agent.
   *
   * Only a literal `true` reaches the wire, and the host must also authorize the
   * widening. Omitting the member never means "all agents", whatever the runtime
   * scope looks like.
   */
  readonly allAgents?: boolean;
}

/* ------------------------------------------------------------------------- */
/* What travels to the transport                                             */
/* ------------------------------------------------------------------------- */

/** The runtime object as the command's wire spells it. */
export interface MessageSearchRuntimeScope {
  /** Absent when the request is authorized to search every agent. */
  readonly agent_id?: string;
  /** The caller's current conversation, when the caller is in one. */
  readonly conversation_id?: string;
}

/**
 * One command body plus its runtime, ready for the host's transport.
 *
 * `type` and `request_id` are deliberately absent: framing and correlation
 * belong to the transport (and to the capability registration the wiring will
 * add), exactly as `CommandRequest` keeps them out of a body.
 *
 * `all_agents` is typed as the literal `true` rather than `boolean`: a `false`
 * value is not a narrower search, it is an absent widening, and this type cannot
 * express it being sent.
 */
export interface MessageSearchWireRequest {
  readonly runtime: MessageSearchRuntimeScope;
  readonly query: string;
  readonly search_mode: MessageSearchMode;
  readonly limit: number;
  readonly start_date?: string;
  readonly end_date?: string;
  readonly conversation_id?: string;
  readonly all_agents?: true;
}

/* ------------------------------------------------------------------------- */
/* Building the request                                                      */
/* ------------------------------------------------------------------------- */

/** Why a request could not be built. */
export type MessageSearchBuildReason =
  | "query"
  | "mode"
  | "limit"
  | "date"
  | "date-order"
  | "runtime"
  | "agent"
  | "conversation"
  | "all-agents"
  | "scope";

/** One build either produced a request or names the field it could not accept. */
export type MessageSearchBuild =
  | { readonly ok: true; readonly request: MessageSearchWireRequest }
  | { readonly ok: false; readonly reason: MessageSearchBuildReason };

/** One optional text field: given and readable, absent, or unreadable. */
type OptionalText =
  { readonly ok: true; readonly value: string | undefined } | { readonly ok: false };

/**
 * Read one optional text field.
 *
 * @param value the caller's value
 * @param max the length ceiling
 * @returns the value, `undefined` when it was not given, or `{ok: false}`
 */
function readOptionalText(value: unknown, max: number): OptionalText {
  if (value === undefined) {
    return { ok: true, value: undefined };
  }

  const text = readText(value, max);

  return text === null ? { ok: false } : { ok: true, value: text };
}

/** One optional date bound: given and parseable, absent, or unreadable. */
type OptionalDate =
  { readonly ok: true; readonly value: string | undefined } | { readonly ok: false };

/**
 * Read one optional date bound.
 *
 * A bound the backend cannot parse is refused here because the backend would
 * *ignore* it and return matches outside the range the caller asked for.
 *
 * @param value the caller's value
 * @returns the value, `undefined` when it was not given, or `{ok: false}`
 */
function readOptionalDate(value: unknown): OptionalDate {
  if (value === undefined) {
    return { ok: true, value: undefined };
  }

  if (typeof value !== "string" || value.length > MESSAGE_SEARCH_MAX_DATE_CHARS) {
    return { ok: false };
  }

  return Number.isFinite(Date.parse(value)) ? { ok: true, value } : { ok: false };
}

/** One optional limit, after clamping. */
type OptionalLimit = { readonly ok: true; readonly value: number } | { readonly ok: false };

/**
 * Read the limit and clamp it into the surface's range.
 *
 * The wire guard accepts only non-negative safe integers, and a value outside
 * that set is dropped without an answer. A number that is merely out of the
 * surface's range is clamped (the caller gets the nearest legal page size); a
 * value that is not a finite number at all is refused, because there is no
 * nearest legal page size to guess.
 *
 * @param value the caller's value
 * @returns the clamped page size, or `{ok: false}`
 */
function readOptionalLimit(value: unknown): OptionalLimit {
  if (value === undefined) {
    return { ok: true, value: MESSAGE_SEARCH_DEFAULT_LIMIT };
  }

  if (typeof value !== "number" || !Number.isFinite(value)) {
    return { ok: false };
  }

  const truncated = Math.trunc(value);
  const clamped = Math.min(MESSAGE_SEARCH_MAX_LIMIT, Math.max(MESSAGE_SEARCH_MIN_LIMIT, truncated));

  return { ok: true, value: clamped };
}

/** One optional mode: a wire-legal name, absent, or unreadable. */
type OptionalMode =
  { readonly ok: true; readonly value: MessageSearchMode } | { readonly ok: false };

/**
 * Read the mode, defaulting to `fts`.
 *
 * @param value the caller's value
 * @returns the mode, or `{ok: false}` for a name outside the vocabulary
 */
function readOptionalMode(value: unknown): OptionalMode {
  if (value === undefined) {
    return { ok: true, value: MESSAGE_SEARCH_DEFAULT_MODE };
  }

  return typeof value === "string" && (MESSAGE_SEARCH_MODES as readonly string[]).includes(value)
    ? { ok: true, value: value as MessageSearchMode }
    : { ok: false };
}

/** One optional boolean, strictly read. */
type OptionalBoolean = { readonly ok: true; readonly value: boolean } | { readonly ok: false };

/**
 * Read an optional boolean.
 *
 * Non-boolean truthiness is refused rather than coerced: `"yes"` is a caller bug,
 * and coercing it would silently widen a search.
 *
 * @param value the caller's value
 * @returns the boolean, or `{ok: false}`
 */
function readOptionalBoolean(value: unknown): OptionalBoolean {
  if (value === undefined) {
    return { ok: true, value: false };
  }

  return typeof value === "boolean" ? { ok: true, value } : { ok: false };
}

/**
 * Turn one product-level search into the command body its transport sends.
 *
 * Pure: every refusal is decided here, before anything leaves the process, and a
 * refusal names the field that could not be accepted so a form can point at it.
 *
 * @param request the caller's search
 * @returns the wire request, or the field that was refused
 */
export function buildMessageSearchRequest(request: MessageSearchRequest): MessageSearchBuild {
  const record = readRecord(request);

  if (record === null) {
    return { ok: false, reason: "query" };
  }

  const query = readText(record["query"], MESSAGE_SEARCH_MAX_QUERY_CHARS);

  if (query === null) {
    return { ok: false, reason: "query" };
  }

  const mode = readOptionalMode(record["searchMode"]);

  if (!mode.ok) {
    return { ok: false, reason: "mode" };
  }

  const limit = readOptionalLimit(record["limit"]);

  if (!limit.ok) {
    return { ok: false, reason: "limit" };
  }

  const startDate = readOptionalDate(record["startDate"]);
  const endDate = readOptionalDate(record["endDate"]);

  if (!startDate.ok || !endDate.ok) {
    return { ok: false, reason: "date" };
  }

  if (
    startDate.value !== undefined &&
    endDate.value !== undefined &&
    Date.parse(startDate.value) > Date.parse(endDate.value)
  ) {
    return { ok: false, reason: "date-order" };
  }

  const allAgents = readOptionalBoolean(record["allAgents"]);

  if (!allAgents.ok) {
    return { ok: false, reason: "all-agents" };
  }

  const runtimeRaw = record["runtime"];

  if (runtimeRaw !== undefined && readRecord(runtimeRaw) === null) {
    return { ok: false, reason: "runtime" };
  }

  const runtimeRecord = readRecord(runtimeRaw) ?? {};
  const agentId = readOptionalText(runtimeRecord["agentId"], MESSAGE_SEARCH_MAX_ID_CHARS);

  if (!agentId.ok) {
    return { ok: false, reason: "agent" };
  }

  // The one security decision this module makes on the request side: an
  // unscoped request is never sent, and a missing agent is never read as
  // "every agent". The engine would refuse it; stopping here keeps the
  // refusal local and machine-readable.
  if (!allAgents.value && agentId.value === undefined) {
    return { ok: false, reason: "scope" };
  }

  const runtimeConversation = readOptionalText(
    runtimeRecord["conversationId"],
    MESSAGE_SEARCH_MAX_ID_CHARS,
  );

  if (!runtimeConversation.ok) {
    return { ok: false, reason: "conversation" };
  }

  const conversationId = readOptionalText(record["conversationId"], MESSAGE_SEARCH_MAX_ID_CHARS);

  if (!conversationId.ok) {
    return { ok: false, reason: "conversation" };
  }

  return {
    ok: true,
    request: {
      runtime: {
        ...(agentId.value === undefined ? {} : { agent_id: agentId.value }),
        ...(runtimeConversation.value === undefined
          ? {}
          : { conversation_id: runtimeConversation.value }),
      },
      query,
      search_mode: mode.value,
      limit: limit.value,
      ...(startDate.value === undefined ? {} : { start_date: startDate.value }),
      ...(endDate.value === undefined ? {} : { end_date: endDate.value }),
      ...(conversationId.value === undefined ? {} : { conversation_id: conversationId.value }),
      ...(allAgents.value ? { all_agents: true as const } : {}),
    },
  };
}
