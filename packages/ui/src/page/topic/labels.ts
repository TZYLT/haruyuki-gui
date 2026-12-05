/**
 * The lookup from a value the host hands over to the sentence that names it.
 *
 * One table per closed union, and a function each, because three components draw
 * these values -- the three list shapes, the preview panel -- and a second copy of
 * a mapping table is a second place a new reason or author has to be remembered.
 *
 * The tables are exhaustive over their union: a value added to a union without a
 * sentence becomes a type error here instead of falling through to a blank label.
 */

import type { TopicCopyKey } from "./copy.js";
import type { TopicAuthorView, TopicDegradationReason, TopicListMode } from "./types.js";

/** The sentence that names who wrote a marker. */
const AUTHOR_KEYS: Readonly<Record<TopicAuthorView, TopicCopyKey>> = {
  agent: "page.topic.author.agent",
  user: "page.topic.author.user",
  summarizer: "page.topic.author.summarizer",
  unknown: "page.topic.author.unknown",
};

/** The sentence that names one agent-wide limitation. */
const REASON_KEYS: Readonly<Record<TopicDegradationReason, TopicCopyKey>> = {
  "no-agent-wide-wire": "page.topic.all.reason.noAgentWideWire",
  "per-conversation-reads": "page.topic.all.reason.perConversationReads",
  "default-conversation-not-listed": "page.topic.all.reason.defaultConversationNotListed",
  "visibility-decided-by-host": "page.topic.all.reason.visibilityDecidedByHost",
  "enumeration-truncated": "page.topic.all.reason.enumerationTruncated",
};

/** The label on one shape's switch button. */
const MODE_LABEL_KEYS: Readonly<Record<TopicListMode, TopicCopyKey>> = {
  blocks: "page.topic.mode.blocks",
  context: "page.topic.mode.context",
  all: "page.topic.mode.all",
};

/** The hint under the switch that explains the shape's numbering. */
const MODE_HINT_KEYS: Readonly<Record<TopicListMode, TopicCopyKey>> = {
  blocks: "page.topic.modeHint.blocks",
  context: "page.topic.modeHint.context",
  all: "page.topic.modeHint.all",
};

/**
 * The sentence naming one marker's author.
 *
 * @param author the author value
 * @returns the copy key
 */
export function authorLabelKey(author: TopicAuthorView): TopicCopyKey {
  return AUTHOR_KEYS[author];
}

/**
 * The sentence naming one agent-wide limitation.
 *
 * @param reason the limitation
 * @returns the copy key
 */
export function degradationReasonKey(reason: TopicDegradationReason): TopicCopyKey {
  return REASON_KEYS[reason];
}

/**
 * The label of one list shape.
 *
 * @param mode the shape
 * @returns the copy key
 */
export function modeLabelKey(mode: TopicListMode): TopicCopyKey {
  return MODE_LABEL_KEYS[mode];
}

/**
 * The hint explaining one list shape's numbering.
 *
 * @param mode the shape
 * @returns the copy key
 */
export function modeHintKey(mode: TopicListMode): TopicCopyKey {
  return MODE_HINT_KEYS[mode];
}
