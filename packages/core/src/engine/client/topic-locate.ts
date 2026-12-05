/**
 * Locating one topic, rebuilding the messages its marker covers, and assembling
 * the text a show or an export prints under a byte budget.
 *
 * ## Locating
 *
 * A selector that is all digits — with or without a leading `#` — addresses a
 * marker number, which is that marker's write order in this conversation. Any
 * other selector is a case-insensitive substring over the agent's searchable
 * titles. One match is the target; no match is a miss; two or more are a
 * refusal with the candidates listed, because printing the wrong topic's
 * conversation is worse than asking again. The title index reader decides which
 * conversations are searchable — its scope is the permission boundary, and this
 * layer never adds an entry it was not handed; a number always addresses this
 * conversation.
 *
 * ## Rebuilding
 *
 * The transcript reader pages backwards, newest first. A marker's span runs
 * from the previous marker's end to its own end; a user or agent marker anchors
 * on the last message of its topic, while a summarizer marker anchors on the
 * first message of the next topic. Only messages a person saw reach the body:
 * tool rows, system rows and injected reminder blocks are dropped, and text is
 * whitespace-normalised. The transcript only ever grows, so a marker whose
 * anchor left the context still reads in full.
 *
 * ## Exporting
 *
 * The assembly returns both the complete text and the displayed text, plus both
 * byte counts and a truncation flag. Writing either to a file is the host's
 * decision; nothing here touches a file. The truncation is explicit — whole
 * messages are kept from the front and a notice names how many are missing — so
 * a reader never mistakes a cut topic for a short one.
 */

import type { CapabilityName } from "@haruyuki/protocol";

import type { EngineClientError } from "./errors.js";
import { defaultTimeoutMs } from "./timeouts.js";
import type { CommandRequest } from "./types.js";
import { decodeTopicList, readRecord, readText } from "./topic-decode.js";
import {
  TOPIC_MAX_ID_CHARS,
  TOPIC_SHOW_AMBIGUOUS_MATCH_LIMIT,
  TOPIC_SHOW_DISPLAY_MAX_BYTES,
  TOPIC_SHOW_FULL_MAX_BYTES,
  TOPIC_TRANSCRIPT_MAX_PAGES,
  TOPIC_TRANSCRIPT_PAGE_LIMIT,
} from "./topic-types.js";
import type {
  TopicAllMarkerRow,
  TopicBodyMessage,
  TopicFailure,
  TopicListPayload,
  TopicMarkerRow,
  TopicResolveRequest,
  TopicSettled,
  TopicShowReading,
  TopicPorts,
  TopicShowRequest,
  TopicTarget,
  TopicTitleIndexEntry,
  TopicTranscriptRow,
} from "./topic-types.js";

/** The one capability this family registers today. */
const TOPIC_LIST = "topic.list" satisfies CapabilityName;

/** Shortest a single cut message may get before the notice is all that fits. */
const TOPIC_SHOW_MIN_BLOCK_BYTES = 80;

/** The title is clamped in the header so a long title cannot become the header. */
const TOPIC_SHOW_TITLE_MAX_CHARS = 80;

/** Injected context blocks that must never reach a rebuilt body. */
const INJECTED_BLOCK_PATTERN = /<(system-reminder|system-alert|task-notification)>[\s\S]*?<\/\1>/g;

/** An unmatched injected tag left behind by a damaged message. */
const STRAY_INJECTED_TAG_PATTERN =
  /<\/?(?:system-reminder|system-alert|task-notification)\b[^>]*>/g;

const EMPTY_SPAN_NOTE =
  "note: no messages fall in this span - a later marker landed on the same point as this one, so this topic has no messages of its own.";

const EVICTED_NOTE =
  "note: this marker's anchor is no longer in the context, so the span is read from the transcript, which only ever grows.";

const UNREADABLE_ANSWER = "The engine's topic answer could not be read.";

const SCOPE_MISMATCH = "The engine's answer names another conversation, so it was discarded.";

const INVALID_SELECTOR = "The topic request needs an agent, a conversation and a selector.";

const TRANSCRIPT_UNREADABLE = "The conversation transcript could not be read.";

