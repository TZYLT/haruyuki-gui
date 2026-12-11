/**
 * The dream page's wording, and the way a host replaces it.
 *
 * ## Why the copy is a function rather than a message key
 *
 * This package's message catalogue is a frozen, typed surface: a key that does
 * not exist does not compile, and adding one is a change to a shared file. The
 * page is delivered before its catalogue entries are, and both shells already
 * translate their own page text through injected overrides (the settings sections
 * next door take a copy object). So the page asks for a translator and keeps an
 * English default beside each key: a host that supplies `t` gets its language, and
 * a host that does not still gets readable English.
 *
 * The default is a real translator, not an identity function, so the page's own
 * component tests read the same sentences a reader sees. Values are interpolated
 * as `{name}` in the default sheet; a supplied translator receives the same
 * values object and is free to use ICU or plain concatenation.
 *
 * ## Why every sentence lives here
 *
 * A page that inlined a label in JSX would render English in both locales, and
 * the repository's i18n lint rule exists because that defect is invisible in
 * review. One sheet also makes the refusal sentences assertable: a test can name
 * the key it expects instead of a sentence that a future wording change breaks.
 *
 * ## What is deliberately not translated
 *
 * The engine's vocabulary -- tier names, run statuses, trigger sources, note
 * authors and outcomes -- is data reported by the reading, drawn verbatim. It is
 * closed by the engine, not by this page, and inventing a page-side translation
 * table would be a second source of truth for words the engine may extend.
 */

/** Every sentence the dream page can draw. */
export type DreamCopyKey =
  | "title"
  | "unknown"
  | "retry"
  | "status.heading"
  | "status.enabled"
  | "status.on"
  | "status.off"
  | "status.running"
  | "status.runningSince"
  | "status.runningUsage"
  | "status.runningTier"
  | "status.notRunning"
  | "status.lastRun"
  | "status.lastRunEntry"
  | "status.noLastRun"
  | "status.nextEligible"
  | "status.nextEligibleAt"
  | "status.noNextEligible"
  | "status.refresh"
  | "status.openRun"
  | "status.opening"
  | "status.openedRun"
  | "status.openMissing"
  | "status.openFailed"
  | "settings.heading"
  | "settings.enabled"
  | "settings.budget"
  | "settings.budgetHint"
  | "settings.tiers"
  | "settings.save"
  | "settings.saving"
  | "settings.saved"
  | "settings.unconfirmed"
  | "settings.saveFailed"
  | "settings.unavailable"
  | "notes.heading"
  | "notes.label"
  | "notes.hint"
  | "notes.placeholder"
  | "notes.add"
  | "notes.adding"
  | "notes.remove"
  | "notes.removing"
  | "notes.counter"
  | "notes.refresh"
  | "notes.emptyTitle"
  | "notes.emptyBody"
  | "notes.added"
  | "notes.alreadyGone"
  | "notes.clear"
  | "notes.clearing"
  | "notes.cleared"
  | "notes.clearFailed"
  | "notes.addFailed"
  | "notes.removeFailed"
  | "notes.unavailable"
  | "run.heading"
  | "run.budget"
  | "run.budgetHint"
  | "run.start"
  | "run.running"
  | "run.inProgress"
  | "run.started"
  | "run.startedUnread"
  | "run.runId"
  | "run.refused"
  | "run.failed"
  | "run.outcomeNote"
  | "run.unavailable"
  | "validation.budget"
  | "validation.budgetTooLarge"
  | "validation.noteEmpty"
  | "validation.noteTooLong"
  | "validation.queueFull"
  | "failure.refused"
  | "failure.transport"
  | "failure.permission"
  | "failure.engine"
  | "failure.invalid"
  | "failure.malformed";

/** Values a message may interpolate. */
export type DreamCopyValues = Readonly<Record<string, string | number>>;

/** One translator: a key and its values resolve to display text. */
export type DreamTranslate = (key: DreamCopyKey, values?: DreamCopyValues) => string;

