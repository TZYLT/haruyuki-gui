/**
 * The schedule page's catalogue and the translator a host injects.
 *
 * ## Why the page carries a catalogue
 *
 * A shared page must not hard-code a language, and the repository's message
 * catalogue is owned by a different surface: its keys are type-checked against
 * one English module, and adding keys there is its own change. So this module
 * states the page's keys and an English default for each one, and the page takes
 * a translator as a prop. A shell with its own catalogue passes its own `t`; a
 * shell that has not gained these keys yet gets the default sentences instead of
 * an untranslatable page.
 *
 * The keys use the `page.schedule.*` namespace the catalogue already reserves
 * (`page.schedule.title` exists there today), and every key is a legal
 * `page.schedule.<name>` path, so moving this table into the shared catalogue is
 * a copy and not a rename.
 *
 * ## What a translator is
 *
 * A function of a key and named values, returning one sentence. Named values
 * are interpolated as `{name}`; a value the caller did not pass keeps its
 * placeholder visible, which is a bug worth seeing rather than an empty string
 * that reads like deliberate copy.
 */

import type { Translator } from "../../i18n/index.js";
import type { SchedulePageFailureCode } from "./types.js";

/** Values a message may interpolate. */
export type SchedulePageValues = Record<string, string | number>;

/** One message the page can draw. */
export type SchedulePageKey =
  | "page.schedule.title"
  | "page.schedule.loading"
  | "page.schedule.initial"
  | "page.schedule.empty.title"
  | "page.schedule.empty.hint"
  | "page.schedule.error.title"
  | "page.schedule.list.label"
  | "page.schedule.action.load"
  | "page.schedule.action.refresh"
  | "page.schedule.action.trigger"
  | "page.schedule.action.pause"
  | "page.schedule.action.resume"
  | "page.schedule.action.delete"
  | "page.schedule.action.runLog"
  | "page.schedule.action.openRun"
  | "page.schedule.action.cancel"
  | "page.schedule.action.confirmDelete"
  | "page.schedule.action.named"
  | "page.schedule.note.notWired"
  | "page.schedule.note.busy"
  | "page.schedule.row.nextRun"
  | "page.schedule.row.nextRunNone"
  | "page.schedule.row.nextRunPaused"
  | "page.schedule.row.nextRunUnknown"
  | "page.schedule.row.expression"
  | "page.schedule.row.timezone"
  | "page.schedule.type.prompt"
  | "page.schedule.type.command"
  | "page.schedule.type.dream"
  | "page.schedule.type.unknown"
  | "page.schedule.permission.standard"
  | "page.schedule.permission.acceptEdits"
  | "page.schedule.permission.unrestricted"
  | "page.schedule.permission.unknown"
  | "page.schedule.status.active"
  | "page.schedule.status.paused"
  | "page.schedule.status.pausedAuto"
  | "page.schedule.status.fired"
  | "page.schedule.status.missed"
  | "page.schedule.status.cancelled"
  | "page.schedule.target.existing"
  | "page.schedule.target.new"
  | "page.schedule.target.hidden"
  | "page.schedule.target.unknown"
  | "page.schedule.failure.invalid"
  | "page.schedule.failure.notFound"
  | "page.schedule.failure.refused"
  | "page.schedule.failure.unsupported"
  | "page.schedule.failure.unavailable"
  | "page.schedule.failure.timeout"
  | "page.schedule.failure.malformed"
  | "page.schedule.trigger.started"
  | "page.schedule.trigger.runId"
  | "page.schedule.trigger.unknown"
  | "page.schedule.trigger.unknownHint"
  | "page.schedule.trigger.blocked"
  | "page.schedule.readback.failed"
  | "page.schedule.readback.missing"
  | "page.schedule.delete.title"
  | "page.schedule.delete.body"
  | "page.schedule.delete.done"
  | "page.schedule.delete.gone"
  | "page.schedule.pause.done"
  | "page.schedule.resume.done"
  | "page.schedule.action.create"
  | "page.schedule.action.edit"
  | "page.schedule.action.close"
  | "page.schedule.nextRunSource.list"
  | "page.schedule.nextRunSource.get"
  | "page.schedule.create.title"
  | "page.schedule.create.body"
  | "page.schedule.create.label"
  | "page.schedule.create.hint"
  | "page.schedule.create.example"
  | "page.schedule.create.submit"
  | "page.schedule.create.issues"
  | "page.schedule.create.missing"
  | "page.schedule.create.flag"
  | "page.schedule.create.done"
  | "page.schedule.create.unconfirmed"
  | "page.schedule.edit.title"
  | "page.schedule.edit.body"
  | "page.schedule.edit.hint"
  | "page.schedule.edit.submit"
  | "page.schedule.edit.done"
  | "page.schedule.edit.nothing"
  | "page.schedule.edit.name"
  | "page.schedule.edit.description"
  | "page.schedule.edit.cron"
  | "page.schedule.edit.timezone"
  | "page.schedule.edit.recurring"
  | "page.schedule.edit.conversation"
  | "page.schedule.edit.permission"
  | "page.schedule.edit.permissionKeep"
  | "page.schedule.edit.catchUp"
  | "page.schedule.edit.timeout"
  | "page.schedule.edit.wait"
  | "page.schedule.edit.prompt"
  | "page.schedule.edit.payload"
  | "page.schedule.edit.minutesHint"
  | "page.schedule.lastRun.success"
  | "page.schedule.lastRun.failed"
  | "page.schedule.lastRun.skipped"
  | "page.schedule.lastRun.none"
  | "page.schedule.lastRun.at"
  | "page.schedule.lastRun.failedCount"
  | "page.schedule.unattended.note"
  | "page.schedule.runs.title"
  | "page.schedule.runs.loading"
  | "page.schedule.runs.empty"
  | "page.schedule.runs.timeHint"
  | "page.schedule.runs.total"
  | "page.schedule.runs.range"
  | "page.schedule.runs.newer"
  | "page.schedule.runs.older"
  | "page.schedule.runs.outcomeUnknown"
  | "page.schedule.outcome.success"
  | "page.schedule.outcome.failed"
  | "page.schedule.outcome.skipped"
  | "page.schedule.outcome.timeout"
  | "page.schedule.outcome.cancelled"
  | "page.schedule.runStatus.ok"
  | "page.schedule.runStatus.error"
  | "page.schedule.runStatus.skipped"
  | "page.schedule.runs.duration"
  | "page.schedule.runs.paused"
  | "page.schedule.runs.notWired"
  | "page.schedule.runs.openSucceeded"
  | "page.schedule.runs.openReadOnly"
  | "page.schedule.runs.openFailed";

