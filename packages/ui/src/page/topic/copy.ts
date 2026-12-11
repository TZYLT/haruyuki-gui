/**
 * The sentences this page draws, their English defaults, and the translator that
 * resolves them.
 *
 * ## Why the keys live with the module and the text arrives by injection
 *
 * The shared catalogues under `i18n/locales` are owned by the copy package, and
 * this module may not edit them. So it declares the keys it needs, ships an
 * English default for each, and accepts a translator through the page's `t`
 * prop. A host that owns the catalogue resolves these keys to its own locale; a
 * test or a shell that has not wired the catalogue yet gets the defaults.
 *
 * ## Why the defaults are templates
 *
 * Four sentences need a number in them -- a byte count, a message count, a title
 * length. The module ships them as `{name}` templates and substitutes the named
 * arguments itself, so a translation can reorder the sentence and a catalogue
 * that carries the same placeholder names can be handed in unchanged. Substitution
 * is literal: a value is inserted verbatim, and a template placeholder with no
 * supplied value is left visible rather than silently emptied.
 *
 * ## Why a resolved translator is a function
 *
 * A caller may pass the same override map to two pages. Resolving on every call
 * keeps the map immutable, and returning a function (rather than a mutable merged
 * object) means a component cannot accidentally change the next caller's wording.
 */

/**
 * The English defaults, one per key this page draws.
 *
 * Frozen so a caller cannot edit them for the next one. Keys follow the shared
 * catalogue's grammar -- a closed namespace, then two to four lowerCamelCase
 * segments -- so they can be copied into a catalogue without renaming.
 */
export const TOPIC_COPY_DEFAULTS = Object.freeze({
  "page.topic.modeLabel": "Topic list shape",
  "page.topic.mode.blocks": "Blocks",
  "page.topic.mode.context": "Markers",
  "page.topic.mode.all": "Agent-wide",
  "page.topic.modeHint.blocks":
    "Block numbers come from the compaction series. A #n chip is the marker's write order, and it is what the preview opens.",
  "page.topic.modeHint.context":
    "Markers in context order. A row keeps its write-order #n even when its position moves.",
  "page.topic.modeHint.all":
    "Agent-wide markers are newest first. Each #n counts inside its own conversation.",

  "page.topic.loading": "Reading topics…",
  "page.topic.idleTitle": "No conversation is open",
  "page.topic.idleDescription": "Open a conversation to read its topic blocks and markers.",
  "page.topic.retry": "Read again",
  "page.topic.errorTitle": "Topics could not be read",
  "page.topic.refusedTitle": "The engine refused the topic request",

  "page.topic.blocks.summary": "Blocks of the current context ({messages} messages)",
  "page.topic.context.summary": "Markers in context order ({messages} messages in the context)",
  "page.topic.all.summary": "Markers this agent-wide read returned, newest first ({count})",
  "page.topic.block.label": "Block {index}",
  "page.topic.block.untitled": "Untitled block",
  "page.topic.block.absorbed": "Absorbed: {titles}",
  "page.topic.block.sparse": "Sparse",
  "page.topic.marker.label": "#{number}",
  "page.topic.marker.untitled": "Untitled topic",
  "page.topic.row.messages": "{count} messages",
  "page.topic.row.tokens": "{count} tokens",
  "page.topic.row.anchor": "Anchor {id}",
  "page.topic.row.previewAction": "Preview",
  "page.topic.row.previewName": "Preview {label}",
  "page.topic.row.jumpAction": "Open",
  "page.topic.row.jumpName": "Open {label} in the conversation",
  "page.topic.jump.pending": "Opening the conversation at this topic…",
  "page.topic.jump.landed": "The conversation is open at this topic.",
  "page.topic.jump.boundary":
    "The marker's anchor is not on this page, so the topic boundary was used.",
  "page.topic.jump.unavailableTitle": "This topic can no longer be opened",
  "page.topic.jump.unavailableFallback":
    "The conversation no longer holds the message this topic points at.",
  "page.topic.jump.failedTitle": "The topic could not be opened",
  "page.topic.conversation.label": "Conversation {id}",
  "page.topic.author.agent": "Written by the agent",
  "page.topic.author.user": "Written by the user",
  "page.topic.author.summarizer": "Written by the summarizer",
  "page.topic.author.unknown": "Author not reported",

  "page.topic.blocks.emptyTitle": "No topic blocks yet",
  "page.topic.blocks.emptyDescription":
    "The engine has not divided the current context into topic blocks.",
  "page.topic.context.emptyTitle": "No topics recorded",
  "page.topic.context.emptyDescription":
    "No topic marker has been written in this conversation yet.",
  "page.topic.all.emptyTitle": "No topics for this agent",
  "page.topic.all.emptyDescription":
    "None of the conversations this reading could see has a topic marker.",

  "page.topic.all.baseline":
    "This list is not one engine snapshot. The engine has no agent-wide topic list, so it was assembled by reading one conversation at a time.",
  "page.topic.all.reason.noAgentWideWire": "The engine exposes no agent-wide list wire for topics.",
  "page.topic.all.reason.perConversationReads":
    "Each row came from its own read, so one conversation may have changed while another was read.",
  "page.topic.all.reason.defaultConversationNotListed":
    "The implicit default conversation cannot be enumerated, so its topics may be missing.",
  "page.topic.all.reason.visibilityDecidedByHost":
    "Visibility is the host's decision: hidden conversations are not enumerated, and the host chooses which conversations this reading may see.",
  "page.topic.all.reason.enumerationTruncated":
    "The conversation list was truncated, so some conversations were not read.",
  "page.topic.all.unreadableTitle": "Conversations that could not be read ({count})",
  "page.topic.all.unreadableRow": "{conversationId}: {message}",

  "page.topic.show.title": "Topic preview",
  "page.topic.show.close": "Close preview",
  "page.topic.show.loading": "Rebuilding the topic text…",
  "page.topic.show.refusedTitle": "The engine refused the topic preview",
  "page.topic.show.errorTitle": "The topic text could not be rebuilt",
  "page.topic.show.markerLabel": "Marker #{number}",
  "page.topic.show.untitled": "Untitled topic",
  "page.topic.show.bytes": "{bytes} of {budget} bytes",
  "page.topic.show.completeBytes": "The complete text is {bytes} bytes.",
  "page.topic.show.truncated":
    "The preview is cut at the byte budget. The export text is complete.",
  "page.topic.show.messagesShown": "{shown} of {total} messages shown",
  "page.topic.show.evicted": "The anchor message is no longer in the context.",
  "page.topic.show.export": "Export",
  "page.topic.show.exportNote": "The host writes the complete text to a file.",

  "page.topic.mark.title": "Mark a topic",
  "page.topic.mark.description":
    "Name the topic that just ended. The marker is written against the newest message.",
  "page.topic.mark.titleLabel": "Topic title",
  "page.topic.mark.submit": "Write marker",
  "page.topic.mark.titleEmpty": "A topic title is required.",
  "page.topic.mark.titleTooLong": "The title is {count} characters; the limit is {max}.",
  "page.topic.mark.charCount": "{count}/{max} characters",
  "page.topic.mark.saving": "Writing the marker…",
  "page.topic.mark.written": "The engine wrote the marker.",
  "page.topic.mark.writtenDetail": "Marker {id}.",
  "page.topic.mark.writtenFirst": "Marker {id}; this is the first marker of the conversation.",
  "page.topic.mark.refusedTitle": "The engine refused the marker",
  "page.topic.mark.failedTitle": "The marker write could not be completed",
  "page.topic.mark.unavailable": "This host has no marker write action, so no write form is shown.",
  "page.topic.mark.readOnly": "This conversation is read-only, so no marker can be written here.",
} as const satisfies Record<string, string>);

