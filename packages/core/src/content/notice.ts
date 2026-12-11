/**
 * User-content cleaning: strip the agent-only reminders, lift task
 * notifications out of the text, and hand the rest back as ordered spans.
 *
 * Two different XML fragments arrive inside user content:
 *
 * - `<system-reminder>...</system-reminder>` is context the engine builds for
 *   the agent (environment, device, memory). It is not user prose and never
 *   becomes display text. The engine strips it on the echo path with a global,
 *   non-greedy match; this module uses the same shape so both paths agree. The
 *   marker is also engine-built in a second sense: a reader may ask to see a
 *   reminder, and {@link collectReminderParts} is the one classifier that says
 *   what a reminder is, so a surface never has to guess from a substring.
 * - `<task-notification>...</task-notification>` is a background task's result.
 *   It becomes a `notice` span, not user text: the summary is the title, the
 *   result is the body. A notification whose result contains a system reminder
 *   is agent-only context and is dropped whole.
 *
 * Order matters. Reminders are located on the raw text because a notification
 * may carry one in its result: that is exactly the agent-only case, and it must
 * be classified before the reminder is removed. The display text is then built
 * from a copy with the reminder ranges cut out, so prose around a reminder stays
 * one span (`"hello <reminder>...</reminder>world"` reads as `"hello world"`)
 * while a notification quoted inside a reminder disappears with it.
 *
 * Outside those removals the source text is preserved verbatim: spaces, blank
 * lines and line endings are never rewritten. Only the
 * engine's own transcript pointer lines are dropped.
 *
 * Notifications can arrive unclosed at the end of the content, and the engine
 * appends a `Full transcript available at:` line after one. Both are consumed
 * here so no XML reaches a surface.
 *
 * The XML is not parsed with a library. Only the five predefined entities are
 * decoded, once, which keeps `&amp;lt;` as the text `&lt;` instead of letting a
 * second pass turn it into a tag.
 */

/** Prose without the agent-only reminders. */
export type TextSpan = {
  readonly kind: "text";
  readonly text: string;
};

/** One background task notification, separated from user prose. */
export type TaskNotificationSpan = {
  readonly kind: "notice";
  readonly category: "task-notification";
  /** The decoded `summary`; `null` when the notification had none. */
  readonly title: string | null;
  /** The decoded `result`, with transcript lines removed. */
  readonly text: string;
};

/** One passive memory recall injection, separated from user prose. */
export type RecallSpan = {
  readonly kind: "recall";
  readonly items: number;
  readonly transcript: number;
  readonly memory: number;
  readonly text: string;
};

/** One displayable piece of user content, in source order. */
export type NoticeSpan = TextSpan | TaskNotificationSpan | RecallSpan;

const RECALL_MARKER_PATTERN =
  /^<recall-injected\s+items="(\d+)"\s+transcript="(\d+)"\s+memory="(\d+)"\s*\/>/;

/**
 * Parse a `<recall-injected ... />` reminder body.
 * Returns `null` when the inner text is a regular (non-recall) system reminder.
 */
export function parseRecallReminder(innerText: string): {
  readonly items: number;
  readonly transcript: number;
  readonly memory: number;
  readonly body: string;
} | null {
  const trimmed = innerText.trim();
  const match = RECALL_MARKER_PATTERN.exec(trimmed);
  if (match === null) {
    return null;
  }

  return {
    items: Number(match[1]),
    transcript: Number(match[2]),
    memory: Number(match[3]),
    body: unescapeXml(trimmed.slice(match[0].length).trim()),
  };
}

function extractRecallSpans(text: string): RecallSpan[] {
  const spans: RecallSpan[] = [];
  const pattern = /<system-reminder>([\s\S]*?)<\/system-reminder>/g;
  for (const match of text.matchAll(pattern)) {
    const parsed = parseRecallReminder(match[1] ?? "");
    if (parsed !== null) {
      spans.push({
        kind: "recall",
        items: parsed.items,
        transcript: parsed.transcript,
        memory: parsed.memory,
        text: parsed.body,
      });
    }
  }
  return spans;
}

/**
 * The engine's reminder shape. Global and non-greedy for the same reason as the
 * echo path: one message may carry several reminders, and a greedy match would
 * eat the user's text between the first opener and the last closer.
 */
const SYSTEM_REMINDER_PATTERN = /<system-reminder>[\s\S]*?<\/system-reminder>/g;

