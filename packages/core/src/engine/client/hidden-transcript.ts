/**
 * Hidden conversations: the read-only list and transcript both shells share.
 *
 * ## What a hidden conversation is
 *
 * The engine keeps a second, invisible set of conversations per agent - records
 * produced by the background reflection and dream paths - and lists them only
 * when the query asks for them. They are immutable in every way that matters:
 * the engine refuses a message, a runtime start and a topic mark on one. It does
 * **not** refuse a rename or an unhide, and it does not scope a read to the
 * connection, so the read-only promise on this surface is kept by the surface
 * having no write verb at all rather than by a disabled control.
 *
 * ## The three rules this module enforces
 *
 * - **The list is asked for by agent, always.** The engine filters by the
 *   `agent_id` in the query and applies no connection-level scope, so a query
 *   without one would list every agent's records. There is no unscoped call here:
 *   the agent id is the request, and a missing one is refused before anything is
 *   sent.
 * - **Every row is checked before it is returned.** A row that names another
 *   agent, is not flagged hidden, or is the built-in `default` conversation means
 *   the filter was not applied the way it was asked for. The whole answer is
 *   refused rather than filtered, because a partially filtered list is a list
 *   nobody asked for.
 * - **The transcript is read only after the record proves its identity.** A
 *   retrieve is not agent-scoped either, so the id in the URL is not evidence
 *   that the record belongs to this agent or is even hidden. One retrieve
 *   decides both, and no page request is made unless it passed.
 *
 * ## Why the page is handed back unparsed
 *
 * The content model that turns messages into blocks lives above the wire layer
 * and is shared with the live transcript. Handing the answer back untouched means
 * the host passes it to the same mapper it already uses for an ordinary history
 * page, so a hidden page and a live page cannot be parsed by two different
 * readers that then disagree about the same message.
 *
 * ## Bounded
 *
 * Every request carries its family's ceiling from the timeout table and one page
 * size, so a large or slow answer becomes one bounded read rather than an
 * unbounded one. Nothing here is stateful: two reads of the same record are two
 * questions, and a late answer from an earlier agent cannot be applied to a later
 * selection by this module, because every answer carries the agent and
 * conversation it is about.
 */

import type { CapabilityInput, CapabilityName } from "@haruyuki/protocol";

import { asRecord, readString } from "../../merge/envelope.js";
import type { EngineClientError, EngineClientErrorCode } from "./errors";
import { defaultTimeoutMs } from "./timeouts";
import type { CommandRequest, CommandResult } from "./types";

/* ------------------------------------------------------------------------- */
/* Capabilities and bounds                                                   */
/* ------------------------------------------------------------------------- */

/** The list, filtered by the query rather than by the connection. */
const CONVERSATION_LIST = "conversation.list" satisfies CapabilityName;

/** The unscoped record read that proves a hidden identity. */
const CONVERSATION_GET = "conversation.get" satisfies CapabilityName;

/** The unscoped page read; messages carry no agent, which is why the order is fixed. */
const MESSAGE_LIST = "message.list" satisfies CapabilityName;

/**
 * How many records one list answer may carry.
 *
 * The engine's own default would return twenty rows and silently stop, which
 * reads as "that is all of them". Fifty is one screen of records and is asked for
 * explicitly, so a short page is the engine's answer and not a default this build
 * forgot to set.
 */
export const HIDDEN_LIST_LIMIT = 50;

/** How many messages one transcript page may carry, newest page first. */
export const HIDDEN_TRANSCRIPT_LIMIT = 50;

/** Longest id this module forwards; ids are opaque and are only bounded. */
export const HIDDEN_MAX_ID_CHARS = 256;

/**
 * The built-in conversation every agent has.
 *
 * It is excluded from every list the engine serves and can never be hidden, so a
 * row or a request naming it means the filter or the caller was not what this
 * module asked for. It is refused as "not hidden" rather than read.
 */
const BUILT_IN_CONVERSATION_ID = "default";

/* ------------------------------------------------------------------------- */
/* Results                                                                   */
/* ------------------------------------------------------------------------- */

/**
 * This module's own refusals, plus the engine client's codes unchanged.
 *
 * A read-only surface has no phases to attribute a failure to: the surface either
 * has a record or is told why not, and the engine's own code is already the most
 * precise thing the caller can branch on.
 */
export const HIDDEN_FAILURE_CODES = [
  /** The request carried no usable agent id, or no conversation id. */
  "invalid-request",
  /** The record exists but is not a hidden record of this agent. */
  "not-hidden",
  /** The engine answered about a pair this caller did not ask about. */
  "scope-mismatch",
  /** A list answer carried more rows than the one page it was asked for. */
  "oversized-answer",
  /** An answer arrived that this build could not read. */
  "unreadable-answer",
] as const;

