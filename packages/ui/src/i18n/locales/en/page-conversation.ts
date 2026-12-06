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
  "page.conversation.model.title": "Model & reasoning",
  "page.conversation.model.modelLabel": "Model",
  "page.conversation.model.effortLabel": "Reasoning effort",
  "page.conversation.model.defaultEffort": "Model default",
  "page.conversation.model.agentScope":
    "This legacy conversation uses the agent’s model. Changes also affect conversations that inherit it.",
  "page.conversation.model.sessionScope": "Changes apply to this conversation.",
  "page.conversation.model.retryCurrent": "Retry reading current model",
  "page.conversation.model.select": "Choose a model",
  "page.conversation.model.empty": "No models are available.",
  "page.conversation.model.kept":
    "The engine reported a different model or reasoning effort after saving.",
  "page.conversation.model.apply": "Apply",
  "page.conversation.model.applying": "Applying…",
  "page.conversation.model.effortNone": "Off",
  "page.conversation.model.effortMinimal": "Minimal",
  "page.conversation.model.effortLow": "Low",
  "page.conversation.model.effortMedium": "Medium",
  "page.conversation.model.effortHigh": "High",
  "page.conversation.model.effortXhigh": "Extra high",
  "page.conversation.model.effortMax": "Maximum",
  "page.conversation.model.keptEngine": "The engine reports {model} at {effort}.",
  "page.conversation.files.attach": "Attach a file",
  "page.conversation.files.attachments": "Attachments",
  "page.conversation.files.remove": "Remove",
  "page.conversation.files.showText": "Show full text",
  "page.conversation.files.hideText": "Hide full text",
  "page.conversation.files.confirmText": "Include this text in my message",
  "page.conversation.files.confirmedText": "Text confirmed",
  "page.conversation.files.dismiss": "Dismiss",
  "page.conversation.files.image": "Preview of {name}",
  "page.conversation.files.attachmentLimit": "{name} exceeds an attachment limit.",
  "page.conversation.files.attachmentInvalid":
    "{name} could not be attached. Choose a supported image or UTF-8 text file.",
  "page.conversation.files.confirmBeforeSending":
    "Confirm the preview before sending a text attachment.",
  "page.conversation.files.attachmentUnknown":
    "The engine accepted the message. Attachment storage could not be confirmed yet.",
  "page.conversation.files.vision": "Image interpretation depends on the model.",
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
  "page.composer.slashContextLimitDesc": "Set or reset the context window of this conversation",
  "page.composer.slashContextPendingDesc":
    "Check for registered context changes that are not applied yet",
  "page.composer.slashHelpDesc": "List the commands available here",
  "page.composer.slashSettingsDesc": "Open Haruyuki settings",
  "page.composer.slashReloadDesc": "Reload settings and local mods",
  "page.composer.slashUsageDesc": "Open the context and cost page at its usage section",
  "page.composer.slashUnknown": "Unknown command",
  "page.composer.slashTerminalOnly": "This command is available in the terminal interface.",
  "page.composer.slashHostNative": "Use the window or editor controls for this action.",
  "page.composer.slashBackendOnly":
    "This command needs a backend that this connection does not provide.",
  "page.composer.slashClearUnconfirmed":
    "This backend has no confirmed equivalent for clearing messages.",
  "page.composer.slashRemoved": "This command was retired.",
  "page.composer.slashNotWired": "This action is not connected in this build yet.",
  "page.composer.slashTryPath": "Try {path}.",
  "page.composer.slashRenameTarget": "Choose what to rename",
  "page.composer.slashRenameAgent": "Rename current Agent",
  "page.composer.slashRenameConversation": "Rename current conversation",
  "page.composer.slashRenameCancel": "Cancel",
  "page.composer.slashCompactHelp":
    "Preview compaction. Add a topic number to select its first message as the cut point. Confirm the preview to apply.",
  "page.composer.slashCompactTopicsUnavailable": "The current topic index could not be read.",
  "page.composer.slashCommandPending": "Running command…",
  "page.composer.slashCommandCompleted": "Command completed.",
  "page.composer.slashCommandRefused": "The command was refused.",
  "page.composer.slashCommandUnknown": "The outcome is unknown. Check the result before retrying.",
  "page.composer.slashInvalidParams": "Remove the arguments and try again.",
  "page.composer.slashUnsupported": "This engine does not offer reload.",
  "page.composer.slashUnconfirmed":
    "Reload availability has not been confirmed for this conversation yet.",
  "page.composer.slashReloadPending": "Reloading…",
  "page.composer.slashReloadCompleted": "Reload completed.",
  "page.composer.slashReloadRefused": "The reload request was refused. You can try again.",
  "page.composer.slashReloadUnknown":
    "Reload may have completed. Check its effect before trying again.",
  // `/context-limit` answers with the act it performed, not only with the figure
  // that now applies: "set to" and "reset to the model's default" are different
  // things to have done, and a reader who reset a window they had changed needs
  // the sentence that says the default is back. `{limit}` is a count the
  // catalogue formats, like every other figure on the context page.
  "page.composer.slashContextLimitApplied": "Context window set to {limit, number} tokens.",
  "page.composer.slashContextLimitReset":
    "Context window reset to this model's default: {limit, number} tokens.",
  // Three refusals, each naming the one thing the reader can change: the number,
  // the flag, or nothing at all in a build with no write route. A refusal that
  // drew no sentence left the line in the box with no word about why.
  "page.composer.slashContextLimitBelowMinimum":
    "A context window must be at least {minimum, number} tokens. Add --override to set a smaller one.",
  "page.composer.slashContextLimitAboveDefault":
    "This model's default window is {default, number} tokens. Add --override to set a larger one.",
  "page.composer.slashContextLimitUnwired":
    "This build cannot set the context window from the composer yet.",
  // `/context pending` reports what the engine registered but has not applied.
  // The distinctions are the point: "no registered change" is hedged to the last
  // report because the engine renders an unreadable memory delta as a clean one,
  // a missing frozen prefix is not the same sentence as a clean prefix, and a
  // question nobody answered is never worded as "this engine cannot answer".
  "page.composer.slashContextPendingNone": "No registered context changes as of the last report.",
  "page.composer.slashContextPendingFound":
    "This conversation has context changes waiting to be applied.",
  "page.composer.slashContextPendingNoSnapshot":
    "This conversation has no frozen prefix yet, so there is nothing to compare.",
  "page.composer.slashContextPendingDirty":
    "Memory has uncommitted changes; they are not applied until committed.",
  "page.composer.slashContextPendingUnknown":
    "The memory part of the report could not be read, so the answer is unknown.",
  "page.composer.slashContextPendingRefused": "The engine refused the pending report: {reason}",
  "page.composer.slashContextPendingNoAnswer":
    "The engine did not answer, so pending changes cannot be judged.",
  // "Nobody asked" is not "the engine cannot answer". A build with no route to
  // the report never heard the engine say anything, so this sentence must not
  // claim what the engine offers.
  "page.composer.slashContextPendingNoRoute":
    "This build cannot ask the engine about pending context changes yet.",
  "page.composer.slashContextPendingUnavailable":
    "This engine build does not offer the pending-prefix report.",
  "page.composer.send": "Send",
  "page.composer.stop": "Stop",
  "page.composer.streaming": "Answering…",
  "page.composer.stopped": "This turn was stopped",
  "page.conversation.title": "Conversation",
  // A reminder is engine context the reader may ask to see. Neither sentence
  // may read as if the setting changed what the engine receives: it is a
  // presentation preference, and the engine gets the reminder either way.
  "page.conversation.systemReminder.label": "Engine reminder",
  "page.conversation.systemReminder.explanation":
    "The engine has injected this context into the turn it sends to the agent, so the agent receives it whatever this window draws. The switch is a display choice only: it changes what you see, never what the agent is sent.",
  "page.conversation.systemReminder.show": "Show system reminders",
  "page.conversation.systemReminder.reveal": "Show this reminder",
  "page.conversation.systemReminder.hide": "Hide this reminder",
  "page.conversation.systemReminder.defaultOff":
    "Off by default. No stored choice has been read yet, so this is the build's default and not a setting you made.",
  "page.composer.slashModsUnstated":
    "The engine has not reported mod commands for this conversation yet.",
  "page.composer.slashModsDocs": "Haruyuki mod command reference",
  "page.composer.slashModsEmpty": "The engine reported no mod commands for this conversation.",
  "page.composer.slashSkillUnavailable":
    "This skill action is unavailable for the current conversation.",
  "page.composer.slashSkillsEmpty":
    "The engine reported no available skills for this conversation.",
  "page.composer.slashSkillsUnstated":
    "The engine has not reported skills for this conversation yet.",
  "page.composer.slashSkillApproval": "Resolve the pending approval before running this command.",
  "page.composer.slashSkillAttachments": "Remove the attachments before running this command.",
  "page.composer.slashSkillSent": "Skill request submitted to the conversation.",
  // The conversation footer's workflow-run strip. A run's status word and
  // description are the engine's data and are drawn verbatim; these are the
  // page's own labels plus the sentences for an empty list, a run that left the
  // list, and the window the engine reported on the answer.
  "page.conversation.workflowRunsTitle": "Workflow runs in this conversation",
  "page.conversation.workflowRunsAgents": "Agents",
  "page.conversation.workflowRunsDone": "done",
  "page.conversation.workflowRunsRunning": "running",
  "page.conversation.workflowRunsFailed": "failed",
  "page.conversation.workflowRunsScheduled": "scheduled so far",
  "page.conversation.workflowRunsTokens": "tokens",
  "page.conversation.workflowRunsNoProgress": "the engine reported no progress for this run",
  "page.conversation.workflowRunsVanishedHeading": "No longer listed",
  "page.conversation.workflowRunsVanishedBody":
    "The engine no longer lists these runs for this conversation. A finished run stays listed for a while after it finishes, and a restarted engine lists nothing, so this page cannot say why one left.",
  "page.conversation.workflowRunsEmpty": "The engine lists no runs for this conversation.",
  "page.conversation.workflowRunsEmptyWithWindow":
    "The engine lists no runs for this conversation. {window}",
  "page.conversation.workflowRunsRetentionMinutes":
    "Finished runs are kept for {count, plural, one {# minute} other {# minutes}} after they finish, and are then dropped.",
  "page.conversation.workflowRunsRetentionSeconds":
    "Finished runs are kept for {count, plural, one {# second} other {# seconds}} after they finish, and are then dropped.",
  "page.conversation.workflowRunsScopeAgent": "agent",
  "page.conversation.workflowRunsScopeConversation": "conversation",
  "page.conversation.workflowRunsScopeHome": "home",
  "page.conversation.workflowRunsScopeConnection": "connection",
  // The one control the strip carries. It closes a row on this page and nothing
  // in the engine, so it is named for the row it closes rather than for a verb
  // the engine does not have.
  "page.conversation.workflowRunsDismissLabel": "Dismiss",
  "page.conversation.workflowRunsDismissRun": "Dismiss {run}",
};
