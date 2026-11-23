/**
 * What a tool call achieved, on two axes rather than one.
 *
 * The block already carries an execution state (`ToolCallBlock.status`), and the
 * card draws it. That single axis is not enough to describe a result: a command
 * that ran to completion and exited `2` and a tool whose own code threw both
 * arrive as `error`, yet a reader needs to tell them apart at a glance. This
 * module derives the second axis -- what the result *content* says -- without
 * touching the block and without asking the network, the clock or the DOM.
 *
 * The rule that shapes every type here is **absence is a value**. The engine
 * writes a non-zero exit code into the return *text*, never as a field, and the
 * wire carries no duration at all. A classifier that answered `0` for a missing
 * exit code, or `0 ms` for a missing duration, would be inventing evidence the
 * card would then show as fact. So every measurement is a {@link Measured}: it
 * either has a value, or it says `present: false` and why. A caller cannot read
 * `.value` into a number without first handling the absence.
 *
 * The wire facts this module relies on are the ones the recorded returns show: a
 * `tool_return_message` entry has `status`, `tool_call_id`, `tool_return` (free
 * text) and sometimes `stdout` / `stderr` / `error` / `output` / `return_value`.
 * There is no numeric exit-code field and no `duration_ms`.
 *
 * Everything here is pure and total: no clock, no I/O, no throw, and an
 * unrecognised tool name degrades to a generic label instead of failing.
 */

import type { ToolCallBlock, ToolStatus } from "@haruyuki/protocol";

/**
 * The reading of a terminal result's content.
 *
 * `failed` covers the three ways the tool itself did not run to a usable answer:
 * it errored, it was interrupted, or it was refused. They share an outcome
 * because a caller draws them the same way; {@link FailureReason} keeps them
 * distinguishable for a caller that wants a specific sentence.
 */
export type OutcomeKind = "ok" | "non-zero" | "content-error" | "failed";

/**
 * Why a measurement has no value.
 *
 * - `absent` -- the payload was read and does not contain it;
 * - `not-reported` -- the wire has no such field at all, so no payload could
 *   ever contain it (a duration, today);
 * - `not-terminal` -- the call has not finished, so no result exists yet.
 */
export type AbsenceReason = "absent" | "not-reported" | "not-terminal";

/** A measurement that was read from the payload. */
export type Present<T> = { readonly present: true; readonly value: T };

/** A measurement that is not there, with the reason it is not. */
export type Absent = {
  readonly present: false;
  readonly value: null;
  readonly reason: AbsenceReason;
};

/**
 * A measurement that may be missing.
 *
 * Reading `.value` on the absent arm yields `null`, never `0`, so a consumer
 * that forgets to narrow still cannot render a fabricated number as one.
 */
export type Measured<T> = Present<T> | Absent;

/** Why the tool itself did not produce a usable result. */
export type FailureReason = "interrupted" | "refused" | "incomplete" | "tool-error";

/** Fields every outcome carries, whatever it concluded. */
interface OutcomeBase {
  /** The execution state, passed straight through from the block. */
  readonly executionState: ToolStatus;
  /** The block's tool name, or `null` when it named none. */
  readonly toolName: string | null;
  /** The exit code the return text stated, or the reason it stated none. */
  readonly exitCode: Measured<number>;
  /** The duration, if the wire ever carried one; today it never does. */
  readonly duration: Measured<number>;
  /** A one-line, length-bounded label for the collapsed card. */
  readonly summary: string;
}

/** A still-running call: never collapsible, because it has no result to show. */
export type PendingOutcome = OutcomeBase & {
  readonly kind: "pending";
  readonly state: "awaiting_approval" | "running";
  readonly collapsible: false;
};

/** A terminal outcome: the card may collapse it. */
export type TerminalOutcome = OutcomeBase &
  (
    | { readonly kind: "ok"; readonly collapsible: true }
    | {
        readonly kind: "non-zero";
        readonly collapsible: true;
        /** A non-zero outcome exists only because this code was read. */
        readonly exitCode: Present<number>;
      }
    | { readonly kind: "content-error"; readonly collapsible: true; readonly signal: string }
    | { readonly kind: "failed"; readonly collapsible: true; readonly reason: FailureReason }
  );

/** The discriminated answer to "did this call succeed, and how did it fail?". */
export type ToolOutcome = PendingOutcome | TerminalOutcome;