const TRANSCRIPT_TOO_LONG =
  "The topic lies too far back in the transcript for this bounded read; narrow it or read the conversation itself.";

const PAGINATION_BROKEN =
  "The transcript reader returned a page cursor that does not advance, so the span cannot be trusted.";

/* ------------------------------------------------------------------------- */
/* Ordering, matching, measuring                                             */
/* ------------------------------------------------------------------------- */

/**
 * The `--context` order: by position in the context, then by write order.
 *
 * A marker whose anchor was folded away sorts before every surviving one
 * (a compaction only ever takes a prefix of the context). Ties keep write
 * order, which is also the numbering. The numbers are *not* rewritten: the
 * rows move, the `#n` each row carries does not.
 */
export function orderTopicMarkersByContext(markers: readonly TopicMarkerRow[]): TopicMarkerRow[] {
  return [...markers].sort(
    (left, right) =>
      (left.anchorIndex ?? -1) - (right.anchorIndex ?? -1) || left.number - right.number,
  );
}

/** Newest first, with a stable tie-break so two runs cannot disagree. */
export function compareTopicsNewestFirst(
  left: TopicAllMarkerRow,
  right: TopicAllMarkerRow,
): number {
  const leftAt = Date.parse(left.createdAt);
  const rightAt = Date.parse(right.createdAt);
  const leftMillis = Number.isFinite(leftAt) ? leftAt : 0;
  const rightMillis = Number.isFinite(rightAt) ? rightAt : 0;
  if (leftMillis !== rightMillis) {
    return rightMillis - leftMillis;
  }
  if (left.conversationId !== right.conversationId) {
    return left.conversationId < right.conversationId ? -1 : 1;
  }
  if (left.id !== right.id) {
    return left.id < right.id ? 1 : -1;
  }
  return 0;
}

/** Case-insensitive substring match over the agent's searchable titles. */
export function matchTopicTitles(
  entries: readonly TopicTitleIndexEntry[],
  selector: string,
): readonly TopicTitleIndexEntry[] {
  const needle = selector.trim().toLowerCase();
  if (needle === "") {
    return [];
  }
  return entries.filter((entry) => entry.title.toLowerCase().includes(needle));
}

/** The display budget for one invocation, in UTF-8 bytes. */
export function topicShowBudgetBytes(full: boolean): number {
  return full ? TOPIC_SHOW_FULL_MAX_BYTES : TOPIC_SHOW_DISPLAY_MAX_BYTES;
}

/** UTF-8 byte length of one text. */
export function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length;
}

/* ------------------------------------------------------------------------- */
/* Text helpers                                                              */
/* ------------------------------------------------------------------------- */

/** The title cut for the header: bounded so a long title cannot become it. */
function clampTitle(title: string): string {
  return title.length <= TOPIC_SHOW_TITLE_MAX_CHARS
    ? title
    : `${title.slice(0, TOPIC_SHOW_TITLE_MAX_CHARS - 1)}…`;
}

