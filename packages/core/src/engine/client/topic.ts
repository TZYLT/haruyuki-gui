/**
 * The topic data plane's actions: the three list shapes, the write, and the one
 * object a topic surface mounts.
 *
 * The wire decode lives in `./topic-decode`, locating/rebuilding/exporting in
 * `./topic-locate`, and the shared shapes in `./topic-types`. This module
 * re-exports those surfaces, so a caller still has one import, and it owns what
 * is left: the list fan-out and the write.
 *
 * ## What this module does not own
 *
 * - **No socket, no envelope.** The host injects the ports typed in
 *   `./topic-types`: one sender for the registry's list capability, one write
 *   port for the mark, one conversation enumerator, one transcript page reader,
 *   one title index reader.
 * - **No file writes.** The complete show text and its byte count come back
 *   from `./topic-locate`; writing them is the caller's decision.
 *
 * ## The agent-wide list is a fan-out, not a wire
 *
 * The engine exposes no agent-wide topic list, so the `all` shape reads one
 * conversation at a time and stitches the results. It is marked degraded with
 * machine-readable reasons: it is not one atomic snapshot, the implicit default
 * conversation is never enumerable, and the set of conversations is exactly what
 * the host's enumerator returns — this module never lists a conversation the
 * host did not hand it, so the host's scope is the permission boundary.
 *
 * A conversation that fails is kept in that degradation rather than failing the
 * whole reading — unless every read failed, because an empty list that actually
 * means "could not read" is a lie. A surface must draw the reasons with the
 * rows; an `all` reading is never presented as the engine's own complete answer.
 *
 * ## The write has no capability row yet
 *
 * The contract registers the list capability and nothing else for this family.
 * The mark command exists on the engine side, so its body and reply shape are
 * decoded in `./topic-decode` and the write goes through an injected port. When
 * the capability row is generated, the body can be typed by it and the port can
 * become the ordinary send path; until then the host resolves the wire id,
 * which is the layer allowed to know it.
 *
 * ## Hidden conversations
 *
 * A hidden conversation is readable here like any other; the list has no hidden
 * gate. A write is not: the engine refuses it with its own sentence and this
 * module passes that refusal through untouched. It never retries a write and
 * never treats "the engine said no" as success.
 */

import { decodeTopicMark, readRecord, readText } from "./topic-decode.js";
import {
  compareTopicsNewestFirst,
  engineFailure,
  orderTopicMarkersByContext,
  readConversationList,
  resolveTopicTarget,
  showTopic,
} from "./topic-locate.js";
import {
  TOPIC_ALL_DEGRADATION_REASONS,
  TOPIC_ALL_MAX_CONVERSATIONS,
  TOPIC_MARK_SUMMARY_MAX_CHARS,
  TOPIC_MARK_TITLE_MAX_CHARS,
  TOPIC_MAX_ID_CHARS,
} from "./topic-types.js";
import type {
  TopicAllDegradationReason,
  TopicAllMarkerRow,
  TopicAllReading,
  TopicBlocksReading,
  TopicContextReading,
  TopicListReading,
  TopicListRequest,
  TopicMarkBody,
  TopicMarkInput,
  TopicMarkInputRead,
  TopicMarkReceipt,
  TopicMarkRequest,
  TopicPorts,
  TopicService,
  TopicSettled,
  TopicUnreadableConversation,
} from "./topic-types.js";

export { decodeTopicList, decodeTopicMark } from "./topic-decode.js";
export { attachTopicBoundaries, topicBoundaryOfMarker } from "./topic-jump.js";
export { createTopicTitleIndexReader, createTopicTranscriptReader } from "./topic-readers.js";
export {
  compareTopicsNewestFirst,
  matchTopicTitles,
  orderTopicMarkersByContext,
  resolveTopicTarget,
  showTopic,
  topicShowBudgetBytes,
  utf8Bytes,
} from "./topic-locate.js";
export {
  TOPIC_ALL_DEGRADATION_REASONS,
  TOPIC_ALL_MAX_CONVERSATIONS,
  TOPIC_INDEX_MAX_PAGES,
  TOPIC_INDEX_PAGE_LIMIT,
  TOPIC_MARK_SUMMARY_MAX_CHARS,
  TOPIC_MARK_TITLE_MAX_CHARS,
  TOPIC_MAX_ID_CHARS,
  TOPIC_MAX_TIMESTAMP_CHARS,
  TOPIC_SHOW_AMBIGUOUS_MATCH_LIMIT,
  TOPIC_SHOW_DISPLAY_MAX_BYTES,
  TOPIC_SHOW_FULL_MAX_BYTES,
  TOPIC_TRANSCRIPT_MAX_PAGES,
  TOPIC_TRANSCRIPT_PAGE_LIMIT,
} from "./topic-types.js";
export type {
  TopicAllDegradation,
  TopicAllDegradationReason,
  TopicAllMarkerRow,
  TopicAllReading,
  TopicAuthor,
  TopicBlockRow,
  TopicBlocksReading,
  TopicBodyMessage,
  TopicContextReading,
  TopicConversationsRead,
  TopicDecodeProblem,
  TopicFailure,
  TopicFailureCode,
  TopicListBody,
  TopicListDecoded,
  TopicListMode,
  TopicListPayload,
  TopicListReading,
  TopicListRequest,
  TopicMarkBody,
  TopicMarkDecoded,
  TopicMarkInput,
  TopicMarkInputRead,
  TopicMarkReceipt,
  TopicMarkRequest,
  TopicMarkSent,
  TopicMarkerRow,
  TopicPorts,
  TopicResolveRequest,
  TopicService,
  TopicSettled,
  TopicShowReading,
  TopicShowRequest,
  TopicTarget,
  TopicTitleIndexEntry,
  TopicTitleIndexRead,
  TopicTranscriptPage,
  TopicTranscriptPageRead,
  TopicTranscriptPageRequest,
  TopicTranscriptRow,
  TopicUnreadableConversation,
} from "./topic-types.js";

