/**
 * The dream page's shared drawing parts: failure sentences, labels and blocks.
 *
 * These pieces are not a section. They are the one place the page turns a host
 * failure into the sentences a reader sees, and they are shared by the four
 * sections because a failure drawn three different ways would be three answers to
 * "what happened". Keeping them here is also what lets the sections live in their
 * own modules without a second copy of the failure vocabulary.
 */

import type { ReactElement, ReactNode } from "react";

import { ErrorState } from "../../components/index.js";
import {
  DREAM_NOTE_MAX_CHARS,
  DREAM_NOTE_QUEUE_LIMIT,
  DREAM_RUN_BUDGET_MAX_TOKENS,
  type DreamFailureKind,
  type DreamFailureView,
  type DreamInstantFormatter,
} from "./contract.js";
import type { DreamCopyKey, DreamTranslate } from "./copy.js";
import type { DreamDraftRefusal } from "./state.js";

/** Which message key names each failure kind. */
export const FAILURE_KEY: Readonly<Record<DreamFailureKind, DreamCopyKey>> = {
  refused: "failure.refused",
  transport: "failure.transport",
  permission: "failure.permission",
  engine: "failure.engine",
  invalid: "failure.invalid",
  malformed: "failure.malformed",
};

/** Which message key names each draft refusal. */
export const REFUSAL_KEY: Readonly<Record<DreamDraftRefusal, DreamCopyKey>> = {
  "budget-not-positive": "validation.budget",
  "budget-too-large": "validation.budgetTooLarge",
  "note-empty": "validation.noteEmpty",
  "note-too-long": "validation.noteTooLong",
  "queue-full": "validation.queueFull",
};

/**
 * The default instant presentation.
 *
 * Deliberately locale-neutral: a page that formatted with the ambient locale
 * would make its own rendering depend on the machine, and a timestamp here is a
 * diagnostic fact rather than a sentence. A host that wants local time injects
 * {@link DreamInstantFormatter}. An unparseable reading is drawn verbatim, not as
 * "Invalid Date", because the string is still the engine's answer.
 *
 * @param instant milliseconds since the epoch, or an ISO string from a reading
 * @returns the formatted instant
 */
export function defaultFormatInstant(instant: number | string): string {
  const date = new Date(instant);

  if (Number.isNaN(date.getTime())) return String(instant);

  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

/**
 * Resolve a draft refusal into the sentence that explains it.
 *
 * @param copy the page's translator
 * @param reason why the draft was refused
 * @returns the sentence shown beside the control
 */
export function refusalSentence(copy: DreamTranslate, reason: DreamDraftRefusal): string {
  switch (reason) {
    case "note-too-long":
      return copy("validation.noteTooLong", { limit: DREAM_NOTE_MAX_CHARS });
    case "queue-full":
      return copy("validation.queueFull", { limit: DREAM_NOTE_QUEUE_LIMIT });
    case "budget-too-large":
      return copy("validation.budgetTooLarge", { limit: DREAM_RUN_BUDGET_MAX_TOKENS });
    default:
      return copy(REFUSAL_KEY[reason]);
  }
}

/**
 * The failure's own sentences: its headline, the host's message, the engine's words.
 *
 * @param copy the page's translator
 * @param failure the failure to describe
 * @returns the lines, headline first
 */
export function failureLines(copy: DreamTranslate, failure: DreamFailureView): string[] {
  const lines = [copy(FAILURE_KEY[failure.kind])];

  if (failure.message.trim() !== "") lines.push(failure.message);

  if (failure.engineText !== null && failure.engineText !== failure.message) {
    lines.push(failure.engineText);
  }

  return lines;
}

/**
 * The detail sentence for an {@link ErrorState}, or `undefined` when the headline
 * already says everything.
 *
 * @param copy the page's translator
 * @param failure the failure to describe
 * @returns the remaining sentences joined, or `undefined`
 */
function failureDetail(copy: DreamTranslate, failure: DreamFailureView): string | undefined {
  const detail = failureLines(copy, failure).slice(1).join("\n");

  return detail === "" ? undefined : detail;
}

/** One label/value pair in a reading's table. */
export function Row({
  label,
  value,
}: {
  readonly label: string;
  readonly value: ReactNode;
}): ReactElement {
  return (
    <>
      <p className="hz-dream__row-label">{label}</p>
      <p className="hz-dream__row-value">{value}</p>
    </>
  );
}

/** A block of sentences under a title; the engine's text stays verbatim. */
export function Notice({
  tone,
  title,
  detail,
  testId,
}: {
  readonly tone: "success" | "warning" | "danger";
  readonly title: string;
  readonly detail?: readonly string[];
  readonly testId: string;
}): ReactElement {
  return (
    <div
      className="hz-dream__notice"
      data-tone={tone}
      role={tone === "danger" ? "alert" : "status"}
      data-testid={testId}
    >
      <p className="hz-dream__notice-title">{title}</p>
      {detail?.map((line, index) => (
        // The same sentence may repeat across failures; the index keeps the pair unique.
        <p className="hz-dream__detail" key={`${index}:${line}`}>
          {line}
        </p>
      ))}
    </div>
  );
}

/**
 * Draw a reading's failure with only the sentences that exist.
 *
 * `ErrorState`'s `detail` is optional, which under `exactOptionalPropertyTypes`
 * means "string when present", not "string or undefined". Passing an explicit
 * `undefined` is therefore a type error in a shell that compiles with that flag
 * (the desktop renderer does) even though it is a no-op at runtime. Spreading the
 * property only when a detail sentence exists keeps both contracts true and the
 * rendered element identical: `ErrorState` draws its description paragraph only
 * for a string, so no empty paragraph appears either way.
 *
 * @param props the failure, wording and retry verb
 * @returns the error block
 */
export function ReadingError({
  failure,
  copy,
  onRetry,
}: {
  readonly failure: DreamFailureView;
  readonly copy: DreamTranslate;
  readonly onRetry: () => void;
}): ReactElement {
  const detail = failureDetail(copy, failure);

  return (
    <ErrorState
      title={copy(FAILURE_KEY[failure.kind])}
      {...(detail === undefined ? {} : { detail })}
      onRetry={onRetry}
    />
  );
}
