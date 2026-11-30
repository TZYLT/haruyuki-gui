/**
 * The English message catalogue.
 *
 * This file is the **type source** for the whole i18n layer: `MessageKey` is
 * `keyof typeof en`, so a key that does not exist here is a compile error at the
 * call site. That is why the catalogue is a TypeScript module and not JSON -- a
 * JSON file would need a separate type generation step, and until that step ran
 * a typo in `t()` would be a runtime string.
 *
 * Key rules: a namespace from a closed set, then two to four
 * `lowerCamelCase` segments. The four-segment ceiling is deliberate: a deeper
 * path means the sentence should be composed from smaller pieces, not addressed
 * by a longer id.
 *
 * Values are ICU MessageFormat. Named arguments only -- positional arguments are
 * banned because they make a translation reorder silently wrong.
 */

import type { LocaleMessages } from "../types.js";

/** The English catalogue. Also the shape all other catalogues must match. */
export const en = {
  // ---------------------------------------------------------------- common
  "common.action.cancel": "Cancel",
  "common.action.confirm": "Confirm",
  "common.action.delete": "Delete",
  "common.action.save": "Save",
  "common.state.loading": "Loading",
  "common.state.empty": "Nothing here yet",
  "common.state.error": "Something went wrong",

  // ----------------------------------------------------------------- crash
  // The full-window surface that replaces the shell after an engine or renderer
  // death. The two detail messages carry the facts the user needs to report it;
  // the generic description is what an unrecognised route shows.
  "common.crash.engineTitle": "The engine stopped unexpectedly",
  "common.crash.rendererTitle": "The interface stopped",
  "common.crash.description":
    "The application stopped because a process it depends on ended unexpectedly. Exporting a diagnostics bundle is the best way to report what happened.",
  "common.crash.engineDetails":
    "The engine exited with code {code} (signal {signal}). The diagnostics bundle contains the details.",
  "common.crash.rendererDetails":
    "The interface process stopped (reason {reason}, exit code {exitCode}). The diagnostics bundle contains the details.",
  "common.crash.export": "Export diagnostics",
  "common.crash.restart": "Restart application",
  "common.crash.quit": "Quit application",
  "common.crash.bridgeUnavailable":
    "The diagnostics bridge is unavailable, so this action cannot run.",
  "common.crash.notAvailable": "not reported",
  "common.crash.watchdogNotActive":
    "The engine watchdog was not confirmed active ({state}); see the diagnostics bundle.",

  // ----------------------------------------------------------------- about
  // The about window's own copy. The five update results are five sentences
  // rather than one sentence and a flag, because "there is no newer version",
  // "GitHub refused" and "GitHub could not be reached" are three different
  // answers and a user who reads any of them as the first is being misled.
  //
  // `rateLimitHint` is a line of its own: the first sentence says the check
  // failed, and the second says why the reader cannot fix it by retrying now.
  "common.about.title": "About Haruyuki",
  "common.about.version": "Software version",
  "common.about.engine": "Engine",
  "common.about.engineVersion": "Engine version",
  "common.about.engineSource": "Engine source",
  "common.about.sourceBundled": "Bundled with the application",
  "common.about.sourceExternal": "Chosen by you",
  "common.about.sourcePath": "Found on PATH",
  "common.about.lastResult": "Last verification",
  "common.about.lastResultOk": "Passed",
  "common.about.lastResultEntryMismatch": "Entry hash mismatch",
  "common.about.lastResultTreeMismatch": "Tree hash mismatch",
  "common.about.lastResultMissing": "Not checked",
  "common.about.lastResultUnknown": "Not checked",
  "common.about.license": "License",
  "common.about.licenseLine": "Released under the Apache License 2.0.",
  "common.about.openLicense": "Open LICENSE",
  "common.about.openNotice": "Open NOTICE",
  "common.about.openThirdParty": "Open THIRD-PARTY",
  "common.about.repo": "Repository",
  "common.about.repoUrl": "Address",
  "common.about.issue": "Report an issue",
  "common.about.environment": "Environment",
  "common.about.platform": "System",
  "common.about.arch": "Architecture",
  "common.about.electron": "Electron",
  "common.about.node": "Node",
  "common.about.checkUpdate": "Check for updates",
  "common.about.update.checking": "Checking…",
  "common.about.update.available": "Version v{latest} is available (current v{current})",
  "common.about.update.upToDate": "You are up to date (v{current})",
  "common.about.update.openPage": "Open the download page",
  "common.about.update.failedRateLimit": "Check failed: the update quota is exhausted",
  "common.about.update.rateLimitHint":
    "Unauthenticated requests are limited to 60 per hour per egress IP; try again later",
  "common.about.update.failedNetwork": "Check failed: GitHub could not be reached",
  "common.about.update.noRelease": "This software has not been released through any channel yet",
  "common.about.openFailed": "The file could not be opened: {detail}",
  "common.about.unavailable": "Not available",
  "common.about.bridgeUnavailable":
    "The application bridge is unavailable, so this window cannot show the facts it needs.",

  // ------------------------------------------------------------ diagnostics
  // The panel's own vocabulary. The two option labels carry their scope and risk
  // in the same sentence rather than in a tooltip: what a checkbox includes is
  // the one thing a user must not have to go looking for.
  "common.diagnostics.title": "Export diagnostics",
  "common.diagnostics.sessionContent":
    "Include the most recent 200 messages from this session (tool names, arguments and results; never API keys or tokens)",
  "common.diagnostics.minidump":
    "Include the crash dump (minidump); it may contain sensitive data from memory",
  "common.diagnostics.export": "Export",
  "common.diagnostics.cancel": "Cancel",
  "common.diagnostics.close": "Close",
  "common.diagnostics.noSession": "No active session",
  "common.diagnostics.emptySessionNote":
    "This build has no session source, so the bundle will contain an empty placeholder with a note saying so",
  "common.diagnostics.phaseCollect": "Collecting files",
  "common.diagnostics.phaseCompress": "Compressing the bundle",
  "common.diagnostics.phaseWrite": "Writing the archive",
  "common.diagnostics.progress": "Working: {done} of {total}",
  "common.diagnostics.exported": "Exported to {path} ({size} bytes)",
  "common.diagnostics.failed": "Export failed",
  "common.diagnostics.saveTitle": "Save diagnostic bundle",
  "common.diagnostics.zipFilter": "Zip archive",
  "common.diagnostics.capTitle": "Diagnostic bundle is larger than 50 MB",
  "common.diagnostics.capMessage": "The bundle would be {size}, over the {limit} limit.",
  "common.diagnostics.capFull": "Save everything",
  "common.diagnostics.capReduce": "Reduce to the limit",
  "common.diagnostics.successTitle": "Diagnostics exported",
  "common.diagnostics.successMessage": "Saved {size} to {path}",
  "common.diagnostics.openFolder": "Open folder",
  "common.diagnostics.retry": "Retry",
  "common.diagnostics.bridgeUnavailable":
    "The diagnostics bridge is unavailable, so the bundle cannot be exported",

  // ------------------------------------------------------------------ menu
  // The Help menu is the shell's one application-specific menu. Its labels are
  // keys like any renderer string: the menu and the two dialogs it opens must
  // not disagree about a word, and the cleanup count belongs in the label a
  // user reads rather than only in the dialog.
  "common.menu.title": "Help",
  "common.menu.exportDiagnostics": "Export Diagnostics…",
  "common.menu.openLogs": "Open Logs Folder",
  "common.menu.restart": "Restart Application",
  "common.menu.cleanupStale": "Clean Up Leftover Engines…",
  "common.menu.cleanupStaleCount": "Clean Up Leftover Engines ({count})…",
  "common.menu.cleanupTitle": "Leftover engine processes",
  "common.menu.cleanupMessage":
    "{count} engine process(es) from an earlier run could not be identified with confidence. Check each one before ending it:\n\n{details}",
  "common.menu.cleanupConfirm": "End Processes",
  "common.menu.cleanupCancel": "Cancel",
  "common.menu.cleanupDone": "Ended {count} leftover engine process(es).",
  "common.menu.cleanupFailed": "Some leftover processes could not be ended.",
  "common.menu.openLogsFailed": "The logs folder could not be opened.",
  // The one way into the about window. "Check for updates" is the button inside
  // that window (`common.about.checkUpdate`), not a second menu item.
  "common.menu.about": "About Haruyuki",

  // ------------------------------------------------------------- component
  "component.input.placeholder": "Enter a value",
  "component.select.placeholder": "Select an option",
  "component.select.empty": "No matching options",
  "component.dialog.title": "Confirm",
  "component.dialog.close": "Close dialog",
  "component.tag.remove": "Remove",
  "component.alert.dismiss": "Dismiss alert",
  "component.form.required": "This field is required",

  // ------------------------------------------------------------- message blocks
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
  "component.message.errorLabel": "Error",
  "component.message.errorType": "Type: {type}",
  "component.message.errorDetail": "Original detail",
  "component.message.unknownLabel": "Unrecognised block type: {type}",
  "component.message.unknownType": "unknown type",
  "component.message.noticeSystem": "System notice",
  "component.message.noticeTask": "Background task",

  // ------------------------------------------------------- terminal panel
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

  // ------------------------------------------------------------------ page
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
  "page.composer.slashHelpDesc": "List the commands available here",
  "page.composer.slashReloadDesc": "Reload settings and local mods",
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

  // ------------------------------------------------------------ compaction
  // The compaction panel's copy. There is one failure sentence per failure kind
  // because the panel branches on the kind; the three downgrade sentences are
  // kept apart for the same reason -- "the model refused" and "the structured
  // output was unavailable" are different problems, and one merged "summary
  // failed" would hide which one happened.
  "page.compaction.title": "Context compaction",
  "page.compaction.preparing": "Preparing the compaction…",
  "page.compaction.committing": "Compacting…",
  "page.compaction.cancel": "Cancel",
  "page.compaction.confirm": "Confirm compaction",
  "page.compaction.retry": "Try again",
  "page.compaction.reprepare": "Prepare again",
  "page.compaction.close": "Close",
  "page.compaction.overview.heading": "Overview",
  "page.compaction.overview.expand": "Show more",
  "page.compaction.overview.collapse": "Show less",
  // The message feed labels where retained content begins with this; it is
  // declared here because the compaction surface owns the boundary's wording.
  "page.compaction.boundary.kept": "Everything below is kept",
  "page.compaction.failedHeading": "The compaction could not finish",
  "page.compaction.failure.nothingToCompact": "There is no history to compact",
  "page.compaction.failure.cancelled": "The compaction was cancelled; the context is unchanged",
  "page.compaction.failure.prepareExpired": "This preview has expired. Prepare it again",
  "page.compaction.failure.blockIndexOutOfRange": "That cut point is not in this preview",
  "page.compaction.failure.backendUnsupported": "This engine cannot compact",
  "page.compaction.failure.busy": "Another compaction is already running",
  "page.compaction.failure.unknown": "The compaction did not finish",
  "page.compaction.failure.noRowChosen": "Choose a cut point first",
  "page.compaction.degraded.refusal":
    "This summary is degraded: the model refused or was unavailable",
  "page.compaction.degraded.format":
    "This summary is degraded: structured output was unavailable twice",
  "page.compaction.degraded.unknown": "This summary is degraded, and the cause is unknown",
  "page.compaction.receipt.executed": "Compaction complete",
  "page.compaction.receipt.notExecuted": "Nothing was written this time",
  "page.compaction.receipt.requested": "Your chosen cut: {title}",
  "page.compaction.receipt.folded": "Topics folded",
  "page.compaction.receipt.messages": "Messages: {before} → {after}",
  "page.compaction.column.index": "#",
  "page.compaction.column.title": "Title",
  "page.compaction.column.messages": "Messages",
  "page.compaction.column.tokens": "Tokens",
  "page.compaction.column.by": "Marked by",
  "page.compaction.column.startsAt": "Started",
  "page.compaction.untitled": "Current topic, not marked as ended",
  "page.compaction.suggested": "Suggested",
  "page.compaction.sparse": "Only one message — compacting it alone gains little",
  "page.compaction.by.agent": "Agent",
  "page.compaction.by.user": "You",
  "page.compaction.by.summarizer": "Summarizer",

  "page.nav.title": "Navigation",
  "page.conversation.title": "Conversation",
  "page.tree.title": "Files",
  "page.terminal.title": "Terminal",
  "page.terminal.unavailable":
    "The terminal is unavailable because the shell bridge is not connected.",
  "page.error.retry": "Try again",
  "page.commandSample.title": "Command sample",
  "page.commandSample.deviceInfo": "Get device info",
  "page.commandSample.terminalKill": "Kill sample terminal",
  "page.commandSample.answered": "Answered",
  "page.commandSample.accepted": "Sent to the engine",
  "page.commandSample.notAvailable": "This feature is not available",
  "page.commandSample.notConnected": "The engine is not connected",
  "page.commandSample.scopeRequired": "Select a conversation first",
  "page.commandSample.badPayload": "The request is invalid",
  // The pattern gallery's own vocabulary. The four state labels are shared by the
  // table's column headers and the page-level blocks, so one entry per state is
  // what stops the two views of the same state disagreeing in one language only.
  "page.patterns.title": "Pattern gallery",
  "page.patterns.components": "Components",
  "page.patterns.states": "Page states",
  "page.patterns.state.empty": "Empty",
  "page.patterns.state.loading": "Loading",
  "page.patterns.state.success": "Success",
  "page.patterns.state.error": "Error",
  // A cell whose component has no such state says so rather than leaving a hole
  // that reads as a rendering bug.
  "page.patterns.notApplicable": "Not applicable",
  // The sample content of controls that need text to be a control at all.
  "page.patterns.sample": "Sample",
  // The surface pattern: its four slots and the two scroll policies, named so a
  // reader can tell which layer moves without reading the stylesheet.
  "page.patterns.slots": "Surface slots",
  "page.patterns.slotsIntro":
    "One page surface drawn twice, once per scroll policy. The four slots and their order never change; which layer scrolls is the only difference.",
  "page.patterns.slot.title": "Title",
  "page.patterns.slot.toolbar": "Toolbar",
  "page.patterns.slot.body": "Body",
  "page.patterns.slot.footer": "Footer",
  "page.patterns.slotHint.title": "The page name. Omitted when the host's tab already shows it.",
  "page.patterns.slotHint.toolbar":
    "A row under the title that stays visible while the body moves.",
  "page.patterns.slotHint.body":
    "The page itself: the part that scrolls, or the part the page scrolls for itself.",
  "page.patterns.slotHint.footer": "Pinned to the bottom: an input, an approval strip, a summary.",
  "page.patterns.policy.surface": "Surface scrolls",
  "page.patterns.policy.page": "Page scrolls",
  // The three display axes. Their values are the token layer's; the words are the
  // ones a settings surface uses in both shells, so a user meets one vocabulary.
  "page.patterns.axis.theme": "Theme",
  "page.patterns.axis.contrast": "Contrast",
  "page.patterns.axis.fontScale": "Text size",
  "page.patterns.option.light": "Light",
  "page.patterns.option.dark": "Dark",
  "page.patterns.option.normal": "Normal",
  "page.patterns.option.high": "High",
  "page.patterns.option.small": "Small",
  "page.patterns.option.medium": "Medium",
  "page.patterns.option.large": "Large",
  // The context page. Four figures together: the engine's own report, the
  // ceiling, the share of it, and which layer supplied the ceiling. The wording
  // avoids "occupancy" -- the figure also counts output and cache reads.
  "page.context.title": "Context and cost",
  "page.context.ratio.heading": "Context (engine-reported)",
  "page.context.ratio.used": "Reported total",
  "page.context.ratio.usedNote":
    "The context total the engine reported for this step; it also counts output and cache reads.",
  "page.context.ratio.limit": "Upper limit",
  "page.context.ratio.percentage": "Share of the limit",
  "page.context.ratio.source": "Limit from",
  "page.context.ratio.limitUnknown": "Upper limit unknown",
  "page.context.ratio.notReported": "Not reported",
  "page.context.ratio.estimated": "Includes estimates",
  "page.context.ratio.estimatedNote":
    "The three-part breakdown is estimated; the total is the engine's own figure.",
  "page.context.source.conversation": "Conversation override",
  "page.context.source.agent": "Agent configuration",
  "page.context.source.model": "Model catalog",
  "page.context.source.none": "None",
  // The breakdown: an estimate over the engine's reported total, never over its
  // own sum, and no percentage at all when that total is absent.
  "page.context.parts.heading": "Where it goes",
  "page.context.parts.system": "System (including memory)",
  "page.context.parts.tools": "Tools",
  "page.context.parts.messages": "Messages",
  "page.context.parts.absent": "This report carried no three-part breakdown.",
  "page.context.parts.difference":
    "The three parts do not add up to the total: cache reads and output count in the total too.",
  // The usage section, drawn only when the engine's receipt is available.
  "page.context.usage.heading": "Usage breakdown",
  "page.context.usage.total": "Total",
  "page.context.usage.scope": "Scope",
  "page.context.usage.includesPerRun": "Includes per-run turns",
  "page.context.usage.excludesPerRun": "Excludes per-run turns",
  "page.context.usage.empty": "No usage in this conversation yet",
  "page.context.usage.emptyHint": "A total appears here once the engine reports usage.",
  "page.context.usage.error": "Usage could not be read",
  // The compaction entry opens the panel; preparing and committing a cut both
  // happen inside it.
  "page.context.compaction.heading": "Compaction",
  "page.context.compaction.hint":
    "Compaction happens in the conversation's compaction panel; this entry only opens it.",
  "page.context.compaction.open": "Open the compaction panel",
  // The four states.
  "page.context.empty.title": "No usage in this conversation yet",
  "page.context.empty.description":
    "The engine reports usage when a turn ends. Send a message and let it finish, and the figures appear here.",
  "page.context.error.title": "The context figures could not be read",
  "page.context.unavailable.title": "Context figures are unavailable here",
  "page.context.unavailable.description":
    "This shell does not supply context usage, so no figures are shown.",
  // Grouping and the percent sign belong to the ICU formatter, not this file.
  "page.context.unit.tokens": "{value, plural, one {# token} other {# tokens}}",
  "page.context.unit.percent": "{value, number}%",
  "page.frame.tray.label": "Page launcher",
  "page.frame.tray.terminal": "Terminal",
  "page.frame.tray.context": "Context and cost",
  "page.frame.tray.settings": "Settings",
  "page.frame.empty.title": "No pages open",
  "page.frame.empty.open": "Open page",
  "page.frame.unknown.title": "Unknown page ({id})",
  "page.frame.unknown.description":
    "This page was created by a newer version and cannot be shown. Closing it only hides it; its layout data is kept.",
  "page.frame.error.title": "This page stopped working",
  "page.frame.tab.close": "Close tab",
  "page.frame.tab.closeOthers": "Close others",
  "page.frame.tab.closeAll": "Close all",
  "page.frame.tab.splitRight": "Open in split right",
  "page.frame.conversations.title": "Open conversation…",
  "page.frame.conversations.target": "Open in column",
  "page.frame.conversations.column": "Conversation column {number}",
  "page.frame.conversations.newColumn": "New column to the right",
  "page.frame.conversations.primary": "Primary conversation",
  "page.frame.conversations.loading": "Loading conversations…",
  "page.frame.conversations.empty": "No conversations yet.",
  "page.frame.conversations.retry": "Retry",
  "page.frame.conversations.more": "Load more conversations",
  "page.frame.picker.title": "Open a page",
  "page.frame.picker.main": "Main area",
  "page.frame.picker.side": "Side rail",

  "page.topbar.edit": "Edit",
  "page.topbar.help": "Help",
  "page.topbar.diagnostics": "Export diagnostics",
  "page.topbar.settings": "Settings",
  "page.topbar.updates": "Check for updates",
  "page.topbar.undo": "Undo",
  "page.topbar.redo": "Redo",
  "page.topbar.cut": "Cut",
  "page.topbar.copy": "Copy",
  "page.topbar.paste": "Paste",
  "page.topbar.selectAll": "Select all",
  "page.topbar.resetLayout": "Reset layout",

  "page.frame.sideRail.title": "Side rail",
  "page.frame.sideRail.left": "Left rail",
  "page.frame.sideRail.right": "Right rail",
  "page.frame.sideRail.collapse": "Collapse side rail",
  "page.frame.sideRail.expand": "Expand side rail",
  "page.frame.sideRail.empty": "No pages on this side yet.",
  "page.frame.sideRail.swap": "Swap side rails",
  "page.frame.compact.back": "Back to the layout",
  "page.frame.banner.hidden":
    "{count} tabs are hidden and will reappear once their pages are available.",
  "page.frame.unknown.hide": "Close (hide only)",

  "page.topbar.resetTitle": "Reset layout?",
  "page.topbar.resetBody":
    "All pages return to the default arrangement. Unknown and hidden pages are kept.",
  "page.topbar.resetConfirm": "Reset",
  "page.topbar.cancel": "Cancel",

  "page.frame.banner.readFailed": "The layout could not be read; the default layout is in use.",
  "page.frame.banner.corrupt": "The layout could not be restored; the default layout is in use.",
  "page.frame.banner.readOnly":
    "This layout came from a newer version; it is read-only here and will not be overwritten until you upgrade.",

  "page.frame.badge.count": "{count} items need attention",

  // ----------------------------------------------------------------- error
  "error.network.unreachable": "The service is unreachable",
  "error.unexpected": "An unexpected error occurred",
  "error.withCode": "An error occurred ({code})",
  "error.shell.resourceDenied": "The application could not load a file it is not allowed to read",
  "error.shell.resourceMissing": "The application could not find a file it needs",
  "error.shell.bridgeDenied": "The application asked for a capability it does not have",
  "error.shell.settingsCorrupt": "Your settings could not be read, so defaults are in use",
  "error.shell.engineUnavailable": "The engine did not start",
  "error.shell.engineCrashed": "The engine stopped unexpectedly",
  "error.shell.diagnosticExportFailed": "The diagnostic bundle could not be exported",
  "error.shell.staleEngineFound": "An engine process from an earlier run is still running",
  "error.shell.staleEngineCleanFailed": "The leftover engine process could not be ended",
  "error.shell.unsupportedType": "This kind of file cannot be previewed",
  "error.runtimeMissing": "The bundled engine is missing",
  "error.runtimeMismatch": "The engine failed its integrity check",
  "error.runtimeSpawn": "The engine did not start",
  "error.runtimeExternal": "The external engine is unavailable",
  "error.runtimeExternalFallback": "The external engine is unavailable; using the bundled engine",
  "error.runtimeChoose": "Choose engine folder",
  "error.runtimeUseBundled": "Use bundled engine",
  "error.runtimeOpenLog": "Open logs",
  "error.runtimePath": "Engine path",
  "error.runtimeExpected": "Expected sha256",
  "error.runtimeActual": "Actual sha256",
  "error.runtimeLogPath": "Log directory",

  // The refusal of a home another live process owns. One name for the one
  // situation both shells report, and its two answers: a directory of the user's
  // own, or leaving.
  "error.runtimeHomeInUse": "This directory is already in use by another Haruyuki.",
  "error.runtimeHomeChoose": "Choose another directory",
  "error.runtimeHomeQuit": "Quit",

  // ------------------------------------------------------------- shell faults
  // What the editor shell says when it cannot bring the interface up. Each
  // sentence names the thing that is wrong and what the reader can do about it;
  // none of them promises that a retry will work, because whether it does
  // depends on something outside this window.
  "error.runtimeMissingTitle": "Haruyuki engine not found",
  "error.runtimeSearchedPaths": "Looked in: {paths}",
  "error.runtimeInvalidTitle": "This folder is not a usable engine",
  "error.runtimeInvalidMissing": "Missing: {entries}",
  "error.runtimeUntestedTitle": "This engine version has not been tested",
  "error.runtimeUntestedVersions": "Expected {expected}, found {actual}",
  "error.runtimeConnectAnyway": "Connect anyway",
  "error.workspaceMissingTitle": "No folder is open",
  "error.workspaceMissingRisk": "Starting in {homeDir} lets the engine write its files there.",
  "error.workspaceUseHomeDir": "I understand the risk; use the home directory",
  // The two ends are named separately. A stopped engine leaves the
  // window and its content in place; a stopped core takes the shell's own child
  // with it, which is a different sentence and a different repair.
  "error.runtimeEngineLost": "The engine is no longer running",
  "error.runtimeCoreStopped": "The Haruyuki core has stopped",

  // ------------------------------------------------------------ status bar
  // The five states of the status-bar item. Host-side sentences go through the
  // same catalogue as the panel's, because a hardcoded English word here is
  // still an untranslated word in a Chinese editor.
  "common.engine.status.inactive": "Idle",
  "common.engine.status.starting": "Starting",
  "common.engine.status.connected": "Connected",
  "common.engine.status.disconnected": "Disconnected",
  "common.engine.status.failed": "Failed",
  "common.engine.tooltip.version": "Engine version: {version}",
  "common.engine.tooltip.source": "Engine source: {source}",
  "common.engine.tooltip.cwd": "Working directory: {cwd}",
  "common.engine.tooltip.open": "Click to open the Haruyuki panel.",

  // -------------------------------------------------------------- reconnect
  // Wording states only what is known: a connection is being re-established, a
  // number of approvals stopped being answerable, older messages exist. Nothing
  // here promises when, because a reconnect can fail for longer than any sentence
  // could honestly cover.
  "component.reconnect.reconnecting": "Reconnecting",
  "component.reconnect.staleApprovals":
    "{count, plural, =0 {No approvals expired while offline} one {1 approval expired while offline} other {# approvals expired while offline}}",
  "component.reconnect.olderAvailable": "Older messages available",

  // ------------------------------------------------------------------ a11y
  "a11y.action.delete": "Delete",
  // -------------------------------------------------------------- settings
  // The settings page's wording. It composes three bodies: the settings and
  // first-run body, the recall index and the hidden-record reader. The first
  // takes its sentences as an injected object rather than reading keys (a host
  // may replace the pack), so the catalogue is its source and the page's pack is
  // built from these entries. The other two declare their own key set, and their
  // keys are copied here so a translation can reach them at all.
  "page.settings.title": "Settings",
  "page.settings.firstRunTitle": "Set up Haruyuki",
  "page.settings.provider.title": "Provider",
  "page.settings.provider.hint":
    "A provider connection is stored by the engine. This page shows the stored row and the host's own check, never a live connection it cannot prove.",
  "page.settings.provider.credentials": "Credentials",
  "page.settings.provider.secretField": "API key",
  "page.settings.provider.baseUrlField": "Base URL",
  "page.settings.provider.connect": "Connect",
  "page.settings.provider.connecting": "Connecting…",
  "page.settings.provider.disconnect": "Disconnect",
  "page.settings.provider.disconnecting": "Disconnecting…",
  "page.settings.provider.disconnectWarning":
    "This removes the stored credentials for this provider. Conversations that already happened are not deleted.",
  "page.settings.provider.disconnectConfirm": "Disconnect this provider",
  "page.settings.provider.cancel": "Keep it",
  "page.settings.provider.configuredStored": "Stored configuration",
  "page.settings.provider.verifiedLive": "Checked by the host",
  "page.settings.provider.verificationFailed": "The host's check failed",
  "page.settings.provider.verificationUnchecked": "Not checked by the host",
  "page.settings.provider.empty": "The engine listed no providers",
  "page.settings.model.title": "Model",
  "page.settings.model.empty": "The engine listed no models",
  "page.settings.agent.title": "Agent",
  "page.settings.agent.empty": "No agents exist yet",
  "page.settings.agent.chosen": "chosen",
  "page.settings.agent.personalityLabel": "Preset",
  "page.settings.personality.memo": "Memo",
  "page.settings.personality.tutorial": "Tutorial",
  "page.settings.personality.blank": "Blank",
  "page.settings.personality.linus": "Linus",
  "page.settings.personality.kawaii": "Kawaii",
  "page.settings.agent.create": "Create agent",
  "page.settings.agent.creating": "Creating…",
  "page.settings.agent.useAgent": "Continue with this agent",
  "page.settings.agent.openConversation": "Open the conversation",
  "page.settings.failure.read": "The settings could not be read.",
  "page.settings.failure.save": "The engine refused the change.",
  "page.settings.failure.effectUnconfirmed": "Sent, but a later read has not confirmed it.",
  "page.settings.failure.applyKept": "The engine kept the previous value.",
  "page.settings.failure.retry": "Try again",
  "page.settings.session.title": "Session settings",
  "page.settings.session.scopeLabel": "Session",
  "page.settings.session.staleDiscarded": "A late answer for another session was dropped",
  "page.settings.session.cwdLabel": "Working directory",
  "page.settings.session.cwdApply": "Use this directory",
  "page.settings.session.cwdApplying": "Applying…",
  "page.settings.session.toolsetLabel": "Toolset",
  "page.settings.session.toolsetApply": "Use this toolset",
  "page.settings.session.toolsetApplying": "Applying…",
  "page.settings.session.toolsetAbsent": "The engine reported no toolset catalogue",
  "page.settings.session.toolsetUnreadable": "The toolset catalogue could not be read",
  "page.settings.permission.label": "Permission level",
  "page.settings.permission.unknown": "The session reported no level",
  "page.settings.permission.readOnly": "This view does not change the level.",
  "page.settings.permission.scopeNote":
    "A terminal session carries its own level; changing it there does not move this session.",
  "page.settings.permission.rulesLabel": "Permission rules",
  "page.settings.permission.rulesNone": "No rules are in effect",
  "page.settings.permission.rulesUnreadable": "The rules could not be read",
  "page.settings.permission.allowAllTitle": "Every tool request is allowed without asking",
  "page.settings.permission.allowAllBody":
    "The session reported the level that answers every tool request without asking, so no approval prompt appears for this agent.",
  "page.settings.permission.allowAllOnce": "Shown once per agent",
  "page.settings.permission.allowAllDismiss": "Got it",
  "page.settings.permission.allowAllDismissing": "Closing…",
  "page.settings.permission.allowAllDismissFailed":
    "The dismissal could not be recorded, so this notice stays.",
  // The tier editor is opt-in: a host that supplies this pack gets the control
  // on an engine that reports the session unlocked, and the warning is the only
  // sentence between a reader and the tier that removes every later prompt.
  "page.settings.tier.apply": "Change the level",
  "page.settings.tier.applying": "Changing…",
  "page.settings.tier.allowAllWarning":
    "Every tool request would run without asking, and this session has no control that unsays it.",
  "page.settings.tier.allowAllConfirm": "Allow every request",
  "page.settings.tier.strict": "Ask about everything",
  "page.settings.tier.standard": "Ask about changes",
  "page.settings.tier.acceptEdits": "Allow file edits",
  "page.settings.tier.unrestricted": "Allow everything",

  // ---------------------------------------------------------------- recall
  // The recall index body's keys. The module ships English defaults; these
  // entries are what a locale provider resolves them to.
  "page.recall.title": "Recall index",
  "page.recall.description":
    "Status, enablement and builds the engine reports for this agent's vector recall index.",
  "page.recall.agentLabel": "Agent",
  "page.recall.conversationLabel": "Conversation",
  "page.recall.refresh": "Refresh status",
  "page.recall.loading": "Reading the index status…",
  "page.recall.loadFailed": "The index status could not be read.",
  "page.recall.retry": "Try again",
  "page.recall.toggle": "Vector recall",
  "page.recall.enabled": "Vector recall is on",
  "page.recall.disabled": "Vector recall is off",
  "page.recall.ready": "Ready for queries",
  "page.recall.notReady": "Queries fall back to lexical recall",
  "page.recall.backendLabel": "Backend",
  "page.recall.working": "Working…",
  "page.recall.unknownValue": "Not reported",
  "page.recall.spaceTitle": "Index space",
  "page.recall.spaceEmpty": "The engine reports no index space for this agent yet.",
  "page.recall.spaceModel": "Model",
  "page.recall.spaceDimensions": "Dimensions",
  "page.recall.spaceChunks": "Chunks",
  "page.recall.spaceConversations": "Conversations",
  "page.recall.spaceMemoryFiles": "Memory files",
  "page.recall.spaceCoverage": "Coverage",
  "page.recall.spaceBuiltAt": "Built",
  "page.recall.emptyTitle": "No index has been built",
  "page.recall.emptyDescription": "The engine has no index space for this agent yet.",
  "page.recall.buildTitle": "Build",
  "page.recall.buildNone": "No build has run for this agent yet.",
  "page.recall.buildRunning": "Running",
  "page.recall.buildCompleted": "Completed",
  "page.recall.buildCancelled": "Cancelled",
  "page.recall.buildFailed": "Failed",
  "page.recall.buildProgress": "Processed chunks",
  "page.recall.buildReportedOnly":
    "This is the engine's report and its observable chunk counts. The engine does not expose per-conversation failures here, so completion is not a claim that every conversation was indexed.",
  "page.recall.buildEngineFailure": "Engine failure",
  "page.recall.build": "Build index",
  "page.recall.rebuild": "Rebuild index",
  "page.recall.cancel": "Cancel build",
  "page.recall.cancelConfirmTitle": "Cancel this build?",
  "page.recall.cancelConfirmBody":
    "The build stops at its next checkpoint. Committed chunks are kept and the next run resumes from them.",
  "page.recall.cancelKeep": "Keep building",
  "page.recall.cancelConfirm": "Stop the build",
  "page.recall.notice.enabled": "The engine accepted the change: vector recall is on.",
  "page.recall.notice.disabled":
    "The engine accepted the change: vector recall is off. Chunks already on disk are kept.",
  "page.recall.notice.enableStartedBuild":
    "The engine accepted the change and reported that it also started a build.",
  "page.recall.notice.buildStarted":
    "The engine accepted the build request. Progress below comes from the status read.",
  "page.recall.notice.buildNotStarted": "The engine did not start a build.",
  "page.recall.notice.cancelCancelled":
    "The status read reports the build as cancelled. Committed chunks are kept.",
  "page.recall.notice.cancelRunning":
    "The status read still reports the build as running. Try the cancel again, or wait for the next status read.",
  "page.recall.notice.cancelCompleted":
    "The status read reports the build as completed, so the cancel arrived after the build finished.",
  "page.recall.notice.cancelFailed": "The status read reports the build as failed.",
  "page.recall.notice.cancelNone":
    "The status read no longer reports a build for this agent, so there is nothing to cancel.",
  "page.recall.notice.cancelReadFailed":
    "The cancel was requested, but the status could not be re-read, so the outcome is unconfirmed.",
  "page.recall.notice.actionFailed": "The engine refused the request.",
  "page.recall.notice.actionFailedFallback": "The engine did not report a reason.",
  "page.recall.notice.dismiss": "Dismiss",

  // ---------------------------------------------------------------- hidden
  "page.hidden.title": "Hidden conversations",
  "page.hidden.description":
    "Read-only records for one agent. Hidden conversations stay out of the normal list.",
  "page.hidden.agentLabel": "Agent",
  "page.hidden.refresh": "Refresh records",
  "page.hidden.readOnly": "Read-only",
  "page.hidden.working": "Working…",
  "page.hidden.noAgent": "Select an agent to read hidden conversations.",
  "page.hidden.loading": "Reading hidden conversations…",
  "page.hidden.loadFailed": "The hidden records could not be read.",
  "page.hidden.retry": "Try again",
  "page.hidden.emptyTitle": "No hidden conversations",
  "page.hidden.emptyDescription": "This agent has no hidden records.",
  "page.hidden.listLabel": "Hidden records",
  "page.hidden.selectPrompt": "Choose a hidden conversation to read its record.",
  "page.hidden.transcriptLoading": "Reading the record…",
  "page.hidden.transcriptEmpty": "This record has no messages.",
  "page.hidden.transcriptFailed": "The record could not be read.",
  "page.hidden.isolationRefused":
    "The engine returned data outside the requested scope, so nothing is shown.",
  "page.hidden.updatedLabel": "Updated",
  "page.hidden.messagesLabel": "Messages",

  // -------------------------------------------------------- command surface
  "page.command.agentCreate.label": "Create agent",
  "page.command.agentCreate.desc": "Create an agent from a request body",
  "page.command.agentCreatePreset.label": "Create preset agent",
  "page.command.agentCreatePreset.desc": "Create an agent from a built-in personality preset",
  "page.command.agentDelete.label": "Delete agent",
  "page.command.agentDelete.desc": "Delete one agent by id",
  "page.command.agentGet.label": "Get agent",
  "page.command.agentGet.desc": "Read one agent by id",
  "page.command.agentList.label": "List agents",
  "page.command.agentList.desc": "List agents visible to this device",
  "page.command.agentSecretApply.label": "Apply secrets",
  "page.command.agentSecretApply.desc": "Apply a batch of secret mutations atomically",
  "page.command.agentSecretList.label": "List secrets",
  "page.command.agentSecretList.desc": "List the secret names and values for one agent",
  "page.command.agentUpdate.label": "Update agent",
  "page.command.agentUpdate.desc": "Update one agent's settings",
  "page.command.compactionCancel.label": "Cancel compaction",
  "page.command.compactionCancel.desc": "Drop a prepared compaction",
  "page.command.compactionCommit.label": "Commit compaction",
  "page.command.compactionCommit.desc": "Apply the chosen cut of a prepared compaction",
  "page.command.compactionPrepare.label": "Prepare compaction",
  "page.command.compactionPrepare.desc": "Build a compaction preview and a handle",
  "page.command.conversationCreate.label": "Create conversation",
  "page.command.conversationCreate.desc": "Create a conversation for an agent",
  "page.command.conversationDelete.label": "Delete conversation",
  "page.command.conversationDelete.desc": "Delete one conversation",
  "page.command.conversationFork.label": "Fork conversation",
  "page.command.conversationFork.desc": "Fork a conversation from a cut point",
  "page.command.conversationGet.label": "Get conversation",
  "page.command.conversationGet.desc": "Read one conversation by id",
  "page.command.conversationList.label": "List conversations",
  "page.command.conversationList.desc": "List conversations, optionally including hidden ones",
  "page.command.conversationRecompile.label": "Recompile conversation",
  "page.command.conversationRecompile.desc": "Recompile a conversation's context",
  "page.command.conversationSwitch.label": "Switch conversation",
  "page.command.conversationSwitch.desc": "Start or attach the runtime for a conversation",
  "page.command.conversationSync.label": "Sync conversation",
  "page.command.conversationSync.desc": "Ask the engine to resend the conversation state",
  "page.command.conversationUpdate.label": "Update conversation",
  "page.command.conversationUpdate.desc": "Update one conversation's metadata",
  "page.command.deviceInfo.label": "Device info",
  "page.command.deviceInfo.desc": "Read the engine version and capability flags",
  "page.command.deviceSetState.label": "Set device state",
  "page.command.deviceSetState.desc": "Set the permission mode, cwd or target conversation",
  "page.command.fileEdit.label": "Edit file",
  "page.command.fileEdit.desc": "Apply a text replacement to a file",
  "page.command.fileRead.label": "Read file",
  "page.command.fileRead.desc": "Read a file's bytes as text or base64",
  "page.command.fileUnwatch.label": "Unwatch file",
  "page.command.fileUnwatch.desc": "Stop watching a file",
  "page.command.fileWatch.label": "Watch file",
  "page.command.fileWatch.desc": "Start watching a file for changes",
  "page.command.fileWrite.label": "Write file",
  "page.command.fileWrite.desc": "Write a file's full content",
  "page.command.gitCheckoutBranch.label": "Checkout branch",
  "page.command.gitCheckoutBranch.desc": "Check out a git branch, optionally creating it",
  "page.command.gitSearchBranches.label": "Search branches",
  "page.command.gitSearchBranches.desc": "Search branch names by substring",
  "page.command.memoryCommitDiff.label": "Memory commit diff",
  "page.command.memoryCommitDiff.desc": "Read the diff of one memory commit",
  "page.command.memoryDeleteFile.label": "Delete memory file",
  "page.command.memoryDeleteFile.desc": "Delete one file from agent memory",
  "page.command.memoryEnable.label": "Enable memory",
  "page.command.memoryEnable.desc": "Enable the git-backed memory tree for an agent",
  "page.command.memoryFileAtRef.label": "Memory file at ref",
  "page.command.memoryFileAtRef.desc": "Read a memory file as of a ref",
  "page.command.memoryHistory.label": "Memory history",
  "page.command.memoryHistory.desc": "List commits touching a memory file",
  "page.command.memoryList.label": "List memory files",
  "page.command.memoryList.desc": "List the files in an agent's memory",
  "page.command.memoryReadFile.label": "Read memory file",
  "page.command.memoryReadFile.desc": "Read one memory file",
  "page.command.memoryWriteFile.label": "Write memory file",
  "page.command.memoryWriteFile.desc": "Write one memory file with an optional commit message",
  "page.command.messageAbort.label": "Abort turn",
  "page.command.messageAbort.desc": "Interrupt the active turn or pending approval",
  "page.command.messageList.label": "List messages",
  "page.command.messageList.desc": "Page through a conversation's messages",
  "page.command.messageSend.label": "Send message",
  "page.command.messageSend.desc": "Send messages or answer an approval request",
  "page.command.modelList.label": "List models",
  "page.command.modelList.desc": "List the models this account may use",
  "page.command.modelUpdate.label": "Update model",
  "page.command.modelUpdate.desc": "Switch the model or its reasoning effort",
  "page.command.providerConnect.label": "Connect provider",
  "page.command.providerConnect.desc": "Store credentials for a model provider",
  "page.command.providerDisconnect.label": "Disconnect provider",
  "page.command.providerDisconnect.desc": "Remove a provider's credentials",
  "page.command.providerListConnected.label": "List providers",
  "page.command.providerListConnected.desc": "List the provider store's configured rows",
  "page.command.queueRemove.label": "Remove queued message",
  "page.command.queueRemove.desc": "Remove one queued message",
  "page.command.queueResume.label": "Resume queue",
  "page.command.queueResume.desc": "Release the queue items waiting on an interruption",
  "page.command.queueStopMonitor.label": "Stop monitor",
  "page.command.queueStopMonitor.desc": "Stop a background monitor process",
  "page.command.settingsBuildRecall.label": "Build recall index",
  "page.command.settingsBuildRecall.desc":
    "Rebuild the vector recall index, incrementally or in full",
  "page.command.settingsCancelRecall.label": "Cancel recall build",
  "page.command.settingsCancelRecall.desc":
    "Ask the running recall build to stop at its next checkpoint",
  "page.command.settingsDisableRecall.label": "Turn recall off",
  "page.command.settingsDisableRecall.desc":
    "Stop using the vector recall index without deleting it",
  "page.command.settingsEnableRecall.label": "Turn recall on",
  "page.command.settingsEnableRecall.desc":
    "Use the vector recall index, building it first when none exists",
  "page.command.settingsGetExperiments.label": "Get experiments",
  "page.command.settingsGetExperiments.desc": "Read the experiment flags",
  "page.command.settingsGetRecallStatus.label": "Recall status",
  "page.command.settingsGetRecallStatus.desc":
    "Read the recall index state, settings, space and last build",
  "page.command.settingsGetReflection.label": "Get reflection",
  "page.command.settingsGetReflection.desc": "Read the reflection switches",
  "page.command.settingsSetExperiment.label": "Set experiment",
  "page.command.settingsSetExperiment.desc": "Turn one experiment on or off",
  "page.command.settingsSetReflection.label": "Set reflection",
  "page.command.settingsSetReflection.desc": "Update the reflection switches",
  "page.command.slashExec.label": "Run command",
  "page.command.slashExec.desc": "Run one engine command and return its text",
  "page.command.subagentLaunch.label": "Launch subagent",
  "page.command.subagentLaunch.desc": "Launch a subagent with an initial task",
  "page.command.terminalInput.label": "Terminal input",
  "page.command.terminalInput.desc": "Send input bytes to a terminal",
  "page.command.terminalKill.label": "Kill terminal",
  "page.command.terminalKill.desc": "Terminate a terminal",
  "page.command.terminalResize.label": "Resize terminal",
  "page.command.terminalResize.desc": "Resize a terminal",
  "page.command.terminalSpawn.label": "Spawn terminal",
  "page.command.terminalSpawn.desc": "Open a new terminal",
  "page.command.toolsetUpdate.label": "Update toolset",
  "page.command.toolsetUpdate.desc": "Switch the harness toolset preset",
  "page.command.topicList.label": "Read topics",
  "page.command.topicList.desc":
    "Read one conversation's topic markers and the blocks cut at their boundaries",
  "page.command.usageAggregate.label": "Usage totals",
  "page.command.usageAggregate.desc": "Aggregate usage ledger rows",
  "page.command.usageChatgpt.label": "ChatGPT usage",
  "page.command.usageChatgpt.desc": "Read the ChatGPT subscription windows",
  "page.command.workspaceCwdMap.label": "Working directories",
  "page.command.workspaceCwdMap.desc": "Read per-conversation working directories",
  "page.command.workspaceGrep.label": "Search in files",
  "page.command.workspaceGrep.desc": "Grep across the workspace",
  "page.command.workspaceList.label": "List directory",
  "page.command.workspaceList.desc": "List one directory",
  "page.command.workspaceSearch.label": "Find files",
  "page.command.workspaceSearch.desc": "Find files by path substring",
  "page.command.workspaceSetBootCwd.label": "Set boot directory",
  "page.command.workspaceSetBootCwd.desc": "Set the listener's boot working directory",
  "page.command.workspaceTree.label": "Show tree",
  "page.command.workspaceTree.desc": "Show a directory tree to a depth",
  "page.command.agent.name": "Agents",
  "page.command.compaction.name": "Compaction",
  "page.command.conversation.name": "Conversations",
  "page.command.device.name": "Device",
  "page.command.file.name": "Files",
  "page.command.git.name": "Git",
  "page.command.memory.name": "Memory",
  "page.command.message.name": "Messages",
  "page.command.model.name": "Models",
  "page.command.provider.name": "Providers",
  "page.command.queue.name": "Queue",
  "page.command.settings.name": "Settings",
  "page.command.slash.name": "Commands",
  "page.command.subagent.name": "Subagents",
  "page.command.terminal.name": "Terminal",
  "page.command.toolset.name": "Toolset",
  "page.command.topic.name": "Topics",
  "page.command.usage.name": "Usage",
  "page.command.workspace.name": "Workspace",
} as const satisfies LocaleMessages;

/** The key union every `t()` call is checked against. */
export type MessageKey = keyof typeof en;
