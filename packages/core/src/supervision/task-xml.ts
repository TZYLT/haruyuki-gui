/**
 * Reading a Task Scheduler definition out of `schtasks /Query /XML`.
 *
 * Ownership is decided by one pair of elements -- the action's command line --
 * but the status report has to say more than "a task exists and it is ours":
 * which account the task runs as, when it repeats, and whether its definition
 * is enabled. All of it is in the same payload, in `<Principals>`, `<Triggers>`
 * and `<Settings>`, and all of it is read from the payload rather than assumed
 * from the command that created the task.
 *
 * Four rules shape the reading.
 *
 * - **Unstated is `null`, never a default.** A trigger with no `<Repetition>` is
 *   not "once a minute", and an account the payload does not name is not the
 *   current user. Every element that is absent becomes `null`, so the caller can
 *   say "the XML does not state it" instead of inventing a plausible value.
 *
 * - **Only a task document is read.** A payload without a `<Task>` root -- an
 *   error page, a truncated write, the output of a different command -- is not a
 *   definition, however many `<Command>`-looking strings it happens to contain.
 *
 * - **The first trigger and the `Author` principal win.** The schema allows up
 *   to 48 triggers and several principals per task; the registration this shell
 *   creates has exactly one of each, and a multi-trigger task is reported by its
 *   first trigger in document order rather than by a merged guess.
 *
 * - **A UTF-16 document decoded as UTF-8 is tolerated.** The stream is decoded
 *   from its byte-order mark at the process boundary (`./task-command`), so a
 *   caller normally hands this module plain text. Strings that already carry the
 *   old transport artefacts -- a leading mark and a NUL after every ASCII
 *   character -- still read, because `schtasks` writes UTF-16LE and a runner that
 *   asked for UTF-8 hands over exactly that. Dropping NULs and a leading mark
 *   recovers an ASCII document exactly. This is tolerance for an already damaged
 *   string, not a decode: a non-ASCII character such a string lost cannot be
 *   recovered here, which is why the decoding belongs at the byte boundary.
 *
 * The reading is deliberately hand-written rather than delegated to an XML
 * parser. The package has no XML dependency, the payload is a fixed schema with
 * one shallow level of nesting per element read here, and a hand-written reader
 * cannot be talked into external-entity resolution or a DTD fetch by a payload
 * the shell did not write. Every element it reads is matched by its literal name
 * in both its plain and namespace-prefixed form.
 */

/** One executable action as Task Scheduler stored it. */
export interface ScheduledTaskAction {
  /** `<Command>` verbatim, XML entities decoded. */
  command: string;
  /** `<Arguments>` verbatim, XML entities decoded. */
  arguments: string;
  /** Launcher path the action references, or `null` when nothing readable. */
  launcher: string | null;
}

/** A trigger's repetition block, as stored. */
export interface ScheduledTaskRepetition {
  /** `<Interval>` verbatim: an ISO-8601 duration such as `PT1M`. */
  interval: string | null;
  /** `<Duration>` verbatim; `null` means no end is stored, not "one interval". */
  duration: string | null;
  /** `<StopAtDurationEnd>`; `null` when the element is absent. */
  stopAtDurationEnd: boolean | null;
}

/** One trigger as stored. */
export interface ScheduledTaskTrigger {
  /** Local element name, e.g. `TimeTrigger` or `CalendarTrigger`. */
  kind: string;
  /** Repetition block; `null` for a trigger that fires once and is not repeated. */
  repetition: ScheduledTaskRepetition | null;
  /** The trigger's own `<Enabled>`; `null` when the element is absent. */
  enabled: boolean | null;
  /**
   * `<StartBoundary>` verbatim. The value is normally the machine's local time
   * with no offset, so it is reported as written rather than converted.
   */
  startBoundary: string | null;
}