/* ------------------------------------------------------------------------- */
/* The three list shapes                                                     */
/* ------------------------------------------------------------------------- */

/** Lower or raise one fan-out bound without allowing an unbounded sweep. */
function fanOutLimit(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return TOPIC_ALL_MAX_CONVERSATIONS;
  }
  return Math.max(1, Math.min(TOPIC_ALL_MAX_CONVERSATIONS, Math.floor(value)));
}

/** Unique, non-empty ids, in the host's order. */
function uniqueConversationIds(ids: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of ids) {
    if (typeof id !== "string" || id === "" || seen.has(id)) {
      continue;
    }
    seen.add(id);
    out.push(id);
  }
  return out;
}

/**
 * The agent-wide reading: one conversation read per conversation.
 *
 * The fan-out is sequential on purpose. It runs when a surface opens, against a
 * local store, and one read in flight makes "which conversation failed" the one
 * being read.
 */
async function readAllTopics(
  ports: TopicPorts,
  agentId: string,
  maxConversations: unknown,
): Promise<TopicSettled<TopicAllReading>> {
  const enumerated = await ports.listConversations(agentId);
  if (!enumerated.ok) {
    return { ok: false, failure: engineFailure(enumerated.error) };
  }

  const limit = fanOutLimit(maxConversations);
  const unique = uniqueConversationIds(enumerated.ids);
  const selected = unique.slice(0, limit);
  const capped = unique.length > limit;
  const markers: TopicAllMarkerRow[] = [];
  const unreadableConversations: TopicUnreadableConversation[] = [];

  for (const conversationId of selected) {
    const list = await readConversationList(ports, agentId, conversationId);
    if (!list.ok) {
      unreadableConversations.push({ conversationId, message: list.failure.message });
      continue;
    }
    for (const marker of list.value.markers) {
      markers.push({ ...marker, conversationId });
    }
  }

  if (
    selected.length > 0 &&
    markers.length === 0 &&
    unreadableConversations.length === selected.length
  ) {
    return {
      ok: false,
      failure: {
        code: "unavailable",
        message: "Not one of the agent's conversations returned a topic list.",
      },
    };
  }

  markers.sort(compareTopicsNewestFirst);

  const reasons: TopicAllDegradationReason[] = [...TOPIC_ALL_DEGRADATION_REASONS];
  if (capped || !enumerated.complete) {
    reasons.push("enumeration-truncated");
  }

  return {
    ok: true,
    value: {
      mode: "all",
      agentId,
      markers,
      degradation: { reasons, unreadableConversations, capped },
    },
  };
}

/** Read one of the three list shapes. */
export async function listTopics(
  ports: TopicPorts,
  request: TopicListRequest,
): Promise<TopicSettled<TopicListReading>> {
  const record = readRecord(request);
  const agentId = record === null ? null : readText(record["agentId"], TOPIC_MAX_ID_CHARS);
  const rawMode = record === null ? undefined : record["mode"];

  if (agentId === null) {
    return {
      ok: false,
      failure: { code: "invalid-request", message: "The topic list needs an agent id." },
    };
  }

  if (rawMode !== undefined && rawMode !== "blocks" && rawMode !== "context" && rawMode !== "all") {
    return {
      ok: false,
      failure: {
        code: "invalid-request",
        message: "The topic list mode is not one of blocks, context or all.",
      },
    };
  }

  if (rawMode === "all") {
    return readAllTopics(ports, agentId, record?.["maxConversations"]);
  }

  const conversationId =
    record === null ? null : readText(record["conversationId"], TOPIC_MAX_ID_CHARS);
  if (conversationId === null) {
    return {
      ok: false,
      failure: {
        code: "invalid-request",
        message: "The topic list needs the conversation it belongs to.",
      },
    };
  }

  const list = await readConversationList(ports, agentId, conversationId);
  if (!list.ok) {
    return list;
  }

  if (rawMode === "context") {
    const reading: TopicContextReading = {
      mode: "context",
      conversationId,
      contextMessageCount: list.value.contextMessageCount,
      markers: orderTopicMarkersByContext(list.value.markers),
    };
    return { ok: true, value: reading };
  }

  const reading: TopicBlocksReading = {
    mode: "blocks",
    conversationId,
    contextMessageCount: list.value.contextMessageCount,
    blocks: list.value.blocks,
  };
  return { ok: true, value: reading };
}

