/**
 * The local feedback report: what a reader gets when they ask for one.
 *
 * ## Why this is a local file and not a submission
 *
 * The engine's own feedback path stopped sending anything when the cloud backend
 * went away: it validates the same fields, then appends them to a file under the
 * engine home and tells the reader where that file is. This module keeps that
 * shape for the desktop shell. A report is written to a folder the reader can
 * open, it is never sent anywhere, and the receipt names the exact path so the
 * reader can attach it to an issue themselves if they want it seen.
 *
 * ## What it may contain
 *
 * Only what the shell already records for its own diagnostics: the daily shell
 * log (the renderer's breadcrumbs arrive there through the same sink), a compact
 * list of crash records, and the app, engine and platform facts the diagnostics
 * surface already states. It never reads a conversation: no transcript, no
 * message text, no prompt and no model answer can appear, because nothing here is
 * handed one.
 *
 * ## Why masking is in this module
 *
 * The report is meant to be shown to somebody else, so every string that goes
 * into it is treated as hostile until it has been masked. Credential-shaped
 * values and absolute filesystem paths are replaced with stable markers, using
 * the credential shapes the engine client fence already defines, so the report
 * and a diagnostic record cannot drift apart about what a credential looks like.
 * A key that names a secret (`runToken`, `api_key`, `password`) loses its value
 * even when the value has no recognizable shape, and a line that does not look
 * like a secret keeps its text -- a redactor that blanks `tokenizer` hides the
 * evidence while looking thorough.
 *
 * Pure and total: a plain string in, a plain string out. The clock, the log
 * directory and the crash records are the caller's, so this module has no file
 * system, no Electron and no environment of its own.
 */

import {
  PATH_PLACEHOLDER,
  TOKEN_PLACEHOLDER,
  redactDiagnosticText,
} from "../engine/client/diagnostics.js";

/** What a stripped credential becomes. Stable, so the receipt can explain it. */
export const FEEDBACK_REDACTED = "[redacted]";

/**
 * What a masked absolute path becomes.
 *
 * A path keeps its own marker rather than sharing the credential one: the two
 * say different things to a reader, and the engine client fence already spells
 * the path one.
 */
export const FEEDBACK_PATH_PLACEHOLDER = PATH_PLACEHOLDER;

/** The folder name, under the app's data directory, the reports are written to. */
export const FEEDBACK_FOLDER_NAME = "feedback";

/** The one sentence the receipt and the report use for the masking rule. */
export const FEEDBACK_PRIVACY_NOTE =
  "Masked: credentials and absolute filesystem paths. Never included: transcript text, message text, prompts or model answers. Nothing in this report was sent anywhere.";

/** How many log records one report may carry. */
export const FEEDBACK_MAX_LOG_RECORDS = 200;

/** How many crash records one report may list. */
export const FEEDBACK_MAX_CRASH_RECORDS = 10;

/** The byte budget of the log section. Older records past it are counted, not kept. */
export const FEEDBACK_MAX_LOG_BYTES = 96 * 1024;

/**
 * The byte ceiling of one line.
 *
 * A single record can carry a stack or a serialised payload far larger than the
 * whole budget; without a ceiling one such record would either push every other
 * record out or make the report unbounded. The line is cut with a marker, so a
 * reader sees that the record continued.
 */
export const FEEDBACK_MAX_LINE_BYTES = 4096;

/** What a cut line ends with. */
export const FEEDBACK_TRUNCATED_MARKER = " [truncated]";

/** One encoder for the module; `TextEncoder` is stateless, so sharing is safe. */
const UTF8 = new TextEncoder();

/** The words that name a secret when they are one whole word of a key. */
const SECRET_WORDS = new Set([
  "token",
  "tokens",
  "secret",
  "secrets",
  "password",
  "passwords",
  "authorization",
  "apikey",
  "cookie",
  "credential",
  "credentials",
]);