/** The account a task runs as, as `<Principals>` stored it. */
export interface ScheduledTaskPrincipal {
  /** `UserId` or `GroupId` verbatim: `DOMAIN\user`, an account name, or a SID. */
  runAs: string | null;
  /** Which element {@link runAs} came from; `null` when neither is present. */
  runAsKind: "user" | "group" | null;
  /** `<LogonType>`, e.g. `InteractiveToken` or `Password`. */
  logonType: string | null;
  /** `<RunLevel>`, e.g. `LeastPrivilege` or `HighestAvailable`. */
  runLevel: string | null;
}

/** Everything one `/Query /XML` payload states about its task. */
export interface ScheduledTaskRegistration {
  /** The first executable action; never `null`, because that rejects the payload. */
  action: ScheduledTaskAction;
  /** The `Author` principal; every field is `null` when `<Principals>` is absent. */
  principal: ScheduledTaskPrincipal;
  /** The first trigger in document order; `null` when the task has no trigger. */
  trigger: ScheduledTaskTrigger | null;
  /** `<Settings><Enabled>`: whether the definition is enabled; `null` if unstated. */
  definitionEnabled: boolean | null;
}

/**
 * Read the first executable action out of a `/Query /XML` response.
 *
 * Task Scheduler stores `wscript.exe` and the quoted launcher path in
 * `<Command>`/`<Arguments>`. A task registered by an older build may carry the
 * whole path in `<Command>`; the arguments win when both are present, which is
 * the shape every registration since the engine's launcher existed uses.
 *
 * @param xml the payload, as the runner decoded it
 * @returns the action, or `null` when the payload carries no command line
 */
export function parseScheduledTaskXml(xml: string): ScheduledTaskAction | null {
  const readable = normalizeTaskPayload(xml);

  const command = elementText(readable, "Command") ?? "";
  const args = elementText(readable, "Arguments") ?? "";

  if (command.length === 0 && args.length === 0) return null;

  const referenced = args.length > 0 ? args : command;
  return {
    command,
    arguments: args,
    launcher: firstCommandLineToken(referenced),
  };
}

/**
 * Read what one `/Query /XML` payload states about its task.
 *
 * The decision the caller can rely on is the {@link ScheduledTaskRegistration}
 * being non-`null`: that means the payload is a task document with an executable
 * action. Individual facts inside it may still be `null` when the payload does
 * not state them, and a surface must report those as unstated rather than as the
 * shell's own idea of what they should be.
 *
 * @param xml the payload, as the runner decoded it
 * @returns the definition, or `null` when the payload is not a task with an action
 */
export function parseScheduledTaskRegistration(xml: string): ScheduledTaskRegistration | null {
  const readable = normalizeTaskPayload(xml);
  if (!hasTaskRoot(readable)) return null;

  const action = parseScheduledTaskXml(readable);
  if (action === null) return null;

  return {
    action,
    principal: readPrincipal(readable),
    trigger: readFirstTrigger(readable),
    definitionEnabled: readDefinitionEnabled(readable),
  };
}

/**
 * One English sentence stating the action, the account and the period.
 *
 * Every clause is derived from what the payload states, and a value the payload
 * omits is reported as unstated. A surface can show this sentence verbatim; a
 * caller that formats its own text reads the structured fields instead.
 *
 * @param registration the parsed definition
 * @returns a sentence naming the action, the run-as account and the period
 */
export function describeScheduledTaskRegistration(registration: ScheduledTaskRegistration): string {
  return [
    actionSentence(registration.action),
    principalSentence(registration.principal),
    triggerSentence(registration.trigger),
    definitionSentence(registration.definitionEnabled),
  ].join(" ");
}

// ── Sentences ──────────────────────────────────────────────────────

function actionSentence(action: ScheduledTaskAction): string {
  const commandLine = [action.command, action.arguments]
    .filter((part) => part.length > 0)
    .join(" ");
  return `The task action is ${commandLine}.`;
}

