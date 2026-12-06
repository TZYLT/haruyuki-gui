/**
 * The two readers the topic data plane cannot provide for itself: a page of a
 * conversation's messages, and the agent's searchable topic titles.
 *
 * ## Why they live here and not in a shell
 *
 * Locating a topic by number or title and rebuilding the messages a marker
 * covers both need a reader the data plane's ports only describe. A shell that
 * built those requests would decide for itself which cursor pages the
 * transcript, which order the page arrives in, and what a readable body message
 * is -- three answers that must be the same in both shells. This module builds
 * the requests, decodes the answers and projects the rows, so a shell keeps only
 * the one thing it owns: the channel it sends on.
 *
 * ## Which cursor, in one sentence
 *
 * The transcript is read with the engine's **`before` cursor**, never `after`:
 * the first page is the newest one, and every following request carries the
 * `next_before` id of the page it continues from. That is the only cursor this
 * family reads, and it is why a span is rebuilt backward from the newest page
 * until the topic's older boundary is held (see `./topic-locate`). The page's
 * `hasMore` and `nextBefore` are the engine's own words, passed through
 * unchanged; this module never derives a cursor from a row count.
 *
 * ## What counts as a body message
 *
 * The rows a topic body may print are the two message kinds a person wrote or
 * read. The visible-text rule is not restated here: it is the projection the
 * message search already owns (`extractMessageSearchSnippet`), called without a
 * character ceiling so a long message arrives whole. Everything else -- tools,
 * system prompts, reasoning, summaries -- is a row with role `other` and no text,
 * which is how the span rebuild knows to skip it while still being able to
 * address it by id as a boundary anchor.
 *
 * ## Refusals are values, never throws
 *
 * A page or an index this build cannot read is a classified failure the surface
 * can explain, not an empty reading: an empty transcript for a topic that exists
 * would be a lie about the conversation. The engine client's closed code set is
 * used as-is -- `MALFORMED_RESPONSE` for an answer that broke its own shape,
 * `REJECTED` for a refusal the engine wrote, and the transport's own codes when
 * they travel through.
 *
 * ## Bounded
 *
 * One page request asks for at most `TOPIC_TRANSCRIPT_PAGE_LIMIT` messages, and
 * one title read walks at most `TOPIC_INDEX_MAX_PAGES` index pages. Title lookup
 * needs the whole index to be honest about "no match", so hitting that bound is
 * a failure, not a quietly shortened list: a lookup over half an index would
 * report a miss for a topic that exists.
 */

import type { CapabilityInput, CapabilityName } from "@haruyuki/protocol";

import type { EngineClientError } from "./errors.js";
import { extractMessageSearchSnippet } from "./message-search-snippet.js";
import { defaultTimeoutMs } from "./timeouts.js";
import type { CommandRequest, CommandResult } from "./types.js";
import { readRecord, readText } from "./topic-decode.js";
import {
  TOPIC_INDEX_MAX_PAGES,
  TOPIC_INDEX_PAGE_LIMIT,
  TOPIC_MAX_ID_CHARS,
  TOPIC_MAX_TIMESTAMP_CHARS,
  TOPIC_TRANSCRIPT_PAGE_LIMIT,
} from "./topic-types.js";
import type {
  TopicAuthor,
  TopicPorts,
  TopicTitleIndexEntry,
  TopicTitleIndexRead,
  TopicTranscriptPage,
  TopicTranscriptPageRead,
  TopicTranscriptPageRequest,
  TopicTranscriptRow,
} from "./topic-types.js";

/* ------------------------------------------------------------------------- */
/* Capabilities and literals                                                */
/* ------------------------------------------------------------------------- */

/** One page of one conversation's stored messages, newest first. */
const MESSAGE_LIST = "message.list" satisfies CapabilityName;

/** The derived per-agent index of every marker the engine wrote. */
const TOPIC_INDEX = "topic.index" satisfies CapabilityName;

/** The sentence shown for a page this build cannot read. */
const UNREADABLE_PAGE = "The engine's message page could not be read.";