/** An ISO timestamp as `YYYY-MM-DD HH:mm UTC`; an unparsable value is kept. */
function formatTimestamp(value: string): string {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) {
    return value;
  }
  return `${new Date(parsed).toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

/** Clean one reader row into body text, or `null` when nothing a person saw is left. */
function cleanBodyText(text: string): string | null {
  const normalized = text
    .replace(/\r\n?/g, "\n")
    .replace(INJECTED_BLOCK_PATTERN, "")
    .replace(STRAY_INJECTED_TAG_PATTERN, "")
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return normalized === "" ? null : normalized;
}

/** The longest prefix of `text` that fits in `maxBytes`, never splitting a sequence. */
function prefixWithinBytes(text: string, maxBytes: number): string {
  if (maxBytes <= 0) {
    return "";
  }
  if (utf8Bytes(text) <= maxBytes) {
    return text;
  }
  const encoder = new TextEncoder();
  let low = 0;
  let high = text.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (encoder.encode(text.slice(0, middle)).length <= maxBytes) {
      low = middle;
    } else {
      high = middle - 1;
    }
  }
  // `slice` must not split a surrogate pair: a lone high surrogate would encode
  // as a replacement character, which is exactly the noise this cut avoids.
  let end = low;
  if (end > 0 && end < text.length) {
    const code = text.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) {
      end -= 1;
    }
  }
  return text.slice(0, end);
}

/** One body block: position, role, text. */
function formatBlock(message: TopicBodyMessage): string {
  return `${message.position}. ${message.role}:\n${message.text}`;
}

function truncationNotice(remaining: number): string {
  return `(and ${remaining} more message${remaining === 1 ? "" : "s"} not shown)`;
}

/** The header both show and export put above the body. */
function headerOf(target: TopicTarget, messageCount: number, bounds: SpanBounds): string {
  const lines = [
    `Topic: ${clampTitle(target.title)}`,
    `${target.createdBy} · ${formatTimestamp(target.createdAt)} · ${messageCount} message${messageCount === 1 ? "" : "s"} · session ${target.conversationId}`,
  ];

  // The topic's end and the session's end are two different facts, so they are
  // stated as two sentences rather than folded into the message count: a topic
  // that ends the session and one that ends before the newest message draw the
  // same count otherwise.
  const newer = bounds.rowCount - bounds.endExclusive;

  lines.push(
    newer === 0
      ? "The topic ends at the newest message of the session."
      : `The topic ends ${newer} message${newer === 1 ? "" : "s"} before the newest message of the session.`,
  );

  if (bounds.startExclusive === 0 && target.previousAnchorMessageId === null) {
    lines.push("The topic starts at the oldest message of the session.");
  }

  if (bounds.previousAnchorMissing) {
    lines.push(
      "The previous boundary is no longer in the session, so this topic is read from the session's start.",
    );
  }

  if (target.evicted) {
    lines.push(EVICTED_NOTE);
  }

  return lines.join("\n");
}

/* ------------------------------------------------------------------------- */
/* Assembly                                                                  */
/* ------------------------------------------------------------------------- */

/**
 * Greedily keep whole messages until the byte room runs out.
 *
 * The truncation notice is reserved *before* a message is accepted, so body
 * plus notice never exceeds `room`. Messages are taken from the front, so what
 * survives is the start of the topic, which is the reading order.
 */
function packBody(
  messages: readonly TopicBodyMessage[],
  roomBytes: number,
): { readonly body: string; readonly shown: number } {
  let body = "";
  let bodyBytes = 0;
  let shown = 0;
  for (const message of messages) {
    const block = formatBlock(message);
    const candidate = body === "" ? block : `${body}\n\n${block}`;
    const candidateBytes = body === "" ? utf8Bytes(block) : bodyBytes + 2 + utf8Bytes(block);
    const remaining = messages.length - (shown + 1);
    const reserve = remaining > 0 ? utf8Bytes(`\n\n${truncationNotice(remaining)}`) : 0;
    if (candidateBytes + reserve > roomBytes) {
      break;
    }
    body = candidate;
    bodyBytes = candidateBytes;
    shown += 1;
  }
  return { body, shown };
}

/**
 * Assemble one show reading from the located target and its cleaned messages.
 *
 * `completeText` always holds every kept message; `text` is what the ordinary
 * or `--full` budget allows. This function never touches a file.
 */
function assembleShow(
  target: TopicTarget,
  messages: readonly TopicBodyMessage[],
  full: boolean,
  bounds: SpanBounds,
): TopicShowReading {
  const budgetBytes = topicShowBudgetBytes(full);
  const header = headerOf(target, messages.length, bounds);
  const room = Math.max(0, budgetBytes - utf8Bytes(header) - 2);
  const total = messages.length;
  let body: string;
  let shown: number;

  if (total === 0) {
    body = EMPTY_SPAN_NOTE;
    shown = 0;
  } else {
    const packed = packBody(messages, room);
    if (packed.shown > 0) {
      body = packed.body;
      shown = packed.shown;
    } else {
      // Even one message is longer than the room: cut the first one rather than
      // answer with nothing. The ellipsis is explicit, so this is not silent.
      const first = messages[0];
      const reserve = utf8Bytes(`\n\n${truncationNotice(total)}`);
      const allowance = Math.max(TOPIC_SHOW_MIN_BLOCK_BYTES, room - reserve - 64);
      const clamped =
        first === undefined ? "" : `${prefixWithinBytes(first.text, Math.max(1, allowance - 3))}…`;
      const fallback = packBody(first === undefined ? [] : [{ ...first, text: clamped }], room);
      if (fallback.shown > 0) {
        body = fallback.body;
        shown = 1;
      } else {
        body = truncationNotice(total);
        shown = 0;
      }
    }
    const remaining = total - shown;
    if (shown > 0 && remaining > 0) {
      body = `${body}\n\n${truncationNotice(remaining)}`;
    }
  }

  const text = `${header}\n\n${body}`;
  const completeBody = total === 0 ? EMPTY_SPAN_NOTE : messages.map(formatBlock).join("\n\n");
  const completeText = `${header}\n\n${completeBody}`;
  const newerMessageCount = Math.max(0, bounds.rowCount - bounds.endExclusive);

  return {
    target,
    header,
    body,
    text,
    completeText,
    messageCount: total,
    shownMessageCount: shown,
    omittedMessageCount: total - shown,
    chars: text.length,
    bytes: utf8Bytes(text),
    completeChars: completeText.length,
    completeBytes: utf8Bytes(completeText),
    budgetBytes,
    truncated: text !== completeText,
    topicEndMessageId: target.anchorMessageId,
    conversationEndMessageId: bounds.lastMessageId,
    newerMessageCount,
    endsConversation: newerMessageCount === 0,
    startsConversation: bounds.startExclusive === 0 && target.previousAnchorMessageId === null,
    olderAnchorMissing: bounds.previousAnchorMissing,
  };
}

/* ------------------------------------------------------------------------- */
/* Reading one conversation's list                                           */
/* ------------------------------------------------------------------------- */

/** One engine failure: the engine's own words when it wrote any. */
export function engineFailure(error: EngineClientError): TopicFailure {
  return { code: error.code, message: error.engineText ?? error.detail };
}

/**
 * Read and decode one conversation's topic list.
 *
 * The session's agent travels in the body even though the wire makes it
 * optional: the engine then refuses a conversation it cannot verify against
 * that agent, so a wrong or stale id cannot present another agent's topics as
 * this session's. The implicit `default` conversation needs the id anyway.
 */
export async function readConversationList(
  ports: Pick<TopicPorts, "send">,
  agentId: string,
  conversationId: string,
): Promise<TopicSettled<TopicListPayload>> {
  const request: CommandRequest = {
    capability: TOPIC_LIST,
    body: { conversation_id: conversationId, agent_id: agentId },
    timeoutMs: defaultTimeoutMs(TOPIC_LIST),
  };
  const answer = await ports.send(request);

  if (!answer.ok) {
    return { ok: false, failure: engineFailure(answer.error) };
  }

  const decoded = decodeTopicList(answer.data);
  if (!decoded.ok) {
    return decoded.kind === "refusal"
      ? { ok: false, failure: { code: "refused", message: decoded.message } }
      : { ok: false, failure: { code: "unreadable-answer", message: UNREADABLE_ANSWER } };
  }

  if (decoded.list.conversationId !== conversationId) {
    return { ok: false, failure: { code: "unreadable-answer", message: SCOPE_MISMATCH } };
  }

  return { ok: true, value: decoded.list };
}

/* ------------------------------------------------------------------------- */
/* Locating                                                                  */
/* ------------------------------------------------------------------------- */

/** The target facts a decoded list can provide for one marker position. */
function targetOf(list: TopicListPayload, index: number): TopicTarget | null {
  const marker = list.markers[index];
  if (marker === undefined) {
    return null;
  }
  const previous = index > 0 ? list.markers[index - 1] : undefined;
  return {
    conversationId: list.conversationId,
    markerId: marker.id,
    markerNumber: marker.number,
    title: marker.title,
    createdBy: marker.createdBy,
    createdAt: marker.createdAt,
    anchorMessageId: marker.anchorMessageId,
    evicted: marker.anchorMessageId !== null && marker.anchorIndex === null,
    previousAnchorMessageId: previous?.anchorMessageId ?? null,
    previousCreatedBy: previous?.createdBy ?? null,
  };
}

/** The validated fields of a selector request. */
interface ResolveFields {
  readonly agentId: string;
  readonly conversationId: string;
  readonly selector: string;
}

/** Read the selector fields, or `null` when one is unusable. */
function readResolveFields(request: unknown): ResolveFields | null {
  const record = readRecord(request);
  if (record === null) {
    return null;
  }
  const agentId = readText(record["agentId"], TOPIC_MAX_ID_CHARS);
  const conversationId = readText(record["conversationId"], TOPIC_MAX_ID_CHARS);
  const rawSelector = record["selector"];
  const selector = typeof rawSelector === "string" ? rawSelector.trim() : "";
  if (
    agentId === null ||
    conversationId === null ||
    selector === "" ||
    selector.length > TOPIC_MAX_ID_CHARS
  ) {
    return null;
  }
  return { agentId, conversationId, selector };
}

/** The ambiguous-title refusal, with the first five matches and the rest counted. */
function ambiguousFailure(
  selector: string,
  matches: readonly TopicTitleIndexEntry[],
): TopicFailure {
  const shown = matches.slice(0, TOPIC_SHOW_AMBIGUOUS_MATCH_LIMIT);
  const more = matches.length - shown.length;
  const lines = [
    `"${selector}" matches ${matches.length} topics. Narrow it, or pass a marker number:`,
    ...shown.map(
      (entry) =>
        `  ${entry.title} · ${formatTimestamp(entry.createdAt)} · session ${entry.conversationId}`,
    ),
    ...(more > 0 ? [`  ... and ${more} more`] : []),
  ];
  return { code: "ambiguous", message: lines.join("\n"), candidates: shown };
}

/** Resolve one validated selector against the injected ports. */
async function resolveValidated(
  ports: TopicPorts,
  fields: ResolveFields,
): Promise<TopicSettled<TopicTarget>> {
  const position = /^#?(\d+)$/.exec(fields.selector);

  if (position !== null) {
    const requested = Number(position[1]);
    const list = await readConversationList(ports, fields.agentId, fields.conversationId);
    if (!list.ok) {
      return list;
    }
    const available = list.value.markers.length;
    if (!Number.isSafeInteger(requested) || requested < 1 || requested > available) {
      return {
        ok: false,
        failure: {
          code: "no-such-marker",
          available,
          message:
            available === 0
              ? "This conversation has no topic markers yet."
              : `There is no marker #${requested}: this conversation has ${available}.`,
        },
      };
    }
    const target = targetOf(list.value, requested - 1);
    if (target === null) {
      return {
        ok: false,
        failure: { code: "no-such-marker", available, message: "There is no such marker." },
      };
    }
    return { ok: true, value: target };
  }

  const index = await ports.readTitleIndex(fields.agentId);
  if (!index.ok) {
    return { ok: false, failure: engineFailure(index.error) };
  }

  const matches = matchTopicTitles(index.entries, fields.selector);
  if (matches.length === 0) {
    return {
      ok: false,
      failure: {
        code: "no-topic-match",
        message: `No topic title contains "${fields.selector}".`,
      },
    };
  }
  if (matches.length > 1) {
    return { ok: false, failure: ambiguousFailure(fields.selector, matches) };
  }

  const match = matches[0];
  if (match === undefined) {
    return {
      ok: false,
      failure: { code: "no-topic-match", message: "No topic title matched." },
    };
  }

  const list = await readConversationList(ports, fields.agentId, match.conversationId);
  if (!list.ok) {
    return list;
  }
  const markerIndex = list.value.markers.findIndex((marker) => marker.id === match.markerId);
  const target = markerIndex < 0 ? null : targetOf(list.value, markerIndex);
  if (target === null) {
    return {
      ok: false,
      failure: {
        code: "stale-index",
        message:
          "That marker is not readable: its conversation no longer holds it. Refresh the topic list.",
      },
    };
  }
  return { ok: true, value: target };
}

