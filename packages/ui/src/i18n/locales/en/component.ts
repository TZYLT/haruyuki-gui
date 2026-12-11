/**
 * The shared components.
 *
 * Form controls, message blocks, transcript lines, the terminal panel and the
 * reconnect banner: the strings a component carries wherever it is mounted.
 *
 * One part of the English catalogue; `en` in `../en.js` spreads it, and that
 * catalogue is the type source for `MessageKey`. A part is split by the key
 * prefixes it owns, so a new key is an edit to its own surface's module.
 */

export const component = {
  "component.input.placeholder": "Enter a value",
  "component.select.placeholder": "Select an option",
  "component.select.empty": "No matching options",
  "component.dialog.title": "Confirm",
  "component.dialog.close": "Close dialog",
  "component.tag.remove": "Remove",
  "component.alert.dismiss": "Dismiss alert",
  "component.form.required": "This field is required",
  // The message renderers own only the words around the data. The payload
  // itself (`info`, a tool name, a notice title or text, an error message) is
  // displayed exactly as the engine wrote it, so none of those strings are
  // catalogue entries. `unknownLabel` and `errorType` carry the raw value as an
  // argument because the sentence's punctuation belongs to the language.
  "component.message.imagePlaceholder": "Image: {description}",
  "component.message.codeLabel": "Code",
  "component.message.toolUnnamed": "Tool call",
  "component.message.toolNoArguments": "No arguments",
  "component.message.toolArguments": "Arguments",
  "component.message.toolRunning": "Running",
  "component.message.toolAwaitingApproval": "Waiting for approval",
  "component.message.toolExitCode": "Exit code {code}",
  "component.message.toolResult": "Result",
  "component.message.toolDuration": "{milliseconds} ms",
  "component.message.approvalDeny": "Deny",
  "component.message.approvalAllowOnce": "Allow just this once",
  "component.message.approvalNoSuggestions":
    "The engine offered no answer options; you can only decline.",
  "component.message.approvalBlockedPath": "Blocked path: {path}",
  "component.message.approvalInputTruncated":
    "Showing the first {shown} of {total} characters of the arguments.",
  "component.message.approvalContextVisible": "This request belongs to the tool call shown above.",
  "component.message.approvalContextMissing":
    "This request names tool call {toolCallId}, which is not on screen.",
  "component.message.approvalContextUnnamed":
    "The engine did not name the tool call this request belongs to.",
  "component.message.approvalPersisted":
    "This rule is remembered by the engine; there is no place in this interface to cancel it.",
  "component.message.approvalConfirm": "Confirm",
  "component.message.approvalCancel": "Cancel",
  "component.message.topicDividerTitle": "Topic: {title}",
  "component.message.topicCurrentTitle": "Current topic: {title}",
  "component.message.subagentAnchor": "Delegated → {total} subagent runs · {running} running",
  "component.message.subagentAnchorIdle": "Delegated → {total} subagent runs · all finished",
  "component.transcript.title": "Subagent transcript",
  "component.transcript.loading": "Reading the subagent's transcript…",
  "component.transcript.empty": "This subagent has no messages to read yet.",
  "component.transcript.unavailable":
    "This subagent has no conversation of its own, so its transcript cannot be read.",
  "component.transcript.close": "Back to the conversation",
  "component.transcript.retry": "Try again",
  "component.transcript.pick": "Choose a subagent run",
  "component.message.reasoningLabel": "Reasoning",
  "component.message.recallSummary": "Recalled {items, plural, one {# passage} other {# passages}}",
  "component.message.recallTranscript":
    "{count, plural, one {# earlier conversation} other {# earlier conversations}}",
  "component.message.recallMemory":
    "{count, plural, one {# memory passage} other {# memory passages}}",
  "component.message.errorLabel": "Error",
  "component.message.errorType": "Type: {type}",
  "component.message.errorDetail": "Original detail",
  "component.message.unknownLabel": "Unrecognised block type: {type}",
  "component.message.unknownType": "unknown type",
  "component.message.noticeSystem": "System notice",
  "component.message.noticeTask": "Background task",
  // The panel's own copy. Two of these are not decoration: the phase sentences
  // are the only place the user learns whether a process died or never started,
  // and the paste sentences are the only warning before several commands run.
  //
  // `phaseIdleOffline` and `phaseIdleReady` are two keys for one phase on
  // purpose. "Idle" means both "nothing has been asked of the engine yet" and
  // "the connection came back and you may start again"; one sentence covering
  // both tells a user who just lost a shell that they never had one.
  "component.terminal.phaseIdleOffline": "Not connected to the engine",
  // Two notices rather than two phases: neither of these is a fact about a
  // session. The first says the channel is down and a retry may work; the second
  // says this build does not have the capability and a retry cannot.
  // The marker painted into the terminal when the peer dropped bytes for it. A
  // catalogue key rather than a literal, because the sink is told it can supply
  // no text of its own: the word for "omitted" belongs here.
  "component.terminal.droppedBytes": "[omitted {bytes} bytes]",
  "component.terminal.noticeChannelUnavailable": "Cannot reach the engine right now",
  "component.terminal.noticeNotImplemented": "This is not available in this build yet",
  "component.terminal.phaseIdleReady": "Connection restored; reopen to start a new session",
  "component.terminal.phaseStarting": "Starting the shell",
  "component.terminal.phaseRunning": "Running",
  "component.terminal.phaseExited": "Exited with code {code}",
  // `{detail}` is the engine's own untranslated text, placed in a sentence we
  // own: the engine knows why the spawn failed, this catalogue knows how to ask.
  "component.terminal.phaseFailed": "The shell could not be started: {detail}",
  "component.terminal.phaseDisconnected": "The engine disconnected and ended this shell",
  "component.terminal.action.reopen": "Reopen",
  "component.terminal.action.stop": "Stop",
  "component.terminal.action.clear": "Clear",
  "component.terminal.action.clearAll": "Clear scrollback",
  "component.terminal.action.clearAllHint": "Also removes the lines above the viewport",
  "component.terminal.action.fontSmaller": "Smaller terminal text",
  "component.terminal.action.fontLarger": "Larger terminal text",
  "component.terminal.action.more": "More actions",
  "component.terminal.menu.copy": "Copy",
  "component.terminal.menu.paste": "Paste",
  "component.terminal.menu.selectAll": "Select all",
  "component.terminal.menu.search": "Search",
  "component.terminal.menu.export": "Export",
  "component.terminal.menu.openExternal": "Open this folder in the system terminal",
  "component.terminal.paste.confirmTitle": "Paste {lines} lines?",
  "component.terminal.paste.confirmMessage":
    "The shell will run each of the {lines} lines as it receives them.",
  "component.terminal.a11y.region": "Terminal",
  // The search bar. `matchCount` is a plural because English says "1 match" and
  // "3 matches"; Chinese selects only `other`, so its single branch carries the
  // same two placeholders and the placeholder check keeps the pair honest.
  // `prevMatch`/`nextMatch` are the two arrows' accessible names, not their
  // tooltips: a control nobody can identify by ear is a control half the users
  // cannot operate.
  "component.terminal.search.placeholder": "Find in scrollback",
  "component.terminal.search.noMatch": "No matches",
  "component.terminal.search.prevMatch": "Previous match",
  "component.terminal.search.nextMatch": "Next match",
  "component.terminal.search.matchCount":
    "Match {index} of {count, plural, one {# match} other {# matches}}",
  // The addon stops collecting at its highlight limit, so a count that reached it
  // is a lower bound, not a number. It gets its own sentence instead of a "+"
  // glued onto the one above: the branch is "this number could be wrong", and a
  // user who disproves a plain count stops trusting the counts that were exact.
  "component.terminal.search.matchCountAtLeast":
    "Match {index} of at least {count, plural, one {# match} other {# matches}}",
  // Wording states only what is known: a connection is being re-established, a
  // number of approvals stopped being answerable, older messages exist. Nothing
  // here promises when, because a reconnect can fail for longer than any sentence
  // could honestly cover.
  "component.reconnect.reconnecting": "Reconnecting",
  "component.reconnect.staleApprovals":
    "{count, plural, =0 {No approvals expired while offline} one {1 approval expired while offline} other {# approvals expired while offline}}",
  "component.reconnect.olderAvailable": "Older messages available",
};