/** The sentence shown for an index page this build cannot read. */
const UNREADABLE_INDEX = "The engine's topic index answer could not be read.";

/** The sentence shown when the index outgrows this build's bounded read. */
const INDEX_TOO_LARGE =
  "The agent's topic index is larger than this build reads; address the topic by its number instead.";

/** The sentence shown when an index answer names another agent. */
const INDEX_ANOTHER_AGENT = "The topic index answer names another agent, so it was discarded.";

/* ------------------------------------------------------------------------- */
/* Narrowing                                                                 */
/* ------------------------------------------------------------------------- */

/** A malformed-answer failure: bytes arrived but did not carry the shape read. */
function malformed(detail: string): { readonly ok: false; readonly error: EngineClientError } {
  return { ok: false, error: { code: "MALFORMED_RESPONSE", detail } };
}

/** A refusal the engine wrote, in its own words when it wrote any. */
function refused(
  detail: string,
  engineText?: string,
): { readonly ok: false; readonly error: EngineClientError } {
  return {
    ok: false,
    error:
      engineText === undefined
        ? { code: "REJECTED", detail }
        : { code: "REJECTED", detail, engineText },
  };
}

/** A boolean member, or `null` when it is not one. */
function readBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

/** A nullable id: absent and `null` both read as `null`, any other value as broken. */
function readNullableId(
  value: unknown,
): { readonly ok: true; readonly value: string | null } | null {
  if (value === undefined || value === null) {
    return { ok: true, value: null };
  }
  const id = readText(value, TOPIC_MAX_ID_CHARS);
  return id === null ? null : { ok: true, value: id };
}

/** The engine's author word, with an unrecognised one kept as `unknown`. */
function readAuthor(value: unknown): TopicAuthor {
  return value === "agent" || value === "user" || value === "summarizer" ? value : "unknown";
}

/* ------------------------------------------------------------------------- */
/* The transcript reader                                                     */
/* ------------------------------------------------------------------------- */

/** The role a message kind plays in a rebuilt body. */
function roleOf(record: Record<string, unknown>): TopicTranscriptRow["role"] {
  const messageType = record["message_type"];

  if (messageType === "user_message") return "user";
  if (messageType === "assistant_message") return "assistant";

  const role = record["role"];
  if (role === "user" || role === "assistant") return role;

  return "other";
}

/**
 * Project one engine message onto a transcript row.
 *
 * The id is required: it is what a marker's anchor names, and a row this layer
 * could not address by id would silently move a boundary. A message whose id is
 * not a string at all is a page this build must refuse rather than trim.
 *
 * @param raw one element of the engine's `messages` array
 * @returns the row, or `null` when the entry carries no readable id
 */
function rowOf(raw: unknown): TopicTranscriptRow | null {
  const record = readRecord(raw);

  if (record === null) return null;

  const id = readText(record["id"], TOPIC_MAX_ID_CHARS);

  if (id === null) return null;

  const role = roleOf(record);

  if (role === "other") {
    return { id, role, text: "" };
  }

  // No character ceiling: the complete text is what an export writes, and a cut
  // here would be a silent truncation no byte count could reveal.
  const snippet = extractMessageSearchSnippet(raw, { maxChars: Number.MAX_SAFE_INTEGER });

  return { id, role, text: snippet.text };
}

/** Decode one `message.list` answer into the page the port describes. */
function pageOf(
  data: unknown,
  limit: number,
):
  | { readonly ok: true; readonly page: TopicTranscriptPage }
  | { readonly ok: false; readonly error: EngineClientError } {
  const record = readRecord(data);

  if (record === null) return malformed(UNREADABLE_PAGE);

  const messages = record["messages"];
  const hasMore = readBoolean(record["has_more"]);
  const cursor = readNullableId(record["next_before"]);

  if (!Array.isArray(messages) || hasMore === null || cursor === null) {
    return malformed(UNREADABLE_PAGE);
  }

  if (messages.length > limit) {
    return malformed("The engine answered with more messages than the page asked for.");
  }

  const rows: TopicTranscriptRow[] = [];

  for (const raw of messages) {
    const row = rowOf(raw);

    if (row === null) {
      return malformed("A message in the engine's page carries no readable id.");
    }

    rows.push(row);
  }

  return {
    ok: true,
    page: { rows, nextBefore: cursor.value, hasMore },
  };
}