/** Locate one topic by number or title. */
export async function resolveTopicTarget(
  ports: TopicPorts,
  request: TopicResolveRequest,
): Promise<TopicSettled<TopicTarget>> {
  const fields = readResolveFields(request);
  if (fields === null) {
    return { ok: false, failure: { code: "invalid-request", message: INVALID_SELECTOR } };
  }
  return resolveValidated(ports, fields);
}

/* ------------------------------------------------------------------------- */
/* Rebuilding the covered messages                                           */
/* ------------------------------------------------------------------------- */

/** The pages one span rebuild collected, and whether the transcript start was reached. */
interface SpanPages {
  readonly pages: readonly TopicTranscriptRow[][];
  readonly exhausted: boolean;
}

/** Flip pages from newest to older, stopping once the span's older edge is held. */
async function collectSpanPages(
  ports: TopicPorts,
  agentId: string,
  target: TopicTarget,
  before: string | undefined,
): Promise<TopicSettled<SpanPages>> {
  const pages: TopicTranscriptRow[][] = [];
  let cursor = before;
  let pagesRead = 0;

  while (true) {
    const sentCursor = cursor;
    const read = await ports.readTranscriptPage({
      agentId,
      conversationId: target.conversationId,
      ...(cursor === undefined ? {} : { before: cursor }),
      limit: TOPIC_TRANSCRIPT_PAGE_LIMIT,
    });
    if (!read.ok) {
      return { ok: false, failure: engineFailure(read.error) };
    }

    const page = read.page;
    pages.push([...page.rows]);
    pagesRead += 1;

    const startReached =
      target.previousAnchorMessageId !== null &&
      page.rows.some((row) => row.id === target.previousAnchorMessageId);

    if (!page.hasMore) {
      return { ok: true, value: { pages, exhausted: true } };
    }
    if (startReached) {
      return { ok: true, value: { pages, exhausted: false } };
    }
    if (page.nextBefore === null || page.nextBefore === sentCursor) {
      return { ok: false, failure: { code: "unreadable-transcript", message: PAGINATION_BROKEN } };
    }
    if (pagesRead >= TOPIC_TRANSCRIPT_MAX_PAGES) {
      return { ok: false, failure: { code: "transcript-too-long", message: TRANSCRIPT_TOO_LONG } };
    }
    cursor = page.nextBefore;
  }
}

