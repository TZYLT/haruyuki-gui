/**
 * The line that says a topic ended and names it.
 *
 * The engine indexes a conversation into topic blocks, and a reader moving down
 * the page needs one visible mark where one block ends and the next begins: the
 * name of the block that just ended. This component draws that mark and nothing
 * else, because everything about *where* it goes is decided before it is
 * mounted: the placement rule lives with the grouping that owns the page's
 * blocks, and it hands this component a title and nothing else.
 *
 * Three decisions shape the implementation rather than the copy:
 *
 * - **It is a reading beat, not a control.** The divider has no button, no click
 *   handler and no `tabIndex`. A reader cannot open, close or jump from it,
 *   because none of those actions is built; an affordance here would invite a
 *   press that does nothing, which is worse than a plain line. It is also why
 *   nothing is focusable inside it: a tab stop that goes nowhere is a dead end
 *   in the keyboard order.
 * - **The label is drawn as text, not as an ARIA `separator`.** A theme break
 *   would suggest `role="separator"`, but that role does not take its accessible
 *   name from its own contents, so the topic name -- which is the whole point of
 *   the mark -- would drop out of the accessible name and survive only as
 *   unlabelled content. A `<p>` keeps the sentence in the reading order where a
 *   reader meets it, which is the same choice the queued line makes next door.
 * - **It does not decide whether a title is worth drawing.** A blank title
 *   reaching this component renders as a blank label; refusing it here would be
 *   a second copy of the placement rule, and the two copies would drift the
 *   first time the engine's data changed shape. Placement owns that decision,
 *   this component owns the drawing of whatever it was handed.
 *
 * The title is interpolated into the catalogue's sentence rather than
 * concatenated here, so a language that puts the name first or drops the colon
 * can do so without this file changing.
 */

import type { ReactElement } from "react";

import { useT } from "../../i18n/index.js";

import { ensureTopicStyles } from "./styles.js";

/** Props of {@link TopicDivider}. */
export interface TopicDividerProps {
  /**
   * The name the engine gave the topic that ends at this point in the page.
   *
   * Passed through unchanged: trimming, skipping blank values and choosing where
   * the divider goes are the placement rule's business, so this component can be
   * drawn in a test with any string at all.
   */
  readonly title: string;
}

/**
 * Render one topic divider.
 *
 * @param props the name the engine gave the topic that ends here
 * @returns the divider line
 */
export function TopicDivider({ title }: TopicDividerProps): ReactElement {
  ensureTopicStyles();

  const t = useT();

  return (
    <p className="hz-topic-divider" data-testid="topic-divider">
      {t("component.message.topicDividerTitle", { title })}
    </p>
  );
}

/** Props of {@link TopicCurrent}. */
export interface TopicCurrentProps {
  /**
   * The name the engine gave the topic that begins where this turn begins.
   *
   * Passed through unchanged, for the same reason {@link TopicDivider} does:
   * which titles are worth drawing is the placement rule's decision.
   */
  readonly title: string;
}

/**
 * Draw the topic that has begun and has not been closed.
 *
 * Why this is not a divider
 *   A divider says a topic ended: the engine has indexed a following block, and
 *   the line sits above the turn that begins it. A topic a reader has just marked
 *   has no following block -- the conversation has produced nothing since -- so
 *   drawing a divider for it would claim an end that has not happened, and drawing
 *   nothing at all (what the page did before) hid a write the engine had accepted.
 *   This mark says only what is true: the topic is current, and where it begins.
 *
 * Why the copy carries no past tense
 *   "Current topic" describes an opening, not a closing. Any wording about
 *   finishing would be a claim about a boundary the engine has not placed.
 *
 * @param props the name the engine gave the topic that begins here
 * @returns the current-topic line
 */
export function TopicCurrent({ title }: TopicCurrentProps): ReactElement {
  ensureTopicStyles();

  const t = useT();

  return (
    <p className="hz-topic-current" data-testid="topic-current" data-topic-state="open">
      {t("component.message.topicCurrentTitle", { title })}
    </p>
  );
}
