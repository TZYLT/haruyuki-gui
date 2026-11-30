/**
 * The conversation surface.
 *
 * The conversation's empty and unavailable states, the message list's fold and
 * the composer.
 *
 * One part of the English catalogue; `en` in `../en.js` spreads it, and that
 * catalogue is the type source for `MessageKey`. A part is split by the key
 * prefixes it owns, so a new key is an edit to its own surface's module.
 */

export const pageConversation = {
  "page.conversation.empty.title": "No conversation yet",
  "page.conversation.empty.description": "Start typing to begin",
  "page.conversation.unavailable.title": "Conversation history is not available",
  "page.conversation.unavailable.description": "This window has no engine feed for history yet.",
  "page.conversation.loadOlder": "Load older messages",
  "page.conversation.retryLater": "Try again in a moment",
  "page.conversation.queued": "Received — starting this turn…",
  // The queue's length, on its own line above the composer. A plural because
  // English says "1 turn waiting" and "3 turns waiting" and a count that reads
  // wrong at one is the case a reader notices first.
  "page.conversation.queuedCount": "{count, plural, =1 {1 turn waiting} other {# turns waiting}}",
  "page.conversation.jumpLatest": "Jump to latest",
  // A long answer is folded in the message list. The label names the reader's
  // action, and the count beside it says how much of the answer is not drawn --
  // a plural because "1 line hidden" is the case a reader notices first.
  "page.message.collapse.expand": "Show the rest",
  "page.message.collapse.collapse": "Show less",
  "page.message.collapse.hidden": "{count, plural, one {# line hidden} other {# lines hidden}}",
  "page.composer.placeholder": "Say something… (Enter sends, Shift+Enter breaks the line)",
  "page.composer.commandMenu": "Commands",
  "page.composer.slashCompactDesc": "Compact this conversation",
  "page.composer.slashContextDesc": "Open the context and cost page",
  "page.composer.slashHelpDesc": "List the commands available here",
  "page.composer.slashReloadDesc": "Reload settings and local mods",
  "page.composer.slashUsageDesc": "Open the context and cost page at its usage section",
  "page.composer.slashUnknown": "Unknown command",
  "page.composer.slashInvalidParams": "Remove the arguments and try again.",
  "page.composer.slashUnsupported": "This engine does not offer reload.",
  "page.composer.slashUnconfirmed":
    "Reload availability has not been confirmed for this conversation yet.",
  "page.composer.slashSendAsMessage": "Send as a message",
  "page.composer.slashReloadPending": "Reloading…",
  "page.composer.slashReloadCompleted": "Reload completed.",
  "page.composer.slashReloadRefused": "The reload request was refused. You can try again.",
  "page.composer.slashReloadUnknown":
    "Reload may have completed. Check its effect before trying again.",
  "page.composer.send": "Send",
  "page.composer.stop": "Stop",
  "page.composer.streaming": "Answering…",
  "page.composer.stopped": "This turn was stopped",
  "page.conversation.title": "Conversation",
};