/** One copy key this page draws. */
export type TopicCopyKey = keyof typeof TOPIC_COPY_DEFAULTS;

/** The named values a template may carry. */
export type TopicCopyValues = Readonly<Record<string, string | number>>;

/** A translator for this page's keys; a host resolves them to its own locale. */
export type TopicTranslator = (key: TopicCopyKey, values?: TopicCopyValues) => string;

/** Every key, in declaration order; useful to a host that audits the catalogue. */
export const TOPIC_COPY_KEYS: readonly TopicCopyKey[] = Object.freeze(
  Object.keys(TOPIC_COPY_DEFAULTS) as TopicCopyKey[],
);

/** A `{name}` placeholder. Only the placeholder itself is replaced. */
const PLACEHOLDER = /\{([A-Za-z][A-Za-z0-9]*)\}/g;

/**
 * Substitute named values into one template.
 *
 * Replacement is literal, so a value that contains braces is inserted unchanged
 * rather than being parsed as another placeholder. A placeholder with no supplied
 * value stays visible: an empty string would hide a missing sentence part, and a
 * visible `{max}` in a test is a defect somebody can find.
 *
 * @param template the sentence with `{name}` placeholders
 * @param values the named values; omitted means no substitution
 * @returns the sentence with the supplied values inserted
 */
export function fillTopicTemplate(template: string, values?: TopicCopyValues): string {
  if (values === undefined) {
    return template;
  }

  return template.replace(PLACEHOLDER, (placeholder: string, name: string) => {
    const value = values[name];

    return value === undefined ? placeholder : String(value);
  });
}

/** The translator that answers from {@link TOPIC_COPY_DEFAULTS}. */
export const DEFAULT_TOPIC_TRANSLATOR: TopicTranslator = (key, values) =>
  fillTopicTemplate(TOPIC_COPY_DEFAULTS[key], values);

/**
 * Build a translator that prefers a caller's strings over the defaults.
 *
 * @param overrides the copy package's resolved strings, when it has them
 * @returns a translator that resolves every key this page draws
 */
export function topicTranslator(
  overrides?: Partial<Record<TopicCopyKey, string>>,
): TopicTranslator {
  if (overrides === undefined) {
    return DEFAULT_TOPIC_TRANSLATOR;
  }

  const resolved: Record<TopicCopyKey, string> = { ...TOPIC_COPY_DEFAULTS };

  for (const key of TOPIC_COPY_KEYS) {
    const value = overrides[key];

    if (value !== undefined) {
      resolved[key] = value;
    }
  }

  return (key, values) => fillTopicTemplate(resolved[key], values);
}