/**
 * One task notification, closed or unclosed to the end of the content.
 *
 * The body is non-greedy so the first closer wins. `$` in the alternation is the
 * unclosed variant. The trailing transcript line is consumed with the
 * notification so it cannot become a text span of its own.
 */
const TASK_NOTIFICATION_PATTERN =
  /<task-notification>([\s\S]*?)(?:<\/task-notification>|$)(?:[ \t]*\r?\n[ \t]*Full transcript available at:[^\r\n]*)?/g;

/** A notification's summary; non-greedy for the same reason as the body. */
const SUMMARY_PATTERN = /<summary>([\s\S]*?)<\/summary>/;

/** A notification's result; non-greedy for the same reason as the body. */
const RESULT_PATTERN = /<result>([\s\S]*?)<\/result>/;

/** The engine's trailing pointer to a task transcript; not user content. */
const TRANSCRIPT_LINE_PATTERN = /^[ \t]*Full transcript available at:[^\r\n]*(?:\r?\n|$)/gm;

/** Only the five XML predefined entities are decoded; no DTD, no library. */
const XML_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

const XML_ENTITY_PATTERN = /&(amp|lt|gt|quot|apos);/g;

/** A half-open range of the original text. */
type Range = {
  readonly start: number;
  readonly end: number;
};

/**
 * Remove every complete `<system-reminder>...</system-reminder>` block.
 *
 * An unterminated reminder is left alone: guessing where it ends would hide
 * real user text, and the engine's own regex behaves the same way.
 */
export function stripReminders(text: string): string {
  return text.replace(SYSTEM_REMINDER_PATTERN, "");
}

/** Decode the five predefined entities exactly once. */
function unescapeXml(text: string): string {
  return text.replace(
    XML_ENTITY_PATTERN,
    (entity: string, name: string) => XML_ENTITIES[name] ?? entity,
  );
}

/** Delete transcript pointer lines, wherever they appear. */
function dropTranscriptLines(text: string): string {
  return text.replace(TRANSCRIPT_LINE_PATTERN, "");
}

/**
 * Display text for a notification body. This is engine output, not user prose,
 * so its outer whitespace is trimmed; transcript pointer lines never display.
 */
function noticeBody(text: string): string {
  return dropTranscriptLines(unescapeXml(text)).trim();
}

/**
 * Append a text span only when it has visible characters.
 *
 * The text is sliced from the source verbatim: the user's prose is never
 * rewritten, so there is no trim, no line-ending conversion and no
 * blank-line collapsing. Only transcript pointer lines are removed, and an
 * empty or whitespace-only run still produces no span.
 */
function appendTextSpan(spans: NoticeSpan[], raw: string): void {
  const text = dropTranscriptLines(raw);
  if (text.trim().length > 0) {
    spans.push({ kind: "text", text });
  }
}

/** Every complete reminder range, in source order. */
function reminderRanges(text: string): Range[] {
  const ranges: Range[] = [];
  for (const match of text.matchAll(SYSTEM_REMINDER_PATTERN)) {
    const start = match.index ?? 0;
    ranges.push({ start, end: start + match[0].length });
  }
  return ranges;
}

/** Whether a zero-width position falls inside one of the ranges. */
function isInside(position: number, ranges: readonly Range[]): boolean {
  return ranges.some((range) => position >= range.start && position < range.end);
}

/**
 * Keep the parts of the text that are not covered by a range.
 *
 * The ranges come from a global regex, so they are already ordered and do not
 * overlap. `Math.max` guards against a caller handing in nested ranges.
 */
function cutRanges(text: string, ranges: readonly Range[]): string {
  if (ranges.length === 0) {
    return text;
  }

  let out = "";
  let cursor = 0;

  for (const range of ranges) {
    if (range.start > cursor) {
      out += text.slice(cursor, range.start);
    }
    cursor = Math.max(cursor, range.end);
  }

  if (cursor < text.length) {
    out += text.slice(cursor);
  }

  return out;
}

/**
 * Whether a raw notification body puts agent context in its result.
 *
 * The result is decoded before the marker check so the escaped
 * `&lt;system-reminder&gt;` form is caught too: both forms would otherwise
 * reach a surface as the literal XML the caller must never display.
 */