/** The page's English wording, keyed by {@link DreamCopyKey}. */
export const DREAM_DEFAULT_COPY: Readonly<Record<DreamCopyKey, string>> = Object.freeze({
  title: "Dream",
  unknown: "Unknown",
  retry: "Try again",

  "status.heading": "Status",
  "status.enabled": "Dream runs",
  "status.on": "Enabled",
  "status.off": "Disabled",
  "status.running": "Current run",
  "status.runningSince": "Running since {at}",
  "status.runningUsage": "Tokens used",
  "status.runningTier": "Tier",
  "status.notRunning": "No run in progress",
  "status.lastRun": "Last run",
  "status.lastRunEntry": "{status} ({trigger}) · {at}",
  "status.noLastRun": "No run recorded",
  "status.nextEligible": "Next eligible",
  "status.nextEligibleAt": "{at}",
  "status.noNextEligible": "No idle window is due",
  "status.refresh": "Refresh status",
  "status.openRun": "Open that run",
  "status.opening": "Opening…",
  "status.openedRun":
    "Opened the run's record. It is read-only: nothing there can be sent or approved.",
  "status.openMissing":
    "No hidden record matches that run; it may have been deleted or may no longer be hidden.",
  "status.openFailed": "The run's record could not be opened.",

  "settings.heading": "Settings",
  "settings.enabled": "Allow dream runs for this agent",
  "settings.budget": "Per-run token budget",
  "settings.budgetHint": "A whole number of tokens above zero.",
  "settings.tiers": "Tiers",
  "settings.save": "Save settings",
  "settings.saving": "Saving…",
  "settings.saved": "Saved; the values below were read back.",
  "settings.unconfirmed": "Saved, but the new values could not be read back.",
  "settings.saveFailed": "The settings could not be saved.",
  "settings.unavailable": "This host does not provide a way to save dream settings.",

  "notes.heading": "Notes for the next run",
  "notes.label": "Note",
  "notes.hint": "1 to {limit} characters. A longer note is refused, never shortened.",
  "notes.placeholder": "What should the next dream run remember?",
  "notes.add": "Add note",
  "notes.adding": "Adding…",
  "notes.remove": "Remove",
  "notes.removing": "Removing…",
  "notes.counter": "{used} / {limit} characters",
  "notes.refresh": "Refresh notes",
  "notes.emptyTitle": "No notes queued",
  "notes.emptyBody": "The next dream run reads this queue.",
  "notes.added": "Note queued.",
  "notes.alreadyGone": "The queue no longer held that note; the list was read again.",
  "notes.clear": "Clear notes",
  "notes.clearing": "Clearing…",
  "notes.cleared": "Cleared {count} note(s); the queue was read again.",
  "notes.clearFailed": "The notes could not be cleared.",
  "notes.addFailed": "The note could not be queued.",
  "notes.removeFailed": "The note could not be removed.",
  "notes.unavailable": "This host does not provide dream notes.",

  "run.heading": "Manual run",
  "run.budget": "Budget for this run (tokens, optional)",
  "run.budgetHint":
    "Leave blank to use the agent's per-run budget. The budget a run reports is read from the engine.",
  "run.start": "Run now",
  "run.running": "Running…",
  "run.inProgress": "A run is already in progress.",
  "run.started": "The run started.",
  "run.startedUnread": "The run started, but part of the follow-up state could not be read.",
  "run.runId": "Run id: {id}",
  "run.refused": "The engine declined this run; no run started.",
  "run.failed": "The run request failed.",
  "run.outcomeNote":
    "The status above was read again; it is the only proof of whether a run is live.",
  "run.unavailable": "This host does not provide a manual dream run.",

  "validation.budget": "The budget must be a whole number of tokens above zero; nothing was sent.",
  "validation.budgetTooLarge": "A dream run may use at most {limit} tokens; nothing was sent.",
  "validation.noteEmpty": "Write something to remember before adding a note.",
  "validation.noteTooLong":
    "A note may be at most {limit} characters; it was not saved or shortened.",
  "validation.queueFull": "The queue is full at {limit} notes; remove one before adding another.",

  "failure.refused": "The engine declined the request.",
  "failure.transport": "The request could not be delivered to the engine.",
  "failure.permission": "The engine refused the request for permission reasons.",
  "failure.engine": "The engine reported an error.",
  "failure.invalid": "The request was refused before anything was sent.",
  "failure.malformed": "The engine's answer could not be read.",
});

/**
 * Interpolate `{name}` slots in one default sentence.
 *
 * A missing value leaves its placeholder visible rather than inserting an empty
 * string: a blank where a number should be is the hardest kind of bug to notice,
 * and a placeholder is a sentence a reviewer can see. A supplied translator does
 * its own interpolation and never reaches this function.
 *
 * @param template the sentence with `{name}` slots
 * @param values the values to substitute
 * @returns the sentence with known slots filled
 */
function formatDefault(template: string, values?: DreamCopyValues): string {
  if (values === undefined) return template;

  return template.replace(/\{([a-zA-Z][a-zA-Z0-9]*)\}/g, (whole, name: string) => {
    const value = values[name];
    return value === undefined ? whole : String(value);
  });
}

/**
 * Resolve the translator the page will use.
 *
 * @param t the host's translator, when it supplied one
 * @returns the host's translator, or the English default sheet
 */
export function dreamTranslator(t?: DreamTranslate): DreamTranslate {
  if (t !== undefined) return t;

  return (key, values) => formatDefault(DREAM_DEFAULT_COPY[key], values);
}