/** The translate function a host injects. */
export type SchedulePageTranslate = (key: SchedulePageKey, values?: SchedulePageValues) => string;

/**
 * What a shell may inject as the page's translator.
 *
 * A shell that owns a message catalogue passes the shared `Translator`; one that
 * has not gained this page's keys, or a test, passes a translator built here. The
 * page resolves every sentence through {@link schedulePageSentenceOf}, which keeps
 * the English default when the injected catalogue does not register a key yet.
 */
export type SchedulePageTranslateInput = SchedulePageTranslate | Translator;

/**
 * The sentence that names each failure branch.
 *
 * Shared by the page and its run-history panel so a failure reads the same
 * wherever it is drawn, and so a branch added to the union is a type error here
 * rather than a silent fallback to another branch's sentence.
 */
export const SCHEDULE_FAILURE_KEYS = {
  "invalid-input": "page.schedule.failure.invalid",
  "not-found": "page.schedule.failure.notFound",
  refused: "page.schedule.failure.refused",
  unsupported: "page.schedule.failure.unsupported",
  unavailable: "page.schedule.failure.unavailable",
  timeout: "page.schedule.failure.timeout",
  "malformed-reply": "page.schedule.failure.malformed",
} as const satisfies Record<SchedulePageFailureCode, SchedulePageKey>;

/**
 * The English default for every key.
 *
 * The sentences state what the page knows, never more: "next run unknown" is a
 * sentence, "next run: soon" is a guess, and "run started" appears only for an
 * answer the engine confirmed.
 */