/** Transcript order from the newest-first pages, with the first sighting of an id kept. */
function toTranscriptOrder(pages: readonly TopicTranscriptRow[][]): TopicTranscriptRow[] {
  const descending: TopicTranscriptRow[] = [];
  for (const page of pages) {
    for (const row of page) {
      descending.push(row);
    }
  }
  const ascending: TopicTranscriptRow[] = [];
  const seen = new Set<string>();
  for (let index = descending.length - 1; index >= 0; index -= 1) {
    const row = descending[index];
    if (row === undefined || seen.has(row.id)) {
      continue;
    }
    seen.add(row.id);
    ascending.push(row);
  }
  return ascending;
}

/** Where the span starts and ends in transcript order. */
interface SpanBounds {
  readonly startExclusive: number;
  readonly endExclusive: number;
  /** Rows the collected pages held, in transcript order. */
  readonly rowCount: number;
  /** The newest row the pages held; `null` when the session held none. */
  readonly lastMessageId: string | null;
  /** True when the previous boundary was named but is no longer in the session. */
  readonly previousAnchorMissing: boolean;
}

/**
 * Translate the marker pair into transcript indexes.
 *
 * A user or agent marker anchors on the last message of its topic, so that
 * message belongs to the span (`index + 1`). A summarizer marker anchors on the
 * first message of the next topic — the boundary it resolved — so the anchor
 * belongs to the next span (`index`). The previous marker's end is this span's
 * start, with the same rule applied to its author.
 */
