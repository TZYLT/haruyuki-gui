/**
 * The marker-title check the form runs before it asks the host to send anything.
 *
 * This is a convenience, not the authority: the host validates the request it
 * sends, and the engine validates the write it receives. What this check buys is
 * that a title the engine would refuse is refused here with a sentence beside the
 * field, without a round trip and without the reader losing what they typed.
 *
 * The rules mirror the engine's marker rules -- whitespace collapsed, a non-empty
 * title, at most {@link TOPIC_MARK_TITLE_MAX} characters -- so a marker written
 * from this form and one written by the model obey one rule. The count is over
 * the collapsed title, because that is what would be written.
 */

import { TOPIC_MARK_TITLE_MAX } from "./types.js";

/** Why a title was refused. */
export type TopicTitleProblem = "empty" | "too-long";

/** A title that passed, or the reason it did not. */
export type TopicTitleCheck =
  | { readonly ok: true; readonly title: string }
  | {
      readonly ok: false;
      readonly problem: TopicTitleProblem;
      /** Length of the collapsed title, for the sentence the form draws. */
      readonly length: number;
    };

/**
 * Collapse whitespace and trim, the way the engine normalises a marker title.
 *
 * @param value the raw field value
 * @returns the title that would be written
 */
export function collapseTopicTitle(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

/**
 * Check one raw title.
 *
 * @param value the raw field value
 * @returns the normalised title, or the problem and its length
 */
export function checkTopicMarkTitle(value: string): TopicTitleCheck {
  const title = collapseTopicTitle(value);

  if (title === "") {
    return { ok: false, problem: "empty", length: 0 };
  }

  if (title.length > TOPIC_MARK_TITLE_MAX) {
    return { ok: false, problem: "too-long", length: title.length };
  }

  return { ok: true, title };
}