/**
 * Text lines that state a process's exit status.
 *
 * The engine writes the code on a line of its own, in one of two shapes: a
 * foreground failure starts with `Exit code: N`, and a finished background task
 * appends `[exit code: N]` to its output file. Anchoring to a whole line is what
 * keeps a command's own output -- `git log` quoting a fix that mentions an exit
 * code -- from being read as the command's own status.
 */
const EXIT_CODE_LINE = /^[ \t]*(?:\[exit code|exit code):[ \t]*(-?\d+)[ \t]*\]?[ \t]*$/gim;

/**
 * Text the engine uses when a call was stopped or refused rather than run.
 *
 * These are literal sentences the tool implementations emit, not guesses: the
 * interrupt marker is the constant a cancelled tool returns, and the refusal
 * phrase is the one the permission scope writes. A near-miss does not match, so
 * a file that merely contains the word "interrupted" is not misread.
 */
const INTERRUPTED_LINE = /^[ \t]*interrupted by user[ \t]*$/im;
const REFUSED_LINE = /\b(?:is |was )?denied by permission rules\b/i;

/**
 * Text that indicates a completed tool reporting a problem in its content.
 *
 * A tool can return `success` and still say the edit did not apply, because the
 * tool ran fine and the *world* disagreed. These are the sentences the edit and
 * read tools emit for exactly that case; they are evidence, not heuristics about
 * the word "error".
 */
const CONTENT_ERROR_SIGNALS: readonly string[] = [
  "string to replace not found in file",
  "file does not exist. attempted path:",
];

/** Longest summary the collapsed row may receive, ellipsis included. */
const SUMMARY_LIMIT = 96;

/** Separates a tool name from what it did, in a summary. */
const SUMMARY_SEPARATOR = " \u00b7 ";

/** A label used when the block named no tool. */
const UNKNOWN_TOOL_LABEL = "tool";

/**
 * Read a result payload as text.
 *
 * The payload is whatever the fold kept: a plain string, a record of diagnostic
 * fields, or an array of content parts. Only strings are collected; an image
 * part contributes nothing, because a classifier has no way to read it and this
 * module must not guess at what it says.
 *
 * @param result the block's result value
 * @returns the text the payload carries, joined by newlines
 */
function textOfResult(result: unknown): string {
  const parts: string[] = [];

  const collect = (value: unknown): void => {
    if (typeof value === "string") {
      parts.push(value);
      return;
    }

    if (Array.isArray(value)) {
      for (const item of value) collect(item);
      return;
    }

    if (typeof value === "object" && value !== null) {
      const record = value as Record<string, unknown>;

      // `text` is here for a content part (`{type: "text", text}`); the rest are
      // the payload keys an engine result may use when it sends no
      // `tool_return`. Reading whichever are present keeps one shape from
      // hiding the evidence another shape would have shown.
      for (const key of [
        "tool_return",
        "text",
        "stdout",
        "stderr",
        "error",
        "output",
        "return_value",
      ]) {
        if (key in record) collect(record[key]);
      }
    }
  };

  collect(result);

  return parts.join("\n");
}

/**
 * Parse the exit code a return text states.
 *
 * Takes the last match, because the engine appends a background task's closing
 * marker after the output that precedes it; the newest statement wins. A text
 * with no such line yields `absent` -- never `0`.
 *
 * @param text the return text
 * @returns the code, or the reason none was stated
 */
export function parseExitCode(text: string): Measured<number> {
  let found: number | null = null;

  for (const match of text.matchAll(EXIT_CODE_LINE)) {
    // The pattern always captures the digits when it matches, so the default is
    // unreachable; it exists because an indexed capture is optional to the type
    // system, and a default states that without an assertion.
    const [, raw = ""] = match;

    found = Number.parseInt(raw, 10);
  }

  return found === null
    ? { present: false, value: null, reason: "absent" }
    : { present: true, value: found };
}

/**
 * Build the one-line label the collapsed row shows.
 *
 * Collapses whitespace first so a command that dumped four hundred lines cannot
 * become a four-hundred-line title, then truncates on a character boundary with
 * an ellipsis. The result never contains a line break.
 *
 * @param name the tool name, if any
 * @param detail what the outcome concluded
 * @returns a bounded, single-line summary
 */
