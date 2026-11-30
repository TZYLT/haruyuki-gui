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
 * Over a hundred percent is a real state -- the engine's figure is not clamped --
 * and it is shown as such: the fill stops at the end of the track while the
 * accessible value keeps the true figure, and the danger slot marks the
 * overflow.
 */

import type { CSSProperties, ReactElement } from "react";

import { installTokens } from "../tokens/index.js";
import type { BaseProps } from "./types.js";

/** Marks the style element these rules live in, so injection stays idempotent. */
export const USAGE_BAR_STYLE_ELEMENT_ID = "haruyuki-ui-usage-bar";

/**
 * The strip's rules.
 *
 * The class prefix is not `ui-`: these rules are injected from this module into
 * their own style element, not added to the shared component sheet, so the
 * class-coverage gate -- which reads that one sheet -- must not be asked to
 * find them there.
 *
 * Every value is a token and no token carries a fallback, for the reason the
 * component sheet gives: a fallback turns "the theme is missing this slot" into
 * "it renders roughly right", which is the case nobody looks at.
 */
export const USAGE_BAR_CSS = `
.hz-usage-bar {
  display: flex;
  align-items: center;
  box-sizing: border-box;
  width: 100%;
  min-width: var(--ui-space-0);
}

.hz-usage-bar__track {
  position: relative;
  flex: 1 1 auto;
  box-sizing: border-box;
  height: var(--ui-space-5);
  overflow: hidden;
  border: 1px solid var(--ui-color-neutral-3);
  border-radius: var(--ui-radius-2);
  background-color: var(--ui-color-surface-2);
}

/* No ceiling: the track is drawn dashed so it cannot be read as "zero percent".
   A solid empty track is what a filled-to-nothing ratio looks like, and those
   two states mean different things. */
.hz-usage-bar[data-known="false"] .hz-usage-bar__track {
  border-style: dashed;
}

.hz-usage-bar__fill {
  box-sizing: border-box;
  height: 100%;
  border-radius: inherit;
  background-color: var(--ui-color-accent-1);
  transition: width var(--ui-motion-duration-2) var(--ui-motion-easing-1);
}

.hz-usage-bar[data-overflow="true"] .hz-usage-bar__fill {
  background-color: var(--ui-color-danger-1);
}
`;

/**
 * Install the token sheet and this component's sheet, once each.
 *
 * @param doc target document, defaults to the ambient one
 * @returns the style element holding the strip's rules
 */
export function ensureUsageBarStyles(doc?: Document): HTMLStyleElement {
  const target = doc ?? globalThis.document;

  if (target === undefined) {
    throw new Error("ensureUsageBarStyles needs a Document; none was passed and none is ambient");
  }

  installTokens(target);

  const existing = target.getElementById(USAGE_BAR_STYLE_ELEMENT_ID);

  if (existing !== null) {
    return existing as HTMLStyleElement;
  }

  const style = target.createElement("style");
  style.id = USAGE_BAR_STYLE_ELEMENT_ID;
  style.textContent = USAGE_BAR_CSS;
  target.head.appendChild(style);

  return style;
}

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

/** @param value a percentage @returns it as text, with at most one decimal */
function percentText(value: number): string {
  return `${Math.round(value * 10) / 10}%`;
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
  ensureUsageBarStyles();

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
  const classes = className === undefined ? "hz-usage-bar" : `hz-usage-bar ${className}`;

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
      <div className="hz-usage-bar__track">
        {known ? <div className="hz-usage-bar__fill" style={fillStyle} /> : null}
      </div>
    </div>
  );
}