function hasAgentOnlyResult(body: string): boolean {
  const result = RESULT_PATTERN.exec(body);
  return unescapeXml(result?.[1] ?? "").includes("<system-reminder");
}

/**
 * Build one notice from the inside of a notification.
 *
 * A missing summary yields `title: null`; the result may legitimately be empty.
 * The decoded `<system-reminder` check is the fallback path for a notice whose
 * raw classification is unavailable; normally the caller decides agent-only
 * from the raw body before reminders are removed.
 */
function notificationFrom(body: string): TaskNotificationSpan | null {
  if (hasAgentOnlyResult(body)) {
    return null;
  }

  const summary = SUMMARY_PATTERN.exec(body);
  const result = RESULT_PATTERN.exec(body);

  const rawTitle = summary?.[1] ?? "";
  const rawResult = result?.[1] ?? "";
  const title = unescapeXml(rawTitle.trim());

  return {
    kind: "notice",
    category: "task-notification",
    title: title.length === 0 ? null : title,
    text: noticeBody(rawResult),
  };
}

/** How a raw notification is classified before reminders are stripped. */
type NotificationClass = {
  /** True when the notification starts inside a reminder and must vanish with it. */
  readonly insideReminder: boolean;
  /** True when its result carries agent-only context and it must not be shown. */
  readonly agentOnly: boolean;
};

/** Classify the raw notifications in source order. */
function classifyNotifications(text: string, reminders: readonly Range[]): NotificationClass[] {
  const classes: NotificationClass[] = [];

  for (const match of text.matchAll(TASK_NOTIFICATION_PATTERN)) {
    const start = match.index ?? 0;
    classes.push({
      insideReminder: isInside(start, reminders),
      agentOnly: hasAgentOnlyResult(match[1] ?? ""),
    });
  }

  return classes;
}

/**
 * Split user content into text and notice spans, in source order.
 *
 * Reminders are cut from the display text. Notifications are located twice: on
 * the raw text to classify agent-only results and notifications quoted inside
 * reminders, and on the cleaned text to produce spans. Notifications that were
 * inside a reminder are already gone from the cleaned text; the surviving ones
 * line up with the non-inside classifications in order.
 *
 * A dropped notification does not split the prose around it: the text on both
 * sides is accumulated and emitted as one span. That is still the source text
 * verbatim, minus the notification the user never wrote.
 */
export function extractNotifications(text: string): readonly NoticeSpan[] {
  const reminders = reminderRanges(text);
  const cleaned = cutRanges(text, reminders);
  const classes = classifyNotifications(text, reminders).filter((entry) => !entry.insideReminder);
  const spans: NoticeSpan[] = [];
  let classIndex = 0;
  let cursor = 0;
  let pending = "";

  for (const match of cleaned.matchAll(TASK_NOTIFICATION_PATTERN)) {
    const start = match.index ?? cursor;
    pending += cleaned.slice(cursor, start);
    cursor = start + match[0].length;

    const classification = classes[classIndex];
    classIndex += 1;

    const agentOnly = classification?.agentOnly ?? false;
    if (agentOnly) {
      continue;
    }

    const notice = notificationFrom(match[1] ?? "");
    if (notice === null) {
      continue;
    }

    appendTextSpan(spans, pending);
    pending = "";
    spans.push(notice);
  }

  pending += cleaned.slice(cursor);
  appendTextSpan(spans, pending);

  return spans;
}

/**
 * Parse one user message's `content`, from a live body or a history entry.
 *
 * A string is cleaned as a whole. An array is walked in part order: a text part
 * that is nothing but reminders is agent-only and contributes nothing; a mixed
 * part keeps its prose; every other part type is left to the part handlers.
 *
 * Callers only pass user messages here. A notification in another role is not
 * user content and is not extracted by that role's path.
 */
export function parseUserContent(content: unknown): readonly NoticeSpan[] {
  if (typeof content === "string") {
    return [...extractRecallSpans(content), ...extractNotifications(content)];
  }

  if (!Array.isArray(content)) {
    return [];
  }

  const spans: NoticeSpan[] = [];

  for (const part of content) {
    if (typeof part !== "object" || part === null) {
      continue;
    }

    const record = part as { readonly type?: unknown; readonly text?: unknown };
    if (record.type !== "text" || typeof record.text !== "string") {
      continue;
    }

    spans.push(...extractRecallSpans(record.text));

    // A part that is entirely reminder text carries agent context, not prose.
    // Whitespace-only parts are equally empty and produce no text/notice span.
    if (stripReminders(record.text).trim().length === 0) {
      continue;
    }

    spans.push(...extractNotifications(record.text));
  }

  return spans;
}