/* ------------------------------------------------------------------------- */
/* The write                                                                 */
/* ------------------------------------------------------------------------- */

/** Collapse whitespace the way the engine's own marker validation does. */
function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

/**
 * Validate and normalise one mark request.
 *
 * Pure, and called before anything is sent: an invalid title or summary writes
 * nothing at all. The rules are the engine's own marker rules — whitespace
 * collapsed, 60-character title, 600-character summary, an empty summary
 * omitted — so a marker written from a client and one written by the model
 * obey one rule.
 */
export function validateTopicMarkRequest(request: unknown): TopicMarkInputRead {
  const record = readRecord(request);
  if (record === null) {
    return { ok: false, message: "The topic marker request could not be read." };
  }

  const agentId = readText(record["agentId"], TOPIC_MAX_ID_CHARS);
  const conversationId = readText(record["conversationId"], TOPIC_MAX_ID_CHARS);
  if (agentId === null || conversationId === null) {
    return {
      ok: false,
      message: "A topic marker needs the agent and the conversation it belongs to.",
    };
  }

  const rawTitle = record["title"];
  if (typeof rawTitle !== "string" || collapseWhitespace(rawTitle) === "") {
    return {
      ok: false,
      message: "A topic marker needs a non-empty title naming the topic that ended.",
    };
  }
  const title = collapseWhitespace(rawTitle);
  if (title.length > TOPIC_MARK_TITLE_MAX_CHARS) {
    return {
      ok: false,
      message: `Topic title is ${title.length} characters; the maximum is ${TOPIC_MARK_TITLE_MAX_CHARS}.`,
    };
  }

  const rawSummary = record["summary"];
  if (rawSummary !== undefined && typeof rawSummary !== "string") {
    return { ok: false, message: "A topic summary must be a string when provided." };
  }
  const summary = typeof rawSummary === "string" ? collapseWhitespace(rawSummary) : "";
  if (summary.length > TOPIC_MARK_SUMMARY_MAX_CHARS) {
    return {
      ok: false,
      message: `Topic summary is ${summary.length} characters; the maximum is ${TOPIC_MARK_SUMMARY_MAX_CHARS}.`,
    };
  }

  return {
    ok: true,
    input: {
      agentId,
      conversationId,
      title,
      ...(summary === "" ? {} : { summary }),
    },
  };
}

/**
 * Write one topic marker.
 *
 * A refused write is a value with the engine's sentence, not an exception: the
 * hidden-conversation refusal, the empty-context refusal and the unknown
 * conversation refusal all arrive the same way, and none of them is retried.
 */
export async function markTopic(
  ports: TopicPorts,
  request: TopicMarkRequest,
): Promise<TopicSettled<TopicMarkReceipt>> {
  const validated = validateTopicMarkRequest(request);
  if (!validated.ok) {
    return { ok: false, failure: { code: "invalid-request", message: validated.message } };
  }

  const body: TopicMarkBody = {
    conversation_id: validated.input.conversationId,
    agent_id: validated.input.agentId,
    title: validated.input.title,
    ...(validated.input.summary === undefined ? {} : { summary: validated.input.summary }),
  };

  const sent = await ports.mark(body);
  if (!sent.ok) {
    return { ok: false, failure: engineFailure(sent.error) };
  }

  const decoded = decodeTopicMark(sent.data);
  if (!decoded.ok) {
    return decoded.kind === "refusal"
      ? { ok: false, failure: { code: "refused", message: decoded.message } }
      : {
          ok: false,
          failure: {
            code: "unreadable-answer",
            message: "The engine's topic answer could not be read.",
          },
        };
  }

  if (decoded.receipt.conversationId !== validated.input.conversationId) {
    return {
      ok: false,
      failure: {
        code: "unreadable-answer",
        message: "The engine's answer names another conversation, so it was discarded.",
      },
    };
  }

  return { ok: true, value: decoded.receipt };
}

/* ------------------------------------------------------------------------- */
/* The service                                                               */
/* ------------------------------------------------------------------------- */

/**
 * Build the one topic object a surface mounts.
 *
 * It keeps no state: the ports are the only thing it captures, so a second read
 * is a second question and a late answer cannot become the next reading.
 */
export function createTopicService(ports: TopicPorts): TopicService {
  return {
    list: (request) => listTopics(ports, request),
    show: (request) => showTopic(ports, request),
    mark: (request) => markTopic(ports, request),
    resolve: (request) => resolveTopicTarget(ports, request),
  };
}
