/**
 * Stacked bar: one measured total, split into the categories that make it up.
 *
 * It is the composition counterpart of `UsageBar`. That strip answers "how much
 * of a ceiling is used"; this one answers "what is the total made of", and the
 * two are drawn as two different things on purpose -- a share of a ceiling and a
 * partition of a measure are not the same claim.
 *
 * ## The denominator is the caller's measurement, never the sum of the slices
 *
 * Every slice is drawn at `value ÷ total`, and `total` is the figure the engine
 * reported, not an addition this component performs. The two are equal only when
 * the slices happen to partition the total, and the readings this bar exists for
 * do not: the three-way context estimate is a *subset* of the engine's reported
 * total, so a bar scaled to its own sum would look complete while leaving out
 * everything the estimate does not cover. With the measured total as the
 * denominator, the uncovered part simply stays empty at the end of the track,
 * which is what "the rest is not in this breakdown" looks like.
 *
 * A sum *larger* than the total is equally real -- the estimate can exceed the
 * reported figure -- and it is drawn the way `UsageBar` draws a share over 100%:
 * the track clips, `data-overflow` records it, and the caller's own legend keeps
 * the true figures.
 *
 * ## It prints nothing and decides no colour of its own
 *
 * No label, no number, no catalogue key: the caller names the figure for
 * assistive technology through `label`, and repeats each slice's value in its own
 * legend, which is what makes the strip readable without colour. The tone names
 * below are the semantic slots the sheet paints, exported so the legend beside
 * the bar draws its swatches from the same table instead of a second copy that
 * could drift into two slightly different blues.
 *
 * `neutral` exists for the legend's empty slot -- a category the report did not
 * carry -- and no tone for `danger`: a category is not an error, and painting one
 * red would invent a judgement the data never made.
 *
 * Nothing here is focusable and nothing responds to a pointer: the bar is a
 * picture of a measurement, not a progress control.
 */

import type { CSSProperties, ReactElement, ReactNode } from "react";

import { ensureStyles } from "./styles.js";
import type { BaseProps } from "./types.js";

/** The root class, named once so the derived names cannot drift from it. */
const BASE = "ui-stacked-bar";

/**
 * The tones a slice may take, in the order a composition should consume them.
 *
 * The order is the legend's, not a value judgement: the first slice gets the
 * first rung. The caller maps its own categories onto it, and the sheet paints
 * every rung from an existing semantic token.
 */
export const STACKED_BAR_TONES = ["accent", "info", "warning", "success", "neutral"] as const;

/** One paintable tone. */
export type StackedBarTone = (typeof STACKED_BAR_TONES)[number];

/** One category of the composition. */
export interface StackedBarSlice {
  /** Stable identity for React; the caller's own name for the category. */
  readonly key: string;
  /** The token family this slice is painted with. */
  readonly tone: StackedBarTone;
  /** Its figure, in the same unit as {@link StackedBarProps.total}. */
  readonly value: number;
  /** Optional native tooltip shown when hovering the slice. */
  readonly title?: string | undefined;
  /** Optional content rendered inside the slice when the bar is tall enough. */
  readonly content?: ReactNode | undefined;
}

/** Props of {@link StackedBar}. */
export interface StackedBarProps extends BaseProps {
  /** The categories, in the order the legend reads them. */
  readonly slices: readonly StackedBarSlice[];
  /**
   * The measured total every slice is a share of.
   *
   * `null` when nothing measured one: there is then no denominator, so no bar is
   * drawn at all rather than a bar against an invented whole.
   */
  readonly total: number | null;
  /**
   * The accessible summary of the whole figure.
   *
   * The caller's wording, because the caller is the only layer that knows which
   * categories it is drawing: this component knows numbers and nothing else.
   */
  readonly label: string;
}

/**
 * A usage strip split into a measured total's categories.
 *
 * @param props the slices, the measured total, and the accessible summary
 * @returns the strip, or `null` when there is no measurement to draw
 */
export function StackedBar({
  slices,
  total,
  label,
  className,
  style,
  "data-testid": testId,
}: StackedBarProps): ReactElement | null {
  ensureStyles();

  const denominator = total !== null && Number.isFinite(total) && total > 0 ? total : null;
  // A zero carries no width, so a slice of zero is a legend row and not something
  // to paint. Filtering here rather than in the caller keeps "the bar draws only
  // what has width" one rule, in the component that draws it.
  const painted = slices.filter((slice) => Number.isFinite(slice.value) && slice.value > 0);

  // No denominator or nothing to paint is not an empty bar: an empty bar says
  // "measured, and nothing in it", which is a different statement from "there is
  // nothing to divide by". The caller explains its own absence.
  if (denominator === null || painted.length === 0) return null;

  const covered = painted.reduce((sum, slice) => sum + slice.value, 0);
  const overflow = covered > denominator;
  const classes = className === undefined ? BASE : `${BASE} ${className}`;

  return (
    <div
      className={classes}
      style={style}
      role="img"
      aria-label={label}
      data-overflow={overflow ? "true" : undefined}
      data-testid={testId}
    >
      <div className={`${BASE}__track`}>
        {painted.map((slice) => {
          const share: CSSProperties = { width: `${(slice.value / denominator) * 100}%` };

          return (
            <span
              className={`${BASE}__segment`}
              key={slice.key}
              data-tone={slice.tone}
              title={slice.title}
              style={share}
            >
              {slice.content}
            </span>
          );
        })}
      </div>
    </div>
  );
}

/** Props of {@link SegmentSwatch}. */
export interface SegmentSwatchProps extends BaseProps {
  /**
   * The tone to paint, or `null` for a category the report did not carry.
   *
   * The empty swatch is drawn as a dashed outline rather than left out, so the
   * legend's rows keep one shape while an unreported category still reads as
   * "there is a slot here with nothing in it".
   */
  readonly tone: StackedBarTone | null;
}

/**
 * The legend's colour key for one slice.
 *
 * Decorative on purpose: every legend row carries its category's name and figure
 * as text, so the swatch adds the mapping and never the information. It lives
 * here rather than in the caller so a slice and its key are painted by the same
 * rule.
 *
 * @param props the tone
 * @returns the swatch
 */
export function SegmentSwatch({
  tone,
  className,
  style,
  "data-testid": testId,
}: SegmentSwatchProps): ReactElement {
  ensureStyles();

  const classes = className === undefined ? `${BASE}__swatch` : `${BASE}__swatch ${className}`;

  return (
    <span
      className={classes}
      style={style}
      data-tone={tone ?? "empty"}
      data-testid={testId}
      aria-hidden="true"
    />
  );
}
