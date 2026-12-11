/**
 * Fixtures for the topic page tests.
 *
 * Every builder takes overrides so a test names only the field it is about. The
 * defaults describe a small, ordinary reading -- two blocks, two markers in write
 * order, an agent-wide reading with the full set of limitations -- because a test
 * that had to spell out every field would hide which one it changed.
 */

import { DEFAULT_TOPIC_TRANSLATOR, type TopicTranslator } from "./copy.js";
import type {
  TopicAllMarkerView,
  TopicAllReadingView,
  TopicBlockView,
  TopicBlocksReadingView,
  TopicContextReadingView,
  TopicMarkerView,
  TopicShowView,
} from "./types.js";

/** The translator the component tests draw with, unless they pass a fake one. */
export const translator: TopicTranslator = DEFAULT_TOPIC_TRANSLATOR;

/**
 * One block.
 *
 * @param overrides fields to replace
 * @returns the block
 */
export function block(overrides: Partial<TopicBlockView> = {}): TopicBlockView {
  return {
    index: 1,
    title: "Planning",
    markerNumber: 1,
    anchorMessageId: "msg-1",
    boundaryMessageId: "cut-1",
    messageCount: 4,
    tokens: 120,
    absorbedTitles: [],
    sparse: false,
    ...overrides,
  };
}

/**
 * One marker.
 *
 * @param overrides fields to replace
 * @returns the marker
 */
export function marker(overrides: Partial<TopicMarkerView> = {}): TopicMarkerView {
  return {
    number: 1,
    title: "Scope",
    author: "agent",
    createdAt: "2026-01-02T03:04:05.000Z",
    anchorMessageId: "msg-1",
    anchorInContext: true,
    boundaryMessageId: "cut-1",
    ...overrides,
  };
}

/**
 * One agent-wide marker row.
 *
 * @param overrides fields to replace
 * @returns the row
 */
export function allMarker(overrides: Partial<TopicAllMarkerView> = {}): TopicAllMarkerView {
  return { ...marker(), conversationId: "conv-1", ...overrides };
}

/**
 * The default blocks reading.
 *
 * @param overrides fields to replace
 * @returns the reading
 */
export function blocksReading(
  overrides: Partial<TopicBlocksReadingView> = {},
): TopicBlocksReadingView {
  return {
    mode: "blocks",
    conversationId: "conv-1",
    contextMessageCount: 12,
    blocks: [block()],
    ...overrides,
  };
}

/**
 * The default context reading.
 *
 * @param overrides fields to replace
 * @returns the reading
 */
export function contextReading(
  overrides: Partial<TopicContextReadingView> = {},
): TopicContextReadingView {
  return {
    mode: "context",
    conversationId: "conv-1",
    contextMessageCount: 12,
    markers: [marker()],
    ...overrides,
  };
}

/**
 * The default agent-wide reading.
 *
 * @param overrides fields to replace
 * @returns the reading
 */
export function allReading(overrides: Partial<TopicAllReadingView> = {}): TopicAllReadingView {
  return {
    mode: "all",
    agentId: "agent-1",
    markers: [allMarker()],
    degradation: {
      reasons: [
        "no-agent-wide-wire",
        "per-conversation-reads",
        "default-conversation-not-listed",
        "visibility-decided-by-host",
      ],
      unreadableConversations: [],
      capped: false,
    },
    ...overrides,
  };
}

/**
 * The default preview reading.
 *
 * The preview and the complete text differ on purpose: a test that checks the
 * export receives the complete one cannot pass by accident when the two are equal.
 *
 * @param overrides fields to replace
 * @returns the reading
 */
export function showReading(overrides: Partial<TopicShowView> = {}): TopicShowView {
  return {
    target: {
      number: 3,
      title: "Scope",
      author: "agent",
      createdAt: "2026-01-02T03:04:05.000Z",
      evicted: false,
    },
    text: "PREVIEW: the first message of the span",
    completeText: "COMPLETE: the first message of the span and the rest",
    bytes: 40,
    budgetBytes: 8000,
    completeBytes: 52,
    truncated: false,
    messageCount: 2,
    shownMessageCount: 2,
    omittedMessageCount: 0,
    ...overrides,
  };
}