function principalSentence(principal: ScheduledTaskPrincipal): string {
  if (principal.runAs === null) {
    return "The payload does not state which account the task runs as.";
  }

  const who = principal.runAsKind === "group" ? "for the group" : "as";
  const qualifiers = [
    principal.logonType === null ? null : `logon type ${principal.logonType}`,
    principal.runLevel === null ? null : `run level ${principal.runLevel}`,
  ].filter((part): part is string => part !== null);

  const suffix = qualifiers.length === 0 ? "" : ` (${qualifiers.join(", ")})`;
  return `The task runs ${who} ${principal.runAs}${suffix}.`;
}

function triggerSentence(trigger: ScheduledTaskTrigger | null): string {
  if (trigger === null) {
    return "The payload stores no trigger, so the task has no stored schedule.";
  }

  const kind = trigger.kind;
  const repetition = trigger.repetition;
  if (repetition === null) {
    return `The trigger is ${kind} and does not repeat.`;
  }

  const interval = repetition.interval;
  if (interval === null) {
    return `The trigger is ${kind} and its repetition interval is not stated.`;
  }

  const duration =
    repetition.duration === null ? "with no stored end" : `for ${repetition.duration}`;
  const disabled = trigger.enabled === false ? " That trigger is disabled." : "";
  return `The trigger is ${kind} and repeats every ${interval} ${duration}.${disabled}`;
}

function definitionSentence(definitionEnabled: boolean | null): string {
  if (definitionEnabled === null) {
    return "The payload does not state whether the task definition is enabled.";
  }
  return definitionEnabled ? "The task definition is enabled." : "The task definition is disabled.";
}

// ── Elements ───────────────────────────────────────────────────────

/** The task's `<Settings><Enabled>` switch, or `null` when it is not stated. */
function readDefinitionEnabled(xml: string): boolean | null {
  const settings = blockText(xml, "Settings");
  return settings === null ? null : booleanElement(settings, "Enabled");
}

/** The `Author` principal, with every field `null` when there is none. */
function readPrincipal(xml: string): ScheduledTaskPrincipal {
  const principals = blockText(xml, "Principals");
  const element = principals === null ? null : firstElement(principals, "Principal");
  if (element === null) return emptyPrincipal();

  const userId = elementText(element.body, "UserId");
  const groupId = elementText(element.body, "GroupId");
  const runAs = userId ?? groupId;

  return {
    runAs,
    runAsKind: userId !== null ? "user" : groupId !== null ? "group" : null,
    logonType: elementText(element.body, "LogonType"),
    runLevel: elementText(element.body, "RunLevel"),
  };
}

/** The first trigger in document order, or `null` when the task carries none. */
function readFirstTrigger(xml: string): ScheduledTaskTrigger | null {
  const triggers = blockText(xml, "Triggers");
  if (triggers === null) return null;

  const element = firstElement(triggers, null, "Trigger");
  if (element === null) return null;

  return {
    kind: localName(element.name),
    repetition: readRepetition(element.body),
    enabled: booleanElement(element.body, "Enabled"),
    startBoundary: elementText(element.body, "StartBoundary"),
  };
}

/** A trigger's `<Repetition>` block, or `null` when it does not repeat. */
function readRepetition(triggerBody: string): ScheduledTaskRepetition | null {
  const repetition = blockText(triggerBody, "Repetition");
  if (repetition === null) return null;

  return {
    interval: elementText(repetition, "Interval"),
    duration: elementText(repetition, "Duration"),
    stopAtDurationEnd: booleanElement(repetition, "StopAtDurationEnd"),
  };
}

// ── Payload and element helpers ────────────────────────────────────

/** A principal whose every fact is unstated. */
function emptyPrincipal(): ScheduledTaskPrincipal {
  return { runAs: null, runAsKind: null, logonType: null, runLevel: null };
}

/**
 * True when the payload is a Task Scheduler document at all.
 *
 * `<Task>` is the schema's root; `<Tasks>` (a collection dump) and an error page
 * do not match because the name is followed by a word boundary check.
 */
function hasTaskRoot(xml: string): boolean {
  return /<(?:[A-Za-z_][\w.-]*:)?Task\b[^>]*>/u.test(xml);
}