/**
 * Split a key into lower-case words, including camelCase boundaries.
 *
 * `runToken` becomes `run`, `token`; `api_key` becomes `api`, `key`;
 * `tokenizer` stays one word and therefore does not match. This is the whole
 * defence against over-redaction.
 *
 * @param key the key as it was written
 * @returns its lower-case words, without empties
 */
function keyWords(key: string): string[] {
  return key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .map((word) => word.toLowerCase())
    .filter((word) => word !== "");
}

/**
 * Whether a structured key names a secret.
 *
 * `tokens_per_second` is a rate metric rather than a credential: blanking it
 * would destroy the measurement the report exists to keep.
 *
 * @param key one key from a JSON document or a command line
 * @returns whether its value must be replaced
 */
export function isFeedbackSecretKey(key: string): boolean {
  const words = keyWords(key);

  if (words.length === 0) return false;
  if (words.includes("per") && words.includes("second")) return false;

  if (SECRET_WORDS.has(words.join(""))) return true;

  return words.some((word) => SECRET_WORDS.has(word));
}

/**
 * Replace the values of secret-named keys in a JSON-shaped document.
 *
 * `"runToken": "abc"` becomes `"runToken": "[redacted]"`. The label and the
 * quotes stay, so the line is still parseable and a reader still knows a token
 * was there.
 *
 * @param text already credential- and path-masked text
 * @returns the same text with secret-named JSON values replaced
 */
function maskJsonSecretValues(text: string): string {
  return text.replace(
    /"([^"\\\r\n]+)"(\s*:\s*)"([^"\\\r\n]*)"/g,
    (match: string, key: string, separator: string, value: string): string =>
      isFeedbackSecretKey(key) && value !== FEEDBACK_REDACTED
        ? `"${key}"${separator}"${FEEDBACK_REDACTED}"`
        : match,
  );
}

/**
 * Replace the values of secret-named assignments outside JSON.
 *
 * `--runToken=abc` and `api_key=abc` keep the flag or the name and lose the
 * value; the value ends at whitespace, a quote or one of the usual separators.
 *
 * @param text already masked text
 * @returns the same text with assigned secret values replaced
 */
