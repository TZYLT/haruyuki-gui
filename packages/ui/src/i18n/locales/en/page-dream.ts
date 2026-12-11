/**
 * The dream page body.
 *
 * The sentences the shared dream page draws, under the `page.dream.` prefix.
 * The page's own table names its groups without a namespace (`status.heading`,
 * `run.refused`, `validation.noteTooLong`); this part is that table with the
 * catalogue's prefix, so a host that resolves these keys gets the page's
 * wording without a second spelling.
 *
 * The copy keeps apart states the page refuses to merge: a run the engine
 * declined is not a run that failed; a run whose follow-up state could not be
 * read is not a confirmed start; an over-long note is refused, never shortened;
 * and a save whose new values could not be read back says so.
 *
 * `page.dream.title` names the page, and `page.dream.notWired` is the sentence
 * a shell shows when no dream run is wired in the build.
 *
 * One part of the English catalogue; `en` in `../en.js` spreads it, and that
 * catalogue is the type source for `MessageKey`.
 */

export const pageDream = {
  "page.dream.title": "Dream",
  "page.dream.unknown": "Unknown",
  "page.dream.retry": "Try again",
  "page.dream.notWired": "Dream runs are not wired in this build.",
  "page.dream.status.heading": "Status",
  "page.dream.status.enabled": "Dream runs",
  "page.dream.status.on": "Enabled",
  "page.dream.status.off": "Disabled",
  "page.dream.status.running": "Current run",
  "page.dream.status.runningSince": "Running since {at}",
  "page.dream.status.runningUsage": "Tokens used",
  "page.dream.status.runningTier": "Tier",
  "page.dream.status.notRunning": "No run in progress",
  "page.dream.status.lastRun": "Last run",
  "page.dream.status.lastRunEntry": "{status} ({trigger}) · {at}",
  "page.dream.status.noLastRun": "No run recorded",
  "page.dream.status.nextEligible": "Next eligible",
  "page.dream.status.nextEligibleAt": "{at}",
  "page.dream.status.noNextEligible": "No idle window is due",
  "page.dream.status.refresh": "Refresh status",
  // Opening the record of the last run. The record is a hidden conversation, so
  // it is read-only once open; a run whose record is gone says so instead of
  // drawing an empty one.
  "page.dream.status.openRun": "Open that run",
  "page.dream.status.opening": "Opening…",
  "page.dream.status.openedRun":
    "Opened the run's record. It is read-only: nothing there can be sent or approved.",
  "page.dream.status.openMissing":
    "No hidden record matches that run; it may have been deleted or may no longer be hidden.",
  "page.dream.status.openFailed": "The run's record could not be opened.",
  "page.dream.settings.heading": "Settings",
  "page.dream.settings.enabled": "Allow dream runs for this agent",
  "page.dream.settings.budget": "Per-run token budget",
  "page.dream.settings.budgetHint": "A whole number of tokens above zero.",
  "page.dream.settings.tiers": "Tiers",
  "page.dream.settings.save": "Save settings",
  "page.dream.settings.saving": "Saving…",
  "page.dream.settings.saved": "Saved; the values below were read back.",
  "page.dream.settings.unconfirmed": "Saved, but the new values could not be read back.",
  "page.dream.settings.saveFailed": "The settings could not be saved.",
  "page.dream.settings.unavailable": "This host does not provide a way to save dream settings.",
  "page.dream.notes.heading": "Notes for the next run",
  "page.dream.notes.label": "Note",
  "page.dream.notes.hint": "1 to {limit} characters. A longer note is refused, never shortened.",
  "page.dream.notes.placeholder": "What should the next dream run remember?",
  "page.dream.notes.add": "Add note",
  "page.dream.notes.adding": "Adding…",
  "page.dream.notes.remove": "Remove",
  "page.dream.notes.removing": "Removing…",
  "page.dream.notes.counter": "{used} / {limit} characters",
  "page.dream.notes.refresh": "Refresh notes",
  "page.dream.notes.emptyTitle": "No notes queued",
  "page.dream.notes.emptyBody": "The next dream run reads this queue.",
  "page.dream.notes.added": "Note queued.",
  "page.dream.notes.alreadyGone": "The queue no longer held that note; the list was read again.",
  "page.dream.notes.clear": "Clear notes",
  "page.dream.notes.clearing": "Clearing…",
  "page.dream.notes.cleared": "Cleared {count} note(s); the queue was read again.",
  "page.dream.notes.clearFailed": "The notes could not be cleared.",
  "page.dream.notes.addFailed": "The note could not be queued.",
  "page.dream.notes.removeFailed": "The note could not be removed.",
  "page.dream.notes.unavailable": "This host does not provide dream notes.",
  "page.dream.run.heading": "Manual run",
  "page.dream.run.budget": "Budget for this run (tokens, optional)",
  "page.dream.run.budgetHint":
    "Leave blank to use the agent's per-run budget. The budget a run reports is read from the engine.",
  "page.dream.run.start": "Run now",
  "page.dream.run.running": "Running…",
  "page.dream.run.inProgress": "A run is already in progress.",
  "page.dream.run.started": "The run started.",
  "page.dream.run.startedUnread":
    "The run started, but part of the follow-up state could not be read.",
  "page.dream.run.runId": "Run id: {id}",
  "page.dream.run.refused": "The engine declined this run; no run started.",
  "page.dream.run.failed": "The run request failed.",
  "page.dream.run.outcomeNote":
    "The status above was read again; it is the only proof of whether a run is live.",
  "page.dream.run.unavailable": "This host does not provide a manual dream run.",
  "page.dream.validation.budget":
    "The budget must be a whole number of tokens above zero; nothing was sent.",
  "page.dream.validation.budgetTooLarge":
    "A dream run may use at most {limit} tokens; nothing was sent.",
  "page.dream.validation.noteEmpty": "Write something to remember before adding a note.",
  "page.dream.validation.noteTooLong":
    "A note may be at most {limit} characters; it was not saved or shortened.",
  "page.dream.validation.queueFull":
    "The queue is full at {limit} notes; remove one before adding another.",
  "page.dream.failure.refused": "The engine declined the request.",
  "page.dream.failure.transport": "The request could not be delivered to the engine.",
  "page.dream.failure.permission": "The engine refused the request for permission reasons.",
  "page.dream.failure.engine": "The engine reported an error.",
  "page.dream.failure.invalid": "The request was refused before anything was sent.",
  "page.dream.failure.malformed": "The engine's answer could not be read.",
};
