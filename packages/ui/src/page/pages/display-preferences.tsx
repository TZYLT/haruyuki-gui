/**
 * The conversation footer's display preferences: the two switches a reader takes
 * once and the blocks one of them draws.
 *
 * ## Why this module exists instead of two components in the page
 *
 * The page is at its size limit, and both rows answer one question -- "what does
 * this window draw?" -- so they are composed here rather than inline. The page
 * names one component and one prop; every future display switch lands in this
 * file rather than growing the page back past the limit.
 *
 * ## Why the rows are not gated on each other
 *
 * The reminder switch has to exist even when there is nothing to draw, because its
 * default is off and it is the only way back. The formula switch is the other half
 * of the same panel and follows the same rule: an absent reading draws no control,
 * and a present one draws it whether or not any block exists.
 *
 * ## Why the rows are composed rather than merged
 *
 * They belong to different stores with different defaults and different failure
 * sentences. Merging them into one row would make one refusal look like both, and
 * one provider's absence suppress the other's switch.
 */

import type { ReactElement } from "react";

import { RenderMathPreference, useRenderMathPreference } from "../render-math.js";

import { ConversationReminderSurface, type ConversationReminder } from "./system-reminder.js";

/** Props of {@link ConversationDisplayPreferences}. */
export interface ConversationDisplayPreferencesProps {
  /**
   * The reminders the newest turn carried, or `undefined` when the host read the
   * reminder preference as off or that turn carried none.
   *
   * Optional-and-undefined rather than merely optional, so the page can forward
   * its own optional prop unchanged: the two readings answer different questions
   * here, and the panel draws no block for either.
   */
  readonly reminders?: readonly ConversationReminder[] | undefined;
}

/**
 * The footer's display preferences, in the order the reader meets them.
 *
 * @param props the newest turn's reminders, when the host read any
 * @returns the reminder surface and the formula switch
 */
export function ConversationDisplayPreferences({
  reminders,
}: ConversationDisplayPreferencesProps): ReactElement {
  return (
    <>
      <ConversationReminderSurface {...(reminders === undefined ? {} : { reminders })} />
      <RenderMathPreference reading={useRenderMathPreference()} />
    </>
  );
}