function maskAssignments(text: string): string {
  return text.replace(
    /(\b[A-Za-z0-9_.-]+[ \t]*=[ \t]*)([^\s&"',;)\]}>]+)/g,
    (match: string, prefix: string, value: string): string => {
      const key = prefix.slice(0, prefix.indexOf("="));

      return isFeedbackSecretKey(key) && value !== FEEDBACK_REDACTED
        ? `${prefix}${FEEDBACK_REDACTED}`
        : match;
    },
  );
}

/**
 * Mask one string for the report.
 *
 * Three passes, in this order: the engine client's fence replaces
 * credential-shaped runs and absolute paths; secret-named JSON values lose their
 * value; secret-named assignments lose theirs. The order matters only in that
 * the shape pass has to see the value while its surroundings are intact.
 *
 * The fence's credential marker is rewritten to this module's one, so a reader
 * of the report meets exactly two markers: one for a credential and one for a
 * path. Nothing else about the fence changes.
 *
 * @param text any text the shell recorded
 * @returns the same text with credentials and absolute paths masked
 */
export function maskFeedbackText(text: string): string {
  const fenced = redactDiagnosticText(text).split(TOKEN_PLACEHOLDER).join(FEEDBACK_REDACTED);

  return maskAssignments(maskJsonSecretValues(fenced));
}

/** The application facts the report states. */
export interface FeedbackAppFacts {
  readonly version: string;
  readonly electron: string;
  readonly node: string;
  readonly platform: string;
  readonly arch: string;
  readonly locale: string;
}

/** The engine facts the report states, when there is an engine to describe. */
export interface FeedbackEngineFacts {
  readonly version: string | null;
  readonly protocolVersion: string | null;
  readonly backend: string | null;
  /** The host's own word for the connection: `connected`, `not-connected`, ... */
  readonly watchdog: string;
  /** The host's degradations, or `null` when this shell cannot state them. */
  readonly degradations: readonly string[] | null;
}

/** Which pane the report was asked from. Ids only; nothing about its content. */
export interface FeedbackScope {
  readonly agentId: string;
  readonly conversationId: string;
  /** The engine home token the runtime published, as an opaque string. */
  readonly home: string;
  readonly generation: number;
}

/** One shell log record, already parsed by the caller. */
export interface FeedbackLogRecord {
  readonly time: string;
  readonly level: string;
  readonly event: string;
  readonly detail?: unknown;
}

/** One crash record, listed by its facts rather than by its contents. */
export interface FeedbackCrashRecord {
  readonly fileName: string;
  /** ISO 8601, or `null` when the record could not be timestamped. */
  readonly at: string | null;
  readonly kind: string;
  readonly code: string;
}

/** Everything the report is built from. */
export interface FeedbackReportInput {
  /** The instant the report was generated. Injected so a test can pin it. */
  readonly generatedAt: Date;
  readonly app: FeedbackAppFacts;
  readonly engine: FeedbackEngineFacts | null;
  readonly scope: FeedbackScope;
  readonly log: {
    /** Newest last, as the reader would read them. */
    readonly records: readonly FeedbackLogRecord[];
    /** How many records the caller read before its own window and budget. */
    readonly read: number;
    /** Log lines the caller could not parse as records, when it counted them. */
    readonly unreadableLines?: number;
  };
  readonly crashRecords: readonly FeedbackCrashRecord[];
}

/** What one report ended up containing, for the receipt and for a log line. */
export interface FeedbackContentSummary {
  readonly logRecords: number;
  readonly errors: number;
  readonly warnings: number;
  readonly rendererEntries: number;
  readonly crashRecords: number;
  /** Records the caller read but the report could not keep. */
  readonly omittedRecords: number;
  /** Log lines the caller could not parse. */
  readonly unreadableLines: number;
  readonly bytes: number;
}

/** One report, ready to be written: the name, the text and what it holds. */
export interface FeedbackReport {
  readonly fileName: string;
  readonly text: string;
  readonly summary: FeedbackContentSummary;
}

/**
 * The file name for one instant.
 *
 * ISO 8601 with `:` and `.` replaced, which keeps it sortable, readable and
 * legal on every filesystem the shells ship to.
 *
 * @param at the instant the report was generated
 * @returns the file name, without a directory
 */
export function feedbackReportFileName(at: Date): string {
  return `feedback-${at.toISOString().replace(/[:.]/g, "-")}.txt`;
}

/** @param text one line @returns its UTF-8 byte length */
function bytesOf(text: string): number {
  return UTF8.encode(text).byteLength;
}

/**
 * Longest prefix of `text` that fits in `limit` UTF-8 bytes.
 *
 * Iterating code points rather than slicing UTF-16 units keeps a surrogate pair
 * from being cut in half, which would put a replacement character in a report.
 *
 * @param text the line to bound
 * @param limit the byte budget, including nothing but the text
 * @returns the prefix, or the empty string when the limit is zero
 */
function cutToBytes(text: string, limit: number): string {
  if (limit <= 0) return "";

  let used = 0;
  let end = 0;

  for (const character of text) {
    const point = character.codePointAt(0) ?? 0;
    const width = point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4;

    if (used + width > limit) break;

    used += width;
    end += character.length;
  }

  return text.slice(0, end);
}

/**
 * Bound one line to {@link FEEDBACK_MAX_LINE_BYTES}, saying so when the bound bit.
 *
 * The marker is inside the budget, not on top of it: the file's own ceiling is
 * what a reader trusts, so it has to be true by construction.
 *
 * @param line one masked line
 * @returns the line, or its bounded prefix plus the marker
 */
function boundLine(line: string): string {
  if (bytesOf(line) <= FEEDBACK_MAX_LINE_BYTES) return line;

  const room = FEEDBACK_MAX_LINE_BYTES - bytesOf(FEEDBACK_TRUNCATED_MARKER);

  return `${cutToBytes(line, room)}${FEEDBACK_TRUNCATED_MARKER}`;
}

/**
 * One log record as a report line: time, level, event and the JSON detail.
 *
 * The detail is serialised before masking, so a credential hidden inside a
 * nested value is seen as text by the same rules that read a top-level one. A
 * value that cannot be serialised is stated rather than dropped silently.
 *
 * @param record one parsed record
 * @returns one masked line, without its newline
 */
export function feedbackLogLine(record: FeedbackLogRecord): string {
  let detail = "";

  if (record.detail !== undefined) {
    let serialised: string | undefined;

    try {
      serialised = JSON.stringify(record.detail);
    } catch {
      serialised = undefined;
    }

    detail = serialised === undefined ? " {unserialisable detail}" : ` ${serialised}`;
  }

  return boundLine(maskFeedbackText(`${record.time} ${record.level} ${record.event}${detail}`));
}

/**
 * Whether one record belongs in the renderer's own section.
 *
 * The renderer's breadcrumbs reach the shell log with a `renderer.` prefix; the
 * section exists so a reader can find them without scanning the whole tail.
 *
 * @param record one parsed record
 * @returns whether it is a renderer breadcrumb
 */
function isRendererRecord(record: FeedbackLogRecord): boolean {
  return record.event.startsWith("renderer.");
}

/**
 * Count one record's severity for the summary.
 *
 * @param record one parsed record
 * @param summary the counters to update
 */
function countRecord(
  record: FeedbackLogRecord,
  summary: {
    errors: number;
    warnings: number;
    rendererEntries: number;
  },
): void {
  if (record.level === "error") summary.errors += 1;
  if (record.level === "warn") summary.warnings += 1;
  if (isRendererRecord(record)) summary.rendererEntries += 1;
}

/** The header: what this file is, and what it deliberately is not. */
function headerLines(input: FeedbackReportInput): string[] {
  const app = input.app;
  const engine = input.engine;
  const scope = input.scope;
  const facts =
    engine === null
      ? []
      : [
          engine.version === null ? "version not stated" : `version ${engine.version}`,
          engine.protocolVersion === null
            ? "protocol not stated"
            : `protocol ${engine.protocolVersion}`,
          engine.backend === null ? "backend not stated" : `backend ${engine.backend}`,
          `connection ${engine.watchdog}`,
          ...(engine.degradations === null
            ? ["degradations not stated"]
            : engine.degradations.length === 0
              ? ["no degradations"]
              : [`degradations ${engine.degradations.join(", ")}`]),
        ];
  const engineLine =
    engine === null
      ? "engine: no engine facts were readable when this report was written"
      : `engine: ${facts.join(", ")}`;

  return [
    "Haruyuki GUI local feedback report",
    `generated: ${input.generatedAt.toISOString()}`,
    `app: ${app.version} (Electron ${app.electron}, Node ${app.node}, ${app.platform} ${app.arch}, locale ${app.locale})`,
    engineLine,
    `scope: agent ${scope.agentId}, conversation ${scope.conversationId}, home ${scope.home}, generation ${scope.generation}`,
  ].map((line) => maskFeedbackText(line));
}

/** The contents block, so a reader knows what they are looking at. */
function contentsLines(summary: {
  logRecords: number;
  errors: number;
  warnings: number;
  rendererEntries: number;
  crashRecords: number;
  omittedRecords: number;
  unreadableLines: number;
}): string[] {
  const log =
    summary.omittedRecords === 0
      ? `${summary.logRecords} shell log records`
      : `${summary.logRecords} shell log records (${summary.omittedRecords} records were older than the report's window, over its budget or unreadable, and are not here)`;
  const unreadable =
    summary.unreadableLines === 0
      ? []
      : [
          `- ${summary.unreadableLines} log line${summary.unreadableLines === 1 ? "" : "s"} could not be parsed as a record`,
        ];

  return [
    "What this file contains",
    `- ${log}: ${summary.errors} error, ${summary.warnings} warning, ${summary.rendererEntries} renderer breadcrumb`,
    ...unreadable,
    `- ${summary.crashRecords} crash record${summary.crashRecords === 1 ? "" : "s"} (name, time, kind and code only)`,
    "- the app, engine and platform facts above",
    "",
    "Privacy",
    `- ${FEEDBACK_PRIVACY_NOTE}`,
    "",
  ];
}

/**
 * Build one report from already-collected facts.
 *
 * The log section keeps the newest records that fit the byte budget, in the
 * order the caller supplied them. Records the budget could not keep are counted
 * in the summary rather than silently absent: a report that just stopped would
 * read like a log that ended.
 *
 * @param input the facts, the parsed log and the crash list
 * @returns the file name, the masked text and its summary
 */
export function createFeedbackReport(input: FeedbackReportInput): FeedbackReport {
  const records = input.log.records.slice(-FEEDBACK_MAX_LOG_RECORDS);
  const keptRecords: FeedbackLogRecord[] = [];
  let used = 0;
  let first = records.length;

  // Walk newest-first so the byte budget drops the oldest records, then restore
  // the chronological order the reader expects.
  for (let index = records.length - 1; index >= 0; index -= 1) {
    const record = records[index] as FeedbackLogRecord;
    const width = bytesOf(feedbackLogLine(record)) + 1;

    if (used + width > FEEDBACK_MAX_LOG_BYTES) break;

    used += width;
    first = index;
  }

  keptRecords.push(...records.slice(first));

  const counters = { errors: 0, warnings: 0, rendererEntries: 0 };
  const logLines: string[] = [];
  const rendererLines: string[] = [];

  for (const record of keptRecords) {
    const line = feedbackLogLine(record);

    logLines.push(line);
    countRecord(record, counters);
    if (isRendererRecord(record)) rendererLines.push(line);
  }

  const omitted = Math.max(0, input.log.read - keptRecords.length);
  const crashRecords = input.crashRecords.slice(0, FEEDBACK_MAX_CRASH_RECORDS);
  const summary = {
    logRecords: keptRecords.length,
    errors: counters.errors,
    warnings: counters.warnings,
    rendererEntries: counters.rendererEntries,
    crashRecords: crashRecords.length,
    omittedRecords: omitted,
    unreadableLines: Math.max(0, input.log.unreadableLines ?? 0),
  };

  const crashLines =
    crashRecords.length === 0
      ? ["- none recorded"]
      : crashRecords.map(
          (record) =>
            `- ${record.at ?? "time not recorded"} ${record.kind} ${record.code} (${record.fileName})`,
        );

  const lines = [
    ...headerLines(input),
    "",
    ...contentsLines(summary),
    `Shell log (oldest first, ${keptRecords.length} of ${input.log.read} records read)`,
    ...(logLines.length === 0 ? ["- no shell log records were readable"] : logLines),
    "",
    `Renderer diagnostics (${rendererLines.length})`,
    ...(rendererLines.length === 0 ? ["- none recorded in the kept window"] : rendererLines),
    "",
    `Crash records (${crashRecords.length})`,
    ...crashLines.map((line) => maskFeedbackText(line)),
    "",
  ];

  const text = lines.join("\n");

  return {
    fileName: feedbackReportFileName(input.generatedAt),
    text,
    summary: { ...summary, bytes: bytesOf(text) },
  };
}

/**
 * The masked-content description a receipt shows.
 *
 * One English sentence, because a maintenance receipt is machine text: the log
 * and the page then read the same words, and there is no second translation to
 * keep equal.
 *
 * @param summary what the report holds
 * @returns the description, never empty
 */
export function describeFeedbackContent(summary: FeedbackContentSummary): string {
  const log =
    summary.logRecords === 0
      ? "no shell log records"
      : `${summary.logRecords} shell log records (${summary.errors} error, ${summary.warnings} warning, ${summary.rendererEntries} renderer breadcrumb)`;
  const crashes =
    summary.crashRecords === 0
      ? "no crash records"
      : `${summary.crashRecords} crash record${summary.crashRecords === 1 ? "" : "s"}`;

  return `contents: ${log}, ${crashes}, app and engine facts; masked: credentials and absolute paths; no transcript text and no message text`;
}
