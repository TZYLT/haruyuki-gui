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
};
