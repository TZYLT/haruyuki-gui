/**
 * The topics page body.
 *
 * The sentences the shared topics page draws, under the `page.topic.` prefix.
 * Three list shapes are named separately because they are different facts: the
 * blocks of the current context, the markers in context order, and the
 * agent-wide read that is assembled one conversation at a time. The number a
 * marker shows is its write order, not a block index, and the copy says so.
 *
 * The agent-wide "why this is not one snapshot" sentences the page can show are
 * declared in `page.topic.reason.*`: each is one limitation of that reading, and
 * the page draws them as a list under the baseline sentence.
 *
 * `page.topic.title` names the page, and `page.topic.notWired` is the sentence
 * a shell shows when no topic reading is wired in the build.
 *
 * One part of the English catalogue; `en` in `../en.js` spreads it, and that
 * catalogue is the type source for `MessageKey`.
 */

export const pageTopic = {
  "page.topic.title": "Topics",
  "page.topic.notWired": "Topic markers are not wired in this build.",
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
  "page.topic.reason.noAgentWideWire": "The engine exposes no agent-wide list wire for topics.",
  "page.topic.reason.perConversationReads":
    "Each row came from its own read, so one conversation may have changed while another was read.",
  "page.topic.reason.defaultConversationNotListed":
    "The implicit default conversation cannot be enumerated, so its topics may be missing.",
  "page.topic.reason.visibilityDecidedByHost":
    "Visibility is the host's decision: hidden conversations are not enumerated, and the host chooses which conversations this reading may see.",
  "page.topic.reason.enumerationTruncated":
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
  // Jumping from a marker to its message. The four answers are kept apart: a jump
  // in progress, a completed jump, a jump that landed on the topic boundary rather
  // than the marker, and a marker the conversation no longer holds.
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
};