/** One classification a caller can branch on. */
export type HiddenFailureCode = (typeof HIDDEN_FAILURE_CODES)[number] | EngineClientErrorCode;

/**
 * One failed read.
 *
 * `message` is always a sentence: the engine's own when it wrote one, this
 * module's otherwise. It is for a reader, never for control flow - branch on
 * `code`.
 */
export interface HiddenFailure {
  /** The classification. */
  readonly code: HiddenFailureCode;
  /** The engine's sentence, or this module's account of the refusal. */
  readonly message: string;
}

/** One record, with the fields the engine reported and no fallbacks composed. */
export interface HiddenConversationView {
  /** The engine's conversation id. */
  readonly id: string;
  /** The agent the record belongs to, as the engine named it on the row. */
  readonly agentId: string;
  /** The engine's own summary, or `null` when it sent none. */
  readonly title: string | null;
  /** The engine's `updated_at`, or `null` when not reported. */
  readonly updatedAt: string | null;
  /** The engine's `last_message_at`, or `null` when not reported. */
  readonly lastMessageAt: string | null;
  /**
   * The engine's `context_message_count`, or `null` when not reported.
   *
   * This is the in-context count, not the number of messages the record holds:
   * the wire reports no total, and labelling this one as the total would draw a
   * number that is wrong for any record that has been compacted.
   */
  readonly contextMessageCount: number | null;
}

/** The answer to one hidden-record list. */
export type HiddenListSettled =
  | {
      readonly ok: true;
      /** The agent that was asked about; an answer for another one must be dropped. */
      readonly agentId: string;
      /** The records, in the engine's order. */
      readonly conversations: readonly HiddenConversationView[];
    }
  | { readonly ok: false; readonly failure: HiddenFailure };

/** The answer to one hidden-record read. */
export type HiddenTranscriptSettled =
  | {
      readonly ok: true;
      /** The agent that was asked about; an answer for another one must be dropped. */
      readonly agentId: string;
      /** The record that was read, echoed so a late answer can be discarded. */
      readonly conversationId: string;
      /** The confirmed hidden record, with its engine-reported fields. */
      readonly conversation: HiddenConversationView;
      /**
       * The `message.list` answer, untouched.
       *
       * The caller reads it with the same page mapper the live transcript uses.
       * It names no conversation on the wire, so the binding is the request's own
       * id, which the identity check above already proved.
       */
      readonly page: unknown;
    }
  | { readonly ok: false; readonly failure: HiddenFailure };

/* ------------------------------------------------------------------------- */
/* Ports                                                                     */
/* ------------------------------------------------------------------------- */

/**
 * What this module needs from its owner.
 *
 * The three capabilities it uses are unscoped on the wire, so the host sends them
 * on whichever connection it sends unscoped commands; there is no `runtime` on
 * any request here. Structural on purpose: the frozen `Channel`'s `send`
 * satisfies it, and so does a test double that records what it was asked.
 */
export interface HiddenTranscriptPorts {
  readonly send: (request: CommandRequest) => Promise<CommandResult>;
}

/** The two read-only actions a settings surface mounts. */
export interface HiddenTranscriptActions {
  /** List the hidden records of exactly one agent. */
  readonly list: (request: HiddenListRequest) => Promise<HiddenListSettled>;
  /** Read one hidden record of exactly one agent. */
  readonly read: (request: HiddenReadRequest) => Promise<HiddenTranscriptSettled>;
}

/** One list request. There is no form of it without an agent. */
export interface HiddenListRequest {
  /** The agent whose records are asked about. Never empty. */
  readonly agentId: string;
}

/** One transcript request. */
export interface HiddenReadRequest {
  /** The agent the record must belong to. Never empty. */
  readonly agentId: string;
  /** The record to read. Never empty, and never the built-in conversation. */
  readonly conversationId: string;
}

/* ------------------------------------------------------------------------- */
/* Requests                                                                  */
/* ------------------------------------------------------------------------- */

/** The list query's type, taken from the capability row rather than restated. */
type ConversationListQuery = NonNullable<CapabilityInput<"conversation.list">["query"]>;

/** The page query's type, taken from the same place. */
type MessageListQuery = NonNullable<CapabilityInput<"message.list">["query"]>;

/**
 * The one list request this module builds.
 *
 * Both filters are written here and nowhere else: `agent_id` because the engine
 * applies no connection scope, and `hidden_only` because the alternative
 * (`include_hidden`) would mix the agent's ordinary conversations into a surface
 * that promises only the hidden ones.
 *
 * @param agentId the agent whose records are asked about
 * @returns the request, unscoped and with an explicit page size
 */
