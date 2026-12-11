/**
 * The schedule page body.
 *
 * The sentences the shared schedule page draws, under the `page.schedule.`
 * prefix. The copy separates facts the page must never merge: an unknown next
 * run is not "no next run"; a trigger whose outcome the engine did not confirm
 * is "result unknown", not "started"; and a refused command is distinguished
 * from a timeout, an unreachable engine and an unreadable reply.
 *
 * `page.schedule.title` and `page.schedule.unavailable` live in `page-frame.ts`,
 * which owns the page frame these keys arrived with.
 *
 * One part of the English catalogue; `en` in `../en.js` spreads it, and that
 * catalogue is the type source for `MessageKey`.
 */

export const pageSchedule = {
  "page.schedule.loading": "Reading the scheduled tasks…",
  "page.schedule.initial": "No scheduled task has been read yet.",
  "page.schedule.empty.title": "No scheduled tasks",
  "page.schedule.empty.hint": "Tasks created with the schedule command appear here.",
  "page.schedule.error.title": "The scheduled tasks could not be read",
  "page.schedule.list.label": "Scheduled tasks",
  "page.schedule.action.load": "Read tasks",
  "page.schedule.action.refresh": "Refresh",
  "page.schedule.action.trigger": "Run now",
  "page.schedule.action.pause": "Pause",
  "page.schedule.action.resume": "Resume",
  "page.schedule.action.delete": "Delete",
  "page.schedule.action.runLog": "Run records",
  "page.schedule.action.cancel": "Cancel",
  "page.schedule.action.confirmDelete": "Delete the task",
  "page.schedule.action.named": "{action}: {name}",
  "page.schedule.note.notWired": "{action} is not available in this build.",
  "page.schedule.note.busy": "Waiting for the engine to answer.",
  "page.schedule.row.nextRun": "Next run: {when}",
  "page.schedule.row.nextRunNone": "No next run",
  "page.schedule.row.nextRunPaused": "No next run while paused",
  "page.schedule.row.nextRunUnknown": "Next run unknown",
  "page.schedule.row.expression": "Schedule expression: {expression}",
  "page.schedule.row.timezone": "Time zone: {zone}",
  "page.schedule.type.prompt": "Prompt",
  "page.schedule.type.command": "Command",
  "page.schedule.type.dream": "Dream",
  "page.schedule.type.unknown": "Type unknown",
  "page.schedule.permission.standard": "Standard",
  "page.schedule.permission.acceptEdits": "Accept edits",
  "page.schedule.permission.unrestricted": "Unrestricted",
  "page.schedule.permission.unknown": "Permission unknown",
  "page.schedule.status.active": "Active",
  "page.schedule.status.paused": "Paused",
  "page.schedule.status.pausedAuto": "Paused after repeated failures",
  "page.schedule.status.fired": "Fired",
  "page.schedule.status.missed": "Missed",
  "page.schedule.status.cancelled": "Cancelled",
  "page.schedule.target.existing": "Conversation {id}",
  "page.schedule.target.new": "A new conversation",
  "page.schedule.target.hidden": "A new hidden conversation",
  "page.schedule.target.unknown": "Target unknown",
  "page.schedule.failure.invalid": "The command could not be sent",
  "page.schedule.failure.notFound": "The task is no longer in the engine",
  "page.schedule.failure.refused": "The engine refused the command",
  "page.schedule.failure.unsupported": "This engine build does not support the command",
  "page.schedule.failure.unavailable": "The engine could not be reached",
  "page.schedule.failure.timeout": "The engine did not answer in time",
  "page.schedule.failure.malformed": "The engine reply could not be read",
  "page.schedule.trigger.started": "Run started.",
  "page.schedule.trigger.runId": "Run {id}",
  "page.schedule.trigger.unknown": "Result unknown: the engine did not confirm the run.",
  "page.schedule.trigger.unknownHint": "Check the run records; a second trigger is a second run.",
  "page.schedule.trigger.blocked":
    "The last attempt's result is unknown; check the run records before running it again.",
  "page.schedule.readback.failed": "The write was accepted, but the task could not be read back.",
  "page.schedule.readback.missing": "The write was accepted; refresh to read the task again.",
  "page.schedule.delete.title": "Delete {name}?",
  "page.schedule.delete.body": "The engine removes this scheduled task. This cannot be undone.",
  "page.schedule.delete.done": "Deleted {name}.",
  "page.schedule.delete.gone": "{name} was already gone.",
  "page.schedule.pause.done": "Paused {name}.",
  "page.schedule.resume.done": "Resumed {name}.",
  "page.schedule.action.create": "New task",
  "page.schedule.action.close": "Close",
  "page.schedule.nextRunSource.list": "from the task list",
  "page.schedule.nextRunSource.get": "from the task read",
  "page.schedule.create.title": "New scheduled task",
  "page.schedule.create.body":
    "Type the flags of the add command, the same ones the schedule command accepts.",
  "page.schedule.create.label": "Add flags",
  "page.schedule.create.hint":
    "The line is validated before anything is written; a line the grammar refuses is never sent.",
  "page.schedule.create.example": "One complete line: {line}",
  "page.schedule.create.submit": "Create the task",
  "page.schedule.create.issues": "The line was not sent; the wording below is the grammar's own.",
  "page.schedule.create.missing": "Still needed: {flags}",
  "page.schedule.create.flag": "About {flag}.",
  "page.schedule.create.done": "Created {name}.",
  "page.schedule.create.unconfirmed":
    "Created, but the engine did not hand back which task; the list was re-read and no task was guessed by name.",
  "page.schedule.runs.title": "Run records: {name}",
  "page.schedule.runs.loading": "Reading the run records…",
  "page.schedule.runs.empty": "No run has been recorded for this task yet.",
  "page.schedule.runs.timeHint": "Times are ISO 8601 in UTC, as the engine recorded them.",
  "page.schedule.runs.total": "{total} run(s) recorded.",
  "page.schedule.runs.range": "Showing {from}–{to} of {total}.",
  "page.schedule.runs.newer": "Newer runs",
  "page.schedule.runs.older": "Older runs",
  "page.schedule.runs.outcomeUnknown": "Outcome unknown",
  "page.schedule.outcome.success": "Succeeded",
  "page.schedule.outcome.failed": "Failed",
  "page.schedule.outcome.skipped": "Skipped",
  "page.schedule.outcome.timeout": "Timed out",
  "page.schedule.outcome.cancelled": "Cancelled",
  "page.schedule.runStatus.ok": "Finished",
  "page.schedule.runStatus.error": "Error",
  "page.schedule.runStatus.skipped": "Skipped",
  "page.schedule.runs.duration": "Took {ms} ms.",
  "page.schedule.runs.paused":
    "The engine paused this task after repeated failures; the records below are its runs.",
  "page.schedule.runs.notWired": "Run records are not available in this build.",
  // The editor. Only the fields a reader changes are sent, so a task keeps
  // everything the engine has that the form did not touch; an empty field is
  // left alone rather than cleared.
  "page.schedule.action.openRun": "Open that run",
  "page.schedule.action.edit": "Edit",
  "page.schedule.edit.title": "Edit {name}",
  "page.schedule.edit.body":
    "Change the fields below; only the fields you change are sent, so everything else stays as the engine has it.",
  "page.schedule.edit.hint":
    "An empty field is left alone. The time zone is checked before the change is sent, and a refused change is never written.",
  "page.schedule.edit.submit": "Save the changes",
  "page.schedule.edit.done": "Saved {name}.",
  "page.schedule.edit.nothing": "Nothing has been changed yet.",
  "page.schedule.edit.name": "Name",
  "page.schedule.edit.description": "Description",
  "page.schedule.edit.cron": "Schedule expression",
  "page.schedule.edit.timezone": "Time zone (IANA)",
  "page.schedule.edit.recurring": "This task repeats",
  "page.schedule.edit.conversation": "Conversation",
  "page.schedule.edit.permission": "Permission",
  "page.schedule.edit.permissionKeep": "Keep the current permission",
  "page.schedule.edit.catchUp": "Catch up a missed run",
  "page.schedule.edit.timeout": "Timeout (minutes)",
  "page.schedule.edit.wait": "Wait before starting (minutes)",
  "page.schedule.edit.prompt": "Prompt",
  "page.schedule.edit.payload": "Command",
  "page.schedule.edit.minutesHint": "Whole minutes; leave empty to keep the current value.",
  // The task row's last-run line: the four outcomes are separate sentences, and
  // "no last run recorded" is not one of them.
  "page.schedule.lastRun.success": "Last run succeeded",
  "page.schedule.lastRun.failed": "Last run failed",
  "page.schedule.lastRun.skipped": "Last run was skipped",
  "page.schedule.lastRun.none": "No last run recorded",
  "page.schedule.lastRun.at": "at {when}",
  "page.schedule.lastRun.failedCount": "{count} failed run(s) counted on this task",
  "page.schedule.unattended.note":
    "Scheduled runs are unattended: a tool that needs approval is refused.",
  // Opening the record of a run the history lists. The engine's record is hidden,
  // which is why it is read-only once opened.
  "page.schedule.runs.openSucceeded": "Opened that run's record.",
  "page.schedule.runs.openReadOnly":
    "It is a hidden record, so it is read-only: nothing there can be sent or approved.",
  "page.schedule.runs.openFailed": "That run's record could not be opened.",
  // Why the host could not open a run's record. The page draws the host's answer
  // as the failure's sentence, so each reason is stated as a sentence rather than
  // as a code: a record with no agent, a destination that did not open, a record
  // neither route could read, a read that threw, and a record that belongs to
  // another agent's read.
  "page.schedule.runOpen.noAgent":
    "This run's record names no agent, so the conversation it wrote into cannot be opened.",
  "page.schedule.runOpen.recordsNotShown":
    "The settings page did not open at its read-only hidden records.",
  "page.schedule.runOpen.conversationNotShown": "The conversation page did not open for that run.",
  "page.schedule.runOpen.missingRecord": "Neither route could read the record this run names.",
  "page.schedule.runOpen.sendFailed": "The hidden-record read threw instead of answering.",
  "page.schedule.runOpen.foreignRecord":
    "Hidden records are read per agent, and this window shows {shown}, so that record was not opened.",
};
