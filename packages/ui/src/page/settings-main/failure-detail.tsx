/**
 * The host's own reason under a failure sentence.
 *
 * Why this is a component and not part of {@link failureSentence}
 *   A phase sentence is copy the catalogue owns; the reason is a sentence the
 *   engine or the shell wrote, and the catalogue cannot translate it. Keeping
 *   them apart in one element -- the phase's sentence as the line a reader acts
 *   on, the reason as the smaller line under it -- is the only arrangement that
 *   stays honest: the reason is quoted, not translated, and a failure without one
 *   draws nothing extra instead of an empty row.
 *
 * Why it is not an alert
 *   The phase sentence already announces itself. Two alerts for one failure read
 *   the same rejection twice, which is worse than one announcement followed by a
 *   quieter detail a screen reader reaches in reading order.
 *
 * The reason is whatever the layer that received it left there: core redacts a
 * credential before a failure leaves it, so this component prints text it did not
 * compose and must not resolve. It never renders a secret because nothing that
 * reaches it may carry one.
 */

import type { ReactElement } from "react";

import { useT } from "../../i18n/index.js";
import type { Translator } from "../../i18n/index.js";

import type { SettingsFailure } from "./contract.js";
import { failureDetailOf } from "./failure-copy.js";

/** Props of {@link FailureDetail}. */
export interface FailureDetailProps {
  /** The failure whose reason should be shown. */
  readonly failure: SettingsFailure;
}

/**
 * The framed reason as one string, for a caller that has no slot for an element.
 *
 * `ErrorState` takes its secondary text as a string, so the same sentence
 * {@link FailureDetail} draws has to be composable without a component. Both
 * paths resolve the same key, so the two surfaces cannot drift into two wordings
 * for one engine reason.
 *
 * @param failure the failure whose reason should be framed
 * @param t the translator of the running locale
 * @returns the framed sentence, or `null` when the failure carried no reason
 */
export function failureDetailText(failure: SettingsFailure, t: Translator): string | null {
  const detail = failureDetailOf(failure);

  return detail === null ? null : t("page.settings.failure.detail", { detail });
}

/**
 * The same sentence as a spreadable prop, for `ErrorState`'s optional slot.
 *
 * The shell compiles with `exactOptionalPropertyTypes`, so a caller may not pass
 * `detail: undefined` for an absent reason: the property has to be absent. One
 * helper keeps that rule in one place instead of a conditional spread at every
 * error state.
 *
 * @param failure the failure whose reason should be framed
 * @param t the translator of the running locale
 * @returns `{}` when there is no reason, or `{ detail }` when there is
 */
export function failureDetailProps(
  failure: SettingsFailure,
  t: Translator,
): { readonly detail?: string } {
  const text = failureDetailText(failure, t);

  return text === null ? {} : { detail: text };
}

/**
 * The reason line, or nothing when the failure carried no reason.
 *
 * @param props the failure to quote
 * @returns the line, or `null`
 */
export function FailureDetail({ failure }: FailureDetailProps): ReactElement | null {
  const t = useT();
  const detail = failureDetailOf(failure);

  if (detail === null) return null;

  return (
    <p
      className="hz-settings-main__failure-detail"
      data-testid="settings-main-failure-detail"
      // The reason is a multi-line engine report as often as a sentence: a git
      // failure carries its command and its stderr on separate lines. Preserving
      // the newlines keeps that readable instead of running it together.
    >
      {t("page.settings.failure.detail", { detail })}
    </p>
  );
}