function listRequest(agentId: string): CommandRequest {
  const query: ConversationListQuery = {
    agent_id: agentId,
    hidden_only: true,
    limit: HIDDEN_LIST_LIMIT,
  };

  const body: CapabilityInput<"conversation.list"> = { query };

  return {
    capability: CONVERSATION_LIST,
    body: { ...body },
    timeoutMs: defaultTimeoutMs(CONVERSATION_LIST),
  };
}

/**
 * The one identity request: an unscoped retrieve by id.
 *
 * @param conversationId the record the caller wants to read
 * @returns the request
 */
function identityRequest(conversationId: string): CommandRequest {
  const body: CapabilityInput<"conversation.get"> = { conversation_id: conversationId };

  return {
    capability: CONVERSATION_GET,
    body: { ...body },
    timeoutMs: defaultTimeoutMs(CONVERSATION_GET),
  };
}

/**
 * The one page request: newest first, so a page carries the latest messages.
 *
 * `order` is stated rather than left to the engine's default, because the mapper
 * that reads the answer reverses it: a default the engine could change would
 * silently turn a transcript upside down.
 *
 * @param conversationId the record whose page is asked for
 * @returns the request
 */
function pageRequest(conversationId: string): CommandRequest {
  const query: MessageListQuery = { limit: HIDDEN_TRANSCRIPT_LIMIT, order: "desc" };

  const body: CapabilityInput<"message.list"> = { conversation_id: conversationId, query };

  return {
    capability: MESSAGE_LIST,
    body: { ...body },
    timeoutMs: defaultTimeoutMs(MESSAGE_LIST),
  };
}

/* ------------------------------------------------------------------------- */
/* Reading an answer                                                         */
/* ------------------------------------------------------------------------- */

/** A sentence for a refusal this module decided on, never the engine's. */
const INVALID_REQUEST = "The request is missing the agent id or the conversation id to read.";

/** A sentence for a record that is not a hidden record of this agent. */
const NOT_HIDDEN = "That conversation is not a hidden record of this agent.";

/** A sentence for an answer about another pair. */
const SCOPE_MISMATCH = "The engine answered about another agent's conversation.";

/** A sentence for a list that carried more rows than were asked for. */
const OVERSIZED = "The engine answered with more records than the page asked for.";

/** A sentence for an answer this build could not read. */
const UNREADABLE = "The engine's answer could not be read.";

/** A non-empty string of at most `max` characters, or `null`. */
function boundedText(value: unknown, max: number): string | null {
  return typeof value === "string" && value !== "" && value.length <= max ? value : null;
}

/** The request as a record, or `null`; a throwing proxy is a refusal, not a crash. */
function recordOf(request: unknown): Record<string, unknown> | null {
  try {
    return asRecord(request);
  } catch {
    return null;
  }
}

/** One failure, from this module's own refusals. */
function refused(code: HiddenFailureCode, message: string): HiddenFailure {
  return { code, message };
}

/** One failure, from an engine client error: the engine's own words when it wrote any. */
function engineRefused(error: EngineClientError): HiddenFailure {
  return { code: error.code, message: error.engineText ?? error.detail };
}

/** One row's reading: a confirmed view, or the reason the row cannot be shown. */
type RowReading =
  | { readonly outcome: "row"; readonly view: HiddenConversationView }
  | { readonly outcome: "refused"; readonly failure: HiddenFailure };

/**
 * The `conversations` member of a list answer, or `null` when it is not a list.
 *
 * Read defensively because the value came off the wire: a member that is missing,
 * mistyped or behind a property that throws is one refusal, never a crash in a
 * settings panel.
 *
 * @param data the answer's decoded payload
 * @returns the rows, or `null`
 */
function rowsOf(data: unknown): readonly unknown[] | null {
  try {
    const payload = asRecord(data);
    const rows = payload === null ? null : payload["conversations"];

    return Array.isArray(rows) ? rows : null;
  } catch {
    return null;
  }
}

/**
 * The `conversation` member of a retrieve answer, or `null`.
 *
 * @param data the answer's decoded payload
 * @returns the record as sent, or `null`
 */
function retrievedOf(data: unknown): unknown {
  try {
    const payload = asRecord(data);
    const retrieved = payload === null ? null : payload["conversation"];

    return retrieved === undefined ? null : retrieved;
  } catch {
    return null;
  }
}

/**
 * Read one record row and check the identity it claims.
 *
 * The rules run in a fixed order - readable, then hidden, then this agent's - so
 * the code a caller sees is the first rule the row broke, and the built-in
 * conversation is refused as "not hidden" because that is what it is: the one
 * conversation the engine never lists as hidden.
 *
 * @param raw the row as the engine sent it
 * @param agentId the agent the caller asked about
 * @returns the confirmed view, or the refusal
 */
