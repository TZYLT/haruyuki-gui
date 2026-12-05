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
  | "page.schedule.action.cancel"
  | "page.schedule.action.confirmDelete"
  | "page.schedule.action.named"
  | "page.schedule.note.notWired"
  | "page.schedule.note.busy"
  | "page.schedule.row.nextRun"
  | "page.schedule.row.nextRunNone"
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
  | "page.schedule.resume.done";

/** The translate function a host injects. */
export type SchedulePageTranslate = (key: SchedulePageKey, values?: SchedulePageValues) => string;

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
