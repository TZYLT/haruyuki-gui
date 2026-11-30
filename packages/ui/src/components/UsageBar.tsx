/**
 * Usage bar.
 *
 * A horizontal strip that shows how much of a ceiling is in use. It is a
 * *measure*, not a progress control: nothing here is clickable, draggable or
 * focusable, so a keyboard user loses nothing by not reaching it and a screen
 * reader gets the figure from the labelled text beside it.
 *
 * ## Why it refuses to draw a ratio without a ceiling
 *
 * The honest failure mode of a usage strip is a fabricated denominator. A model
 * whose window nobody could read would then look "nearly full", and the reader
 * would act on a number the application invented. So `limit` is part of this
 * component's own contract rather than the caller's arithmetic: with no ceiling
 * the strip renders as an unfilled track marked `data-known="false"`, and it
 * exposes no `meter` role at all. A caller that hands over a `percentage` while
 * `limit` is `null` gets a strip that still shows nothing -- the guard is here
 * because "the caller forgot" is the bug this component exists to make
 * impossible, not an input it trusts.
 *
 * The same reasoning covers a missing numerator: with no measured `used` figure
 * there is nothing to be a share of, so the strip stays unfilled even when a
 * ceiling is known.
 *
 * ## What it deliberately does not do
 *
 * It prints no text, takes no colour decision beyond the theme's own slots and
 * knows no catalogue key: the numbers, the "upper limit unknown" sentence and
 * the source label belong to the page that composes it. That keeps one wording
 * per fact rather than one per component.
 *
 * The one thing it borrows is the page contract's `printedPercent`. The strip's
 * spoken value, the page's percentage row and the title-band chip all print the
 * same share, and a rounding rule of its own here would be a third copy of it --
 * equal today, and one edit away from disagreeing about `2.3%` versus `2.32%`.
 *
 * Its rules live in the shared component sheet (`styles.ts`) under the layer's
 * `ui-` prefix, like every other primitive here: the strip is reusable by the
 * status band and the header chip as well as the context page, so it is not a
 * page's private markup and does not carry a page's class prefix.
 *
 * Over a hundred percent is a real state -- the engine's figure is not clamped --
 * and it is shown as such: the fill stops at the end of the track while the
 * accessible value keeps the true figure, and the danger slot marks the
 * overflow.
 */

import type { CSSProperties, ReactElement } from "react";

import { printedPercent } from "../page/context/contract.js";

import { ensureStyles } from "./styles.js";
import type { BaseProps } from "./types.js";

/** The root class, named once so the derived names cannot drift from it. */
const BASE = "ui-usage-bar";

/** Props of {@link UsageBar}. */
export interface UsageBarProps extends BaseProps {
  /** The measured amount, or `null` when nothing was reported. */
  used: number | null;
  /**
   * The ceiling, or `null` when no layer supplied one.
   *
   * Part of the contract rather than the caller's arithmetic: without it the
   * strip draws no fill and claims no ratio.
   */
  limit: number | null;
  /**
   * The share of the ceiling in use, in percent.
   *
   * Ignored -- and therefore safe to pass -- when `limit` is `null`: this
   * component is where "no denominator means no percentage" is enforced.
   */
  percentage: number | null;
  /** Accessible name for the strip when it carries a ratio. */
  label: string;
}

/** @param value a percentage @returns it as text, rounded by the page's own rule */
function percentText(value: number): string {
  return `${printedPercent(value)}%`;
}

/**
 * A usage strip.
 *
 * @param props strip props
 * @returns the track, filled only when a ceiling and a share are both known
 */
export function UsageBar({
  used,
  limit,
  percentage,
  label,
  className,
  style,
  "data-testid": testId,
}: UsageBarProps): ReactElement {
  ensureStyles();

  const known =
    used !== null &&
    Number.isFinite(used) &&
    limit !== null &&
    Number.isFinite(limit) &&
    limit > 0 &&
    percentage !== null &&
    Number.isFinite(percentage);

  const share = known ? Math.max(0, percentage) : 0;
  const clamped = Math.min(100, share);
  const overflow = known && share > 100;
  const classes = className === undefined ? BASE : `${BASE} ${className}`;

  const fillStyle: CSSProperties = { width: `${clamped}%` };

  return (
    <div
      className={classes}
      style={style}
      data-known={known ? "true" : "false"}
      data-overflow={overflow ? "true" : undefined}
      data-testid={testId}
      // With no ceiling there is no ratio to announce, so the strip is
      // decorative: the page states the absolute figure and says the ceiling is
      // unknown, which is information the strip cannot carry.
      {...(known
        ? {
            role: "meter",
            "aria-label": label,
            "aria-valuemin": 0,
            "aria-valuemax": 100,
            "aria-valuenow": clamped,
            // The true figure, not the clamped one: "128%" is the honest
            // reading and the visual clamp is only what the track can draw.
            "aria-valuetext": percentText(share),
          }
        : { "aria-hidden": true })}
    >
      <div className={`${BASE}__track`}>
        {known ? <div className={`${BASE}__fill`} style={fillStyle} /> : null}
      </div>
    </div>
  );
}