/**
 * One engine system reminder, exposed as display data.
 *
 * The runtime injects reminders into a turn as user-role text parts, each one a
 * complete `<system-reminder>...</system-reminder>` element. The listener
 * prepends such a part to the last user message and reports that it always
 * does; a mod's `turn_start` hook may append one the same way. The marker is
 * therefore the engine's own format, not a convention this repository invented,
 * and a reader that classifies a part has to match that format exactly rather
 * than look for the words.
 *
 * The text is the reminder's own body with the markers removed and the five
 * predefined entities decoded once. It is data for a surface to show: it is
 * never markup, and it is never the user's prose.
 */
export type ReminderPart = {
  readonly kind: "reminder";
  /** The reminder's text, trimmed and decoded once; never the markers. */
  readonly text: string;
};

/**
 * One whole text part that is nothing but one reminder.
 *
 * Anchored at both ends, with only the whitespace around the element tolerated.
 * That anchor is the whole strictness: a part that quotes the marker inside
 * prose, a part whose tag carries an attribute, a part whose closing tag is
 * missing and a part holding two reminders are all *not* this shape, and are
 * never classified as one. The engine's own emitter always writes the bare tag,
 * so a part that does not is unknown content, and unknown content is left
 * alone.
 */
const REMINDER_PART_PATTERN = /^<system-reminder>([\s\S]*)<\/system-reminder>$/;

/**
 * Any reminder marker, used to refuse a body that nests or repeats one.
 *
 * Necessary because the body group above is greedy: without this check a part
 * holding two elements would match, with the first closer counted as the body.
 */
const REMINDER_MARKER_PATTERN = /<\/?system-reminder>/;

/**
 * Classify one text part as a system reminder, or as nothing.
 *
 * `null` does not mean "empty": it means this part is not a reminder. A caller
 * must therefore leave such a part exactly as it was; an unknown part is never
 * reclassified, because a reader that guessed would show engine context as user
 * prose, or user prose as engine context, on the strength of a substring.
 *
 * @param text one text part, exactly as the message carries it
 * @returns the reminder, or `null` when the part is not one
 */
export function readReminderPart(text: string): ReminderPart | null {
  const match = REMINDER_PART_PATTERN.exec(text.trim());

  if (match === null) {
    return null;
  }

  const body = match[1] ?? "";

  // A second marker inside the body means this is not one well-formed element:
  // either two reminders in one part, or a closer the opener did not own.
  // Guessing which markers are real would hand a surface the marker itself as
  // text, which is exactly the leak this module exists to prevent.
  if (REMINDER_MARKER_PATTERN.test(body)) {
    return null;
  }

  return { kind: "reminder", text: unescapeXml(body.trim()) };
}

/**
 * Every reminder part in one message's content, in the order the message has it.
 *
 * A string content is classified as one part; an array is walked and only its
 * `type: "text"` entries are examined, because every other part type is
 * somebody else's to read. Entries that are not reminders are skipped without
 * being changed: this function collects reminders, it does not decide what the
 * rest of the content is.
 *
 * The shape walked here is the same one {@link parseUserContent} walks, so a
 * caller that shows both the prose and the reminders reads one message twice and
 * gets two consistent answers.
 *
 * @param content a message's `content`, from a live body or a history entry
 * @returns the reminders, in the order the message carries them
 */
export function collectReminderParts(content: unknown): readonly ReminderPart[] {
  if (typeof content === "string") {
    const part = readReminderPart(content);

    return part === null || parseRecallReminder(part.text) !== null ? [] : [part];
  }

  if (!Array.isArray(content)) {
    return [];
  }

  const parts: ReminderPart[] = [];

  for (const entry of content) {
    if (typeof entry !== "object" || entry === null) {
      continue;
    }

    const record = entry as { readonly type?: unknown; readonly text?: unknown };

    if (record.type !== "text" || typeof record.text !== "string") {
      continue;
    }

    const part = readReminderPart(record.text);

    if (part !== null && parseRecallReminder(part.text) === null) {
      parts.push(part);
    }
  }

  return parts;
}
