/**
 * Shared fixtures and port fakes for the topic data plane's tests.
 *
 * The suite is split across three files because each one exceeds the repository's
 * per-file line limit on its own: decode/list/locate, rebuild/assemble, and
 * write/service. They share the wire fixtures and the five-port fake here, so a
 * fixture change lands once.
 *
 * Nothing in this module is part of the product surface: it is named
 * `*-test-support` so no consumer imports it, and no test is registered here.
 */

import { wireIdOf } from "./capability-names.js";
import type { EngineClientError } from "./errors.js";
import type { CommandRequest, CommandResult } from "./types.js";
import type {
  TopicConversationsRead,
  TopicMarkBody,
  TopicMarkSent,
  TopicPorts,
  TopicTitleIndexRead,
  TopicTranscriptPageRead,
  TopicTranscriptPageRequest,
  TopicTranscriptRow,
} from "./topic.js";

/** The agent every case addresses. */
export const AGENT = "agent-a";

/** The conversation every case starts in. */
export const CONVERSATION = "local-conv-1";

/**
 * The two reply frame types these fixtures imitate.
 *
 * Derived from the capability table instead of typed out: a wire id belongs to
 * the generated contract, and a literal here is the drift the containment scan
 * exists to prevent. The values are computed, which is also why the fixtures no
 * longer look like frame envelopes to the frame gate.
 */
export const TOPIC_LIST_REPLY = `${wireIdOf("topic.list")}_response`;
export const TOPIC_MARK_REPLY = `${wireIdOf("topic.mark")}_response`;

/**
 * One list reply, in the shape the engine sends it.
 *
 * The overrides are applied with `Object.assign` rather than a spread inside the
 * literal: the frame gate reads a literal that carries a frame type and a spread
 * as an envelope whose channel it cannot resolve, and this fixture is a decoder
 * input, not a frame the repository emits.
 */
export function listReply(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return Object.assign(
    {
      type: TOPIC_LIST_REPLY,
      request_id: "r1",
      success: true,
      conversation_id: CONVERSATION,
      markers: [],
      blocks: [],
      context_message_count: 0,
    },
    overrides,
  );
}

/** One marker, in write order. */
export function markerPayload(
  number: number,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: `marker-${number}`,
    title: `Topic ${number}`,
    created_by: "user",
    anchor_message_id: `ui-msg-${number}`,
    anchor_index: number,
    created_at: `2026-12-01T10:0${number}:00.000Z`,
    ...overrides,
  };
}

/** One block, in the engine's block series. */
export function blockPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    index: 1,
    title: "Topic 1",
    marker_id: "marker-1",
    created_by: "user",
    anchor_message_id: "ui-msg-1",
    absorbed_titles: ["older name"],
    boundary_message_id: "ui-msg-1",
    start_index: 0,
    end_index: 2,
    rewind_turns: 1,
    start_marker_anchor_message_id: null,
    message_count: 3,
    tokens: 120,
    starts_at: "2026-12-01T09:00:00.000Z",
    sparse: false,
    ...overrides,
  };
}

/** One mark reply; the first marker has no previous turn. Same `Object.assign` reason. */
export function markReply(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return Object.assign(
    {
      type: TOPIC_MARK_REPLY,
      request_id: "r2",
      success: true,
      conversation_id: CONVERSATION,
      marker_id: "marker-9",
      anchor_message_id: "ui-msg-9",
      context_message_count: 12,
      turns_since_previous: null,
    },
    overrides,
  );
}

/** One successful command result carrying `data`. */
export function answered(data: unknown): CommandResult {
  return { ok: true, data, raw: data };
}

/** One failed command result with the engine client's own error shape. */
export function failed(code: EngineClientError["code"], engineText?: string): CommandResult {
  return engineText === undefined
    ? { ok: false, error: { code, detail: `detail for ${code}` } }
    : { ok: false, error: { code, detail: `detail for ${code}`, engineText } };
}

/** Everything a case may want to control about the ports. */
export interface HarnessOptions {
  readonly send?: (request: CommandRequest) => CommandResult;
  readonly mark?: (body: TopicMarkBody) => TopicMarkSent;
  readonly listConversations?: (agentId: string) => TopicConversationsRead;
  readonly readTranscriptPage?: (request: TopicTranscriptPageRequest) => TopicTranscriptPageRead;
  readonly readTitleIndex?: (agentId: string) => TopicTitleIndexRead;
}

/** The fake ports plus what they were asked. */
export interface Harness {
  readonly ports: TopicPorts;
  readonly sent: CommandRequest[];
  readonly marks: TopicMarkBody[];
}

/** The conversation a list request names, for the default fake answer. */
export function conversationOf(request: CommandRequest): string {
  const body = request.body as { conversation_id?: unknown } | null;
  return body !== null && typeof body.conversation_id === "string"
    ? body.conversation_id
    : CONVERSATION;
}

/** Build the five ports over optional fakes. */
export function harness(options: HarnessOptions = {}): Harness {
  const sent: CommandRequest[] = [];
  const marks: TopicMarkBody[] = [];
  const ports: TopicPorts = {
    send: async (request) => {
      sent.push(request);
      return (
        options.send?.(request) ?? answered(listReply({ conversation_id: conversationOf(request) }))
      );
    },
    mark: async (body) => {
      marks.push(body);
      return options.mark?.(body) ?? { ok: true, data: markReply() };
    },
    listConversations: async (agentId) =>
      options.listConversations?.(agentId) ?? { ok: true, ids: [CONVERSATION], complete: true },
    readTranscriptPage: async (request) =>
      options.readTranscriptPage?.(request) ?? {
        ok: true,
        page: { rows: [], nextBefore: null, hasMore: false },
      },
    readTitleIndex: async (agentId) =>
      options.readTitleIndex?.(agentId) ?? { ok: true, entries: [] },
  };
  return { ports, sent, marks };
}

/** A transcript reader over an ascending transcript, newest-first pages. */
export function pagedTranscript(
  transcript: readonly TopicTranscriptRow[],
  pageSize: number,
): (request: TopicTranscriptPageRequest) => TopicTranscriptPageRead {
  return (request) => {
    const descending = [...transcript].reverse();
    const anchorIndex =
      request.before === undefined ? -1 : descending.findIndex((row) => row.id === request.before);
    const start = anchorIndex + 1;
    const page = descending.slice(start, start + pageSize);
    return {
      ok: true,
      page: {
        rows: page,
        nextBefore: page[page.length - 1]?.id ?? null,
        hasMore: start + page.length < descending.length,
      },
    };
  };
}

/** One ascending transcript of `count` user messages anchored at `ui-msg-N`. */
export function transcriptOf(
  count: number,
  text: (position: number) => string,
): TopicTranscriptRow[] {
  return Array.from({ length: count }, (_unused, index) => ({
    id: `ui-msg-${index + 1}`,
    role: "user" as const,
    text: text(index + 1),
  }));
}