function spanBoundsOf(
  rows: readonly TopicTranscriptRow[],
  target: TopicTarget,
  exhausted: boolean,
): TopicSettled<SpanBounds> {
  const indexById = new Map<string, number>();
  rows.forEach((row, index) => {
    if (!indexById.has(row.id)) {
      indexById.set(row.id, index);
    }
  });

  let endExclusive = rows.length;
  if (target.anchorMessageId !== null) {
    const anchorIndex = indexById.get(target.anchorMessageId);
    if (anchorIndex === undefined) {
      return {
        ok: false,
        failure: { code: "unreadable-transcript", message: TRANSCRIPT_UNREADABLE },
      };
    }
    endExclusive = target.createdBy === "summarizer" ? anchorIndex : anchorIndex + 1;
  }

  let startExclusive = 0;
  let previousAnchorMissing = false;
  if (target.previousAnchorMessageId !== null) {
    const previousIndex = indexById.get(target.previousAnchorMessageId);
    if (previousIndex === undefined) {
      if (!exhausted) {
        return {
          ok: false,
          failure: { code: "transcript-too-long", message: TRANSCRIPT_TOO_LONG },
        };
      }
      // The transcript no longer holds the older anchor. Reading from the start
      // is recoverable; inventing a cut point is not.
      startExclusive = 0;
      previousAnchorMissing = true;
    } else {
      startExclusive =
        target.previousCreatedBy === "summarizer" ? previousIndex : previousIndex + 1;
    }
  }

  return {
    ok: true,
    value: {
      startExclusive: Math.min(startExclusive, endExclusive),
      endExclusive,
      rowCount: rows.length,
      lastMessageId: rows.length === 0 ? null : (rows[rows.length - 1]?.id ?? null),
      previousAnchorMissing,
    },
  };
}