/** A bounded page size, whatever the caller asked for. */
function pageLimitOf(limit: unknown): number {
  if (typeof limit !== "number" || !Number.isFinite(limit)) return TOPIC_TRANSCRIPT_PAGE_LIMIT;

  return Math.max(1, Math.min(TOPIC_TRANSCRIPT_PAGE_LIMIT, Math.floor(limit)));
}

/**
 * Build the transcript reader the topic ports expect over one command sender.
 *
 * @param send the command sender the shell already hosts
 * @returns the `readTranscriptPage` port
 */
export function createTopicTranscriptReader(
  send: TopicPorts["send"],
): (request: TopicTranscriptPageRequest) => Promise<TopicTranscriptPageRead> {
  return async (request) => {
    const agentId = readText(request.agentId, TOPIC_MAX_ID_CHARS);
    const conversationId = readText(request.conversationId, TOPIC_MAX_ID_CHARS);

    if (agentId === null || conversationId === null) {
      return refused("A transcript page needs the agent and the conversation it belongs to.");
    }

    const before =
      request.before === undefined ? undefined : readText(request.before, TOPIC_MAX_ID_CHARS);

    if (request.before !== undefined && before === null) {
      return refused("The transcript page cursor is not a readable message id.");
    }

    const limit = pageLimitOf(request.limit);
    const query: NonNullable<CapabilityInput<"message.list">["query"]> = {
      limit,
      order: "desc",
      ...(before === undefined ? {} : { before }),
    };
    const body: CapabilityInput<"message.list"> = { conversation_id: conversationId, query };
    const command: CommandRequest = {
      capability: MESSAGE_LIST,
      body,
      timeoutMs: defaultTimeoutMs(MESSAGE_LIST),
    };

    let answer: CommandResult;

    try {
      answer = await send(command);
    } catch {
      return {
        ok: false,
        error: {
          code: "SEND_FAILED",
          detail: "The transcript page request threw instead of answering.",
        },
      };
    }

    if (!answer.ok) {
      return { ok: false, error: answer.error };
    }

    const decoded = pageOf(answer.data, limit);

    return decoded.ok ? decoded : { ok: false, error: decoded.error };
  };
}

/* ------------------------------------------------------------------------- */
/* The title index reader                                                    */
/* ------------------------------------------------------------------------- */

/** One entry the index page named, or `null` when a required member is unreadable. */
function entryOf(raw: unknown): TopicTitleIndexEntry | null {
  const record = readRecord(raw);

  if (record === null) return null;

  const conversationId = readText(record["conversation_id"], TOPIC_MAX_ID_CHARS);
  const markerId = readText(record["topic_id"], TOPIC_MAX_ID_CHARS);
  const title = typeof record["title"] === "string" ? record["title"] : null;
  const createdAt = readText(record["created_at"], TOPIC_MAX_TIMESTAMP_CHARS);

  if (conversationId === null || markerId === null || title === null || createdAt === null) {
    return null;
  }

  return {
    title,
    conversationId,
    markerId,
    createdAt,
    createdBy: readAuthor(record["created_by"]),
  };
}

/**
 * Decode one `topic.index` answer into the entries and its paging facts.
 *
 * A reply that reached this function through a shell's command layer has already
 * lost its verdict: the transport answers an unsuccessful frame as a classified
 * failure and forwards only the payload of a successful correlated answer, so an
 * answer with no `success` member is the ordinary shape. The removed flag
 * therefore decides one thing -- an answer arrived. An explicit `false`, or a
 * non-empty `error` sentence with no flag, is a refusal and keeps the engine's
 * own words.
 *
 * Whichever arm it is, the page's own members stay required: an empty `entries`
 * array is an index the engine holds, a missing one is not an index at all, and
 * reporting it as empty would turn a broken answer into "no match".
 */