function rowOf(raw: unknown, agentId: string): RowReading {
  try {
    const row = asRecord(raw);

    if (row === null) {
      return { outcome: "refused", failure: refused("unreadable-answer", UNREADABLE) };
    }

    const id = boundedText(row["id"], HIDDEN_MAX_ID_CHARS);

    if (id === null) {
      return { outcome: "refused", failure: refused("unreadable-answer", UNREADABLE) };
    }

    if (row["hidden"] !== true || id === BUILT_IN_CONVERSATION_ID) {
      return { outcome: "refused", failure: refused("not-hidden", NOT_HIDDEN) };
    }

    if (row["agent_id"] !== agentId) {
      return { outcome: "refused", failure: refused("scope-mismatch", SCOPE_MISMATCH) };
    }

    const count = row["context_message_count"];

    return {
      outcome: "row",
      view: {
        id,
        agentId,
        title: readString(row["summary"]),
        updatedAt: readString(row["updated_at"]),
        lastMessageAt: readString(row["last_message_at"]),
        contextMessageCount:
          typeof count === "number" && Number.isInteger(count) && count >= 0 ? count : null,
      },
    };
  } catch {
    return { outcome: "refused", failure: refused("unreadable-answer", UNREADABLE) };
  }
}

/* ------------------------------------------------------------------------- */
/* The actions                                                               */
/* ------------------------------------------------------------------------- */

/**
 * Build the two read-only hidden-record actions over one host's sender.
 *
 * There is no hide, unhide, rename or delete verb, and that is the product
 * boundary: the engine allows a hidden record to be renamed and unhidden, so only
 * the absence of the action keeps this surface read-only. A disabled control
 * would still be a promise.
 *
 * @param ports the host's sender
 * @returns the two actions a settings surface mounts
 */
export function createHiddenTranscripts(ports: HiddenTranscriptPorts): HiddenTranscriptActions {
  return {
    list: async (request) => {
      const record = recordOf(request);
      const agentId = record === null ? null : boundedText(record["agentId"], HIDDEN_MAX_ID_CHARS);

      if (agentId === null) {
        return { ok: false, failure: refused("invalid-request", INVALID_REQUEST) };
      }

      const answer = await ports.send(listRequest(agentId));

      if (!answer.ok) {
        return { ok: false, failure: engineRefused(answer.error) };
      }

      const rows = rowsOf(answer.data);

      if (rows === null) {
        return { ok: false, failure: refused("unreadable-answer", UNREADABLE) };
      }

      if (rows.length > HIDDEN_LIST_LIMIT) {
        return { ok: false, failure: refused("oversized-answer", OVERSIZED) };
      }

      const conversations: HiddenConversationView[] = [];
      const seen = new Set<string>();

      for (const row of rows) {
        const reading = rowOf(row, agentId);

        if (reading.outcome === "refused") {
          return { ok: false, failure: reading.failure };
        }

        // A duplicate id would draw one record twice and give the surface two
        // selection keys for one record; the answer is not the list that was
        // asked for, so it is refused rather than de-duplicated.
        if (seen.has(reading.view.id)) {
          return { ok: false, failure: refused("unreadable-answer", UNREADABLE) };
        }

        seen.add(reading.view.id);
        conversations.push(reading.view);
      }

      return { ok: true, agentId, conversations };
    },

    read: async (request) => {
      const record = recordOf(request);
      const agentId = record === null ? null : boundedText(record["agentId"], HIDDEN_MAX_ID_CHARS);
      const conversationId =
        record === null ? null : boundedText(record["conversationId"], HIDDEN_MAX_ID_CHARS);

      if (agentId === null || conversationId === null) {
        return { ok: false, failure: refused("invalid-request", INVALID_REQUEST) };
      }

      if (conversationId === BUILT_IN_CONVERSATION_ID) {
        return { ok: false, failure: refused("not-hidden", NOT_HIDDEN) };
      }

      const identity = await ports.send(identityRequest(conversationId));

      if (!identity.ok) {
        return { ok: false, failure: engineRefused(identity.error) };
      }

      const retrieved = retrievedOf(identity.data);

      if (retrieved === null) {
        return { ok: false, failure: refused("not-hidden", NOT_HIDDEN) };
      }

      // The identity check, and the only thing standing between a caller and
      // another agent's record: the request was not scoped by the engine.
      const confirmed = rowOf(retrieved, agentId);

      if (confirmed.outcome === "refused") {
        return { ok: false, failure: confirmed.failure };
      }

      if (confirmed.view.id !== conversationId) {
        return { ok: false, failure: refused("scope-mismatch", SCOPE_MISMATCH) };
      }

      const page = await ports.send(pageRequest(conversationId));

      if (!page.ok) {
        return { ok: false, failure: engineRefused(page.error) };
      }

      return {
        ok: true,
        agentId,
        conversationId,
        conversation: confirmed.view,
        page: page.data,
      };
    },
  };
}