function summarise(name: string | null, detail: string): string {
  const label = name === null || name.trim().length === 0 ? UNKNOWN_TOOL_LABEL : name.trim();
  const flattened = `${label}${SUMMARY_SEPARATOR}${detail}`.replace(/\s+/g, " ").trim();

  return flattened.length <= SUMMARY_LIMIT
    ? flattened
    : `${flattened.slice(0, SUMMARY_LIMIT - 1).trimEnd()}\u2026`;
}

/**
 * The duration measurement.
 *
 * A function rather than a constant so the source of the absence is stated once
 * and every outcome gets its own value. No field on the wire carries a
 * duration, so this is `not-reported` and not `0`.
 *
 * @returns the absent duration
 */
function missingDuration(): Measured<number> {
  return { present: false, value: null, reason: "not-reported" };
}

/**
 * The exit-code measurement for a call that has not produced a result.
 *
 * @returns the absent exit code, blamed on the call still being open
 */
function unstartedExitCode(): Measured<number> {
  return { present: false, value: null, reason: "not-terminal" };
}

/**
 * Classify one tool call.
 *
 * A still-running or awaiting-approval call has no result, so it is `pending`
 * and not collapsible: a card must not fold away a call the user is waiting on.
 * A completed call is classified from its state and its text, in this order:
 *
 * 1. an interrupt or refusal sentence means the tool never produced a result;
 * 2. a stated non-zero exit code means the command ran and failed -- this covers
 *    the engine's own `error` status, which is what a failing command reports;
 * 3. otherwise a tool that reported an error in its content is `content-error`;
 * 4. otherwise a successful state is `ok`, and any other state is `failed`.
 *
 * An unrecognised state cannot be described, so the classifier is total over
 * `ToolStatus` by construction and never invents one.
 *
 * @param block the tool call to classify
 * @returns the discriminated outcome
 */
export function classifyToolCall(block: ToolCallBlock): ToolOutcome {
  const toolName = typeof block.name === "string" && block.name.length > 0 ? block.name : null;
  const status = block.status;
  const duration = missingDuration();

  if (status === "awaiting_approval" || status === "running") {
    return {
      kind: "pending",
      collapsible: false,
      executionState: status,
      state: status,
      toolName,
      exitCode: unstartedExitCode(),
      duration,
      summary: summarise(toolName, "running"),
    };
  }

  const text = textOfResult(block.result);
  const exitCode = parseExitCode(text);

  if (INTERRUPTED_LINE.test(text)) {
    return {
      kind: "failed",
      collapsible: true,
      executionState: status,
      toolName,
      exitCode,
      duration,
      summary: summarise(toolName, "interrupted"),
      reason: "interrupted",
    };
  }

  if (REFUSED_LINE.test(text)) {
    return {
      kind: "failed",
      collapsible: true,
      executionState: status,
      toolName,
      exitCode,
      duration,
      summary: summarise(toolName, "refused"),
      reason: "refused",
    };
  }

  if (exitCode.present && exitCode.value !== 0) {
    return {
      kind: "non-zero",
      collapsible: true,
      executionState: status,
      toolName,
      exitCode,
      duration,
      summary: summarise(toolName, `exit ${String(exitCode.value)}`),
    };
  }

  if (status === "incomplete") {
    return {
      kind: "failed",
      collapsible: true,
      executionState: status,
      toolName,
      exitCode,
      duration,
      summary: summarise(toolName, "incomplete"),
      reason: "incomplete",
    };
  }

  if (status === "success") {
    const lowered = text.toLowerCase();
    const signal = CONTENT_ERROR_SIGNALS.find((candidate) => lowered.includes(candidate));

    if (signal !== undefined) {
      return {
        kind: "content-error",
        collapsible: true,
        executionState: status,
        toolName,
        exitCode,
        duration,
        summary: summarise(toolName, "content error"),
        signal,
      };
    }

    return {
      kind: "ok",
      collapsible: true,
      executionState: status,
      toolName,
      exitCode,
      duration,
      summary: summarise(toolName, "ok"),
    };
  }

  return {
    kind: "failed",
    collapsible: true,
    executionState: status,
    toolName,
    exitCode,
    duration,
    summary: summarise(toolName, "failed"),
    reason: "tool-error",
  };
}