export const SCHEDULE_PAGE_COPY = {
  "page.schedule.title": "Schedule",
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
  "page.schedule.action.openRun": "Open that run",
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
  "page.schedule.action.edit": "Edit",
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
  "page.schedule.lastRun.success": "Last run succeeded",
  "page.schedule.lastRun.failed": "Last run failed",
  "page.schedule.lastRun.skipped": "Last run was skipped",
  "page.schedule.lastRun.none": "No last run recorded",
  "page.schedule.lastRun.at": "at {when}",
  "page.schedule.lastRun.failedCount": "{count} failed run(s) counted on this task",
  "page.schedule.unattended.note":
    "Scheduled runs are unattended: a tool that needs approval is refused.",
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
  "page.schedule.runs.openSucceeded": "Opened that run's record.",
  "page.schedule.runs.openReadOnly":
    "It is a hidden record, so it is read-only: nothing there can be sent or approved.",
  "page.schedule.runs.openFailed": "That run's record could not be opened.",
} as const satisfies Record<SchedulePageKey, string>;

/**
 * Fill the named values of one message.
 *
 * Unpassed values keep their `{placeholder}`: a visible gap names the argument
 * that is missing, while an empty string would look like intended copy.
 *
 * @param template the message, with `{name}` placeholders
 * @param values the named arguments, when the message takes any
 * @returns the formatted sentence
 */
export function formatSchedulePageCopy(template: string, values?: SchedulePageValues): string {
  if (values === undefined) {
    return template;
  }

  return template.replace(/\{([a-zA-Z][a-zA-Z0-9]*)\}/g, (placeholder, name: string) => {
    const value = values[name];

    return value === undefined ? placeholder : String(value);
  });
}

/**
 * Build a translator over the default catalogue, with overrides.
 *
 * The host uses this to start from the page's English and replace the sentences
 * it owns; a test uses it to assert the page reads its copy from the catalogue
 * rather than from a literal in the component.
 *
 * @param overrides sentences to replace, by key
 * @returns a translator the page accepts
 */
export function createSchedulePageTranslate(
  overrides: Partial<Record<SchedulePageKey, string>> = {},
): SchedulePageTranslate {
  const messages: Record<SchedulePageKey, string> = { ...SCHEDULE_PAGE_COPY };

  for (const key of Object.keys(overrides) as SchedulePageKey[]) {
    const sentence = overrides[key];

    if (sentence !== undefined) {
      messages[key] = sentence;
    }
  }

  return (key, values) => formatSchedulePageCopy(messages[key], values);
}

/**
 * Resolve one sentence, falling back to the page's English default.
 *
 * The shared catalogues are owned elsewhere and do not register this page's keys
 * yet; their translator throws for a key it does not know rather than answering
 * with the key. A page that let that throw escape would blank a label over a
 * missing catalogue entry, so the page keeps its own English sentence until the
 * key is copied into the catalogue. A translator built here answers every key
 * itself, so the fallback is only reached for a catalogue that is missing one.
 *
 * @param translate the translator the host injected
 * @param key the key this page draws
 * @param values the named values the sentence interpolates, when it takes any
 * @returns the sentence to draw
 */
export function schedulePageSentenceOf(
  translate: SchedulePageTranslateInput,
  key: SchedulePageKey,
  values?: SchedulePageValues,
): string {
  try {
    // The injected catalogue's key union is wider than this page's; asking it for
    // one of this page's keys is exactly how an unregistered key is detected.
    const sentence = (translate as unknown as (key: string, values?: SchedulePageValues) => string)(
      key,
      values,
    );

    if (typeof sentence === "string") return sentence;
  } catch {
    // The catalogue does not know this key yet: the page's own sentence stands in.
  }

  return formatSchedulePageCopy(SCHEDULE_PAGE_COPY[key], values);
}

/**
 * Build the page's translator from whatever the host injected.
 *
 * @param input the host's translator, or none to use the English defaults
 * @returns a total translator over this page's keys
 */
export function schedulePageTranslateOf(input?: SchedulePageTranslateInput): SchedulePageTranslate {
  if (input === undefined) return createSchedulePageTranslate();

  return (key, values) => schedulePageSentenceOf(input, key, values);
}