function indexPageOf(
  data: unknown,
  agentId: string,
):
  | {
      readonly ok: true;
      readonly entries: readonly TopicTitleIndexEntry[];
      readonly hasMore: boolean;
      readonly nextCursor: string | null;
    }
  | { readonly ok: false; readonly error: EngineClientError } {
  const record = readRecord(data);

  if (record === null) return malformed(UNREADABLE_INDEX);

  const success = record["success"];

  if (success !== undefined && typeof success !== "boolean") {
    return malformed(UNREADABLE_INDEX);
  }

  const text = record["error"];
  const sentence = typeof text === "string" && text !== "" ? text : null;

  if (success === false || (success === undefined && sentence !== null)) {
    // A refusal with no sentence travels without `engineText`: that field is the
    // engine's own words, and this layer's rephrasing is not.
    return refused("The engine refused the topic index read.", sentence ?? undefined);
  }

  const answeredAgent = readText(record["agent_id"], TOPIC_MAX_ID_CHARS);

  // An answer that names no agent broke its own shape: the index is per agent, so
  // the engine always echoes the one it answered for. That is this build failing
  // to read the answer, not the engine declining to give one.
  if (answeredAgent === null) return malformed(UNREADABLE_INDEX);
  if (answeredAgent !== agentId) return refused(INDEX_ANOTHER_AGENT);

  const rawEntries = record["entries"];
  const hasMore = readBoolean(record["has_more"]);
  const cursor = readNullableId(record["next_cursor"]);

  if (!Array.isArray(rawEntries) || hasMore === null || cursor === null) {
    return malformed(UNREADABLE_INDEX);
  }

  const entries: TopicTitleIndexEntry[] = [];

  for (const raw of rawEntries) {
    const entry = entryOf(raw);

    if (entry === null) return malformed(UNREADABLE_INDEX);

    entries.push(entry);
  }

  return { ok: true, entries, hasMore, nextCursor: cursor.value };
}

/**
 * Build the title-index reader the topic ports expect over one command sender.
 *
 * @param send the command sender the shell already hosts
 * @returns the `readTitleIndex` port
 */
export function createTopicTitleIndexReader(
  send: TopicPorts["send"],
): (agentId: string) => Promise<TopicTitleIndexRead> {
  return async (agentId) => {
    const agent = readText(agentId, TOPIC_MAX_ID_CHARS);

    if (agent === null) {
      return refused("The topic title index needs an agent id.");
    }

    const entries: TopicTitleIndexEntry[] = [];
    let cursor: string | undefined;

    for (let page = 0; page < TOPIC_INDEX_MAX_PAGES; page += 1) {
      const body: CapabilityInput<"topic.index"> = {
        agent_id: agent,
        limit: TOPIC_INDEX_PAGE_LIMIT,
        ...(cursor === undefined ? {} : { cursor }),
      };
      const command: CommandRequest = {
        capability: TOPIC_INDEX,
        body,
        timeoutMs: defaultTimeoutMs(TOPIC_INDEX),
      };

      let answer: CommandResult;

      try {
        answer = await send(command);
      } catch {
        return {
          ok: false,
          error: {
            code: "SEND_FAILED",
            detail: "The topic index request threw instead of answering.",
          },
        };
      }

      if (!answer.ok) {
        return { ok: false, error: answer.error };
      }

      const decoded = indexPageOf(answer.data, agent);

      if (!decoded.ok) {
        return { ok: false, error: decoded.error };
      }

      entries.push(...decoded.entries);

      if (!decoded.hasMore) {
        return { ok: true, entries };
      }

      if (decoded.nextCursor === null || decoded.nextCursor === cursor) {
        return malformed("The topic index answered a cursor that does not advance.");
      }

      cursor = decoded.nextCursor;
    }

    return refused(INDEX_TOO_LARGE);
  };
}