/** The rebuilt body and the span facts a show states about its two ends. */
interface RebuiltSpan {
  readonly messages: readonly TopicBodyMessage[];
  readonly bounds: SpanBounds;
}

/** Rebuild and clean the messages the target marker covers. */
async function rebuildSpan(
  ports: TopicPorts,
  agentId: string,
  target: TopicTarget,
  before: string | undefined,
): Promise<TopicSettled<RebuiltSpan>> {
  const collected = await collectSpanPages(ports, agentId, target, before);
  if (!collected.ok) {
    return collected;
  }

  const rows = toTranscriptOrder(collected.value.pages);
  const bounds = spanBoundsOf(rows, target, collected.value.exhausted);
  if (!bounds.ok) {
    return bounds;
  }

  const messages: TopicBodyMessage[] = [];
  for (const row of rows.slice(bounds.value.startExclusive, bounds.value.endExclusive)) {
    if (row.role !== "user" && row.role !== "assistant") {
      continue;
    }
    const text = cleanBodyText(row.text);
    if (text === null) {
      continue;
    }
    messages.push({ position: messages.length + 1, role: row.role, text });
  }

  return { ok: true, value: { messages, bounds: bounds.value } };
}

/* ------------------------------------------------------------------------- */
/* Show and export                                                           */
/* ------------------------------------------------------------------------- */

/** Read one topic's covered messages and assemble the text under a budget. */
export async function showTopic(
  ports: TopicPorts,
  request: TopicShowRequest,
): Promise<TopicSettled<TopicShowReading>> {
  const fields = readResolveFields(request);
  if (fields === null) {
    return { ok: false, failure: { code: "invalid-request", message: INVALID_SELECTOR } };
  }

  const record = readRecord(request);
  const full = record?.["full"] === true;
  const rawBefore = record?.["transcriptBefore"];
  if (rawBefore !== undefined && typeof rawBefore !== "string") {
    return {
      ok: false,
      failure: { code: "invalid-request", message: "The transcript cursor must be a string." },
    };
  }
  const transcriptBefore =
    typeof rawBefore === "string" && rawBefore !== ""
      ? (readText(rawBefore, TOPIC_MAX_ID_CHARS) ?? undefined)
      : undefined;

  const resolved = await resolveValidated(ports, fields);
  if (!resolved.ok) {
    return resolved;
  }

  const span = await rebuildSpan(ports, fields.agentId, resolved.value, transcriptBefore);
  if (!span.ok) {
    return span;
  }

  return {
    ok: true,
    value: assembleShow(resolved.value, span.value.messages, full, span.value.bounds),
  };
}