/**
 * Undo the one transport artefact a UTF-16 stream leaves behind.
 *
 * A UTF-16LE document read as UTF-8 arrives as a leading byte-order mark (one or
 * two replacement characters) followed by NUL-interleaved ASCII. Removing those
 * is lossless for an ASCII document and is the only repair that does not depend
 * on which encoding the runner asked for.
 */
function normalizeTaskPayload(xml: string): string {
  return xml
    .replace(/^\uFEFF/u, "")
    .replace(/^\uFFFD+/u, "")
    .replaceAll("\u0000", "");
}

/** Inner text of the first `<name>...</name>` element, or `null` when absent. */
function blockText(scope: string, name: string): string | null {
  const pattern = new RegExp(
    `<(?:(?:[A-Za-z_][\\w.-]*):)?${name}\\b[^>]*>([\\s\\S]*?)<\\/(?:(?:[A-Za-z_][\\w.-]*):)?${name}>`,
    "iu",
  );
  const match = pattern.exec(scope);
  return match === null ? null : (match[1] ?? "");
}

/**
 * First element whose name is exactly `name`, or whose name ends with `suffix`.
 *
 * The paired form is tried together with the self-closing form and the earlier
 * one in the document wins, so an empty trigger before a populated one is still
 * the first trigger rather than being skipped.
 *
 * @param scope the text to search
 * @param name an exact local element name, or `null` to match {@link suffix}
 * @param suffix a name ending, used for the trigger families (`TimeTrigger`, ...)
 * @returns the element's tag name and inner text, or `null` when there is none
 */
function firstElement(
  scope: string,
  name: string | null,
  suffix?: string,
): { name: string; body: string } | null {
  const tag =
    name === null
      ? `(?:[A-Za-z_][\\w.-]*:)?(?:[A-Za-z_][\\w.-]*${suffix ?? ""})`
      : `(?:[A-Za-z_][\\w.-]*:)?${name}`;
  const paired = new RegExp(`<(${tag})\\b[^>]*>([\\s\\S]*?)<\\/\\1>`, "iu").exec(scope);
  const empty = new RegExp(`<(${tag})\\b[^>]*\\/>`, "iu").exec(scope);

  if (paired === null && empty === null) return null;
  if (paired === null) return { name: empty?.[1] ?? "", body: "" };
  if (empty === null) return { name: paired[1] ?? "", body: paired[2] ?? "" };

  return (empty.index ?? 0) < (paired.index ?? 0)
    ? { name: empty[1] ?? "", body: "" }
    : { name: paired[1] ?? "", body: paired[2] ?? "" };
}

/** Trimmed, entity-decoded text of one element, or `null` when absent or empty. */
function elementText(scope: string, name: string): string | null {
  const body = blockText(scope, name);
  if (body === null) return null;
  const text = decodeXmlEntities(body).trim();
  return text.length === 0 ? null : text;
}

/** A stored boolean element: `true`/`1` and `false`/`0`, anything else `null`. */
function booleanElement(scope: string, name: string): boolean | null {
  const text = elementText(scope, name)?.toLowerCase() ?? null;
  if (text === "true" || text === "1") return true;
  if (text === "false" || text === "0") return false;
  return null;
}

/** Element name without its namespace prefix; the payload may carry either. */
function localName(tag: string): string {
  const colon = tag.lastIndexOf(":");
  return colon === -1 ? tag : tag.slice(colon + 1);
}

/**
 * First token of a stored command line; a quoted token keeps its spaces.
 *
 * The returned token never carries the surrounding quotes: they exist to keep
 * the path together in the command line, not to be part of the path.
 */
function firstCommandLineToken(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;

  if (trimmed.startsWith('"')) {
    const closing = trimmed.indexOf('"', 1);
    return (closing === -1 ? trimmed.slice(1) : trimmed.slice(1, closing)).trim();
  }

  const whitespace = trimmed.search(/\s/u);
  return whitespace === -1 ? trimmed : trimmed.slice(0, whitespace);
}

function decodeXmlEntities(value: string): string {
  return value
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}
