/**
 * The context chip.
 *
 * A small read-only figure for a page's title band: how much of this
 * conversation's window the engine reports as used. It draws a number and
 * nothing else -- it starts no subscription, reads no store and fetches nothing,
 * because the host already reads `view.context` once and passes the answer here.
 *
 * ## Why the ratio is the context page's, not this file's
 *
 * `shareToShow` lives in the context page's contract and is imported rather than
 * restated, and so is `printedPercent`. The page's percentage row and this chip
 * must print the same figure for the same reading, so a second division or a
 * second rounding here would be a second answer to one question and the reader
 * would eventually see the two disagree. The rounding and the message are the
 * page's too -- one decimal through `page.context.unit.percent` -- which is what
 * makes the two texts identical rather than merely close.
 *
 * ## What it refuses to draw
 *
 * - **Nothing reported, nothing drawn.** An absent or zero total is "the engine
 *   has not measured this conversation", not "zero percent full": a fresh
 *   conversation drawing `0/235k(0%)` would be the one place in the application
 *   that claims to have measured nothing.
 * - **No ceiling, no percentage.** The chip then prints the absolute figure
 *   alone, because a percentage is the claim that there is something to be a
 *   percentage of.
 * - **Over the ceiling is drawn as it is.** The page prints the true ratio, so a
 *   clamp here would make the two disagree exactly where the reading matters.
 *
 * ## A figure, or the control that opens its page
 *
 * With no destination the chip is text: no role, no tab stop and no click
 * handler, because a `role="button"` would offer an action that does not exist.
 * A surface that can open the context page hands `onOpen`, and the chip becomes a
 * native `<button>` wearing the same face: Tab reaches it, Enter and Space press
 * it, and `:focus-visible` draws the shared ring. Its visible text stays the
 * figure, so the button's accessible name comes from the catalogue and says what
 * pressing it opens.
 *
 * The one caller-side helper is {@link contextChip}, for a surface whose toolbar
 * is an optional slot: it answers `undefined` when there is nothing to draw, so a
 * page without a reading does not grow an empty bordered row.
 */

import type { ReactElement } from "react";

import { useT } from "../i18n/index.js";
import {
  printedPercent,
  shareToShow,
  type ContextPageView,
  type ContextPartName,
} from "../page/context/contract.js";

import { ensureStyles } from "./styles.js";
import type { BaseProps } from "./types.js";

/** The root class, named once so the stylesheet and the markup cannot drift. */
const BASE = "ui-context-chip";

/** The test id the button form carries, so a host can find the band's one control. */
const CHIP_TEST_ID = "context-chip";

/** Props of {@link ContextChip}. */
export interface ContextChipProps extends BaseProps {
  /**
   * The reading the host pushed for this conversation, or `null` before the
   * engine reports one.
   *
   * The whole view rather than two loose figures: it is the same object the
   * context page draws, so the chip cannot be fed a pair that belongs to some
   * other reading.
   */
  readonly view: ContextPageView | null;
  /**
   * Open the page this figure belongs to, when the surface has one.
   *
   * Present, the chip is a real button rather than a pill-shaped span: an
   * affordance with no handler would be a control the reader could click, Tab to
   * and then find inert. Absent, the chip stays the figure it was -- a host that
   * cannot open the page must not grow a button that does nothing.
   */
  readonly onOpen?: () => void;
}

/**
 * Whether this reading is something to draw at all.
 *
 * One rule for the component and the toolbar helper, so "the chip is hidden"
 * cannot come true in two different ways. A total that is absent, not finite or
 * not positive is the engine not having measured the conversation: zero is
 * deliberately the same arm as "not reported", because a zero total means no
 * report carried a figure, not that the window is empty.
 *
 * @param view the reading, possibly absent
 * @returns whether the chip has a figure to print
 */
export function hasContextFigure(
  view: ContextPageView | null | undefined,
): view is ContextPageView & { readonly tokens: number } {
  return (
    view !== null &&
    view !== undefined &&
    typeof view.tokens === "number" &&
    Number.isFinite(view.tokens) &&
    view.tokens > 0
  );
}

/**
 * A count in the compact form the status line uses.
 *
 * Four digits and up are shortened so the chip stays a chip: `84k`, `128k`,
 * `1.3M`. Below a thousand the digits are the whole figure and are printed as
 * they are. The k/m split is the shell's own convention, not a locale's, which
 * is why it is not in the catalogue.
 *
 * @param value a token count, already known to be positive and finite
 * @returns its compact rendering
 */
function compactTokens(value: number): string {
  if (value < 1_000) return String(Math.round(value));

  const millions = value >= 1_000_000;
  const scaled = value / (millions ? 1_000_000 : 1_000);
  const rounded = Math.round(scaled * 10) / 10;
  const digits = Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1);

  return `${digits}${millions ? "M" : "k"}`;
}

/**
 * The share as the context page's percentage row prints it.
 *
 * Rounded through `printedPercent`, the contract's own rule, rather than by a
 * second copy here: two copies would agree until one of them was edited, and the
 * chip and the page would then print different figures for one reading.
 *
 * @param t the translator
 * @param value a percentage, 0-100 or above
 * @returns the formatted percentage
 */
function percentText(t: ReturnType<typeof useT>, value: number): string {
  return t("page.context.unit.percent", { value: printedPercent(value) });
}

/**
 * The chip's figure, or `null` when there is nothing honest to draw.
 *
 * @param view the reading, possibly absent
 * @param t the translator the percentage is rendered through
 * @returns the text, or `null`
 */
function chipText(view: ContextPageView | null, t: ReturnType<typeof useT>): string | null {
  if (!hasContextFigure(view)) return null;

  const used = compactTokens(view.tokens);
  const share = shareToShow(view);

  // No ceiling means no percentage, and never a zero: the figure stands alone.
  if (share === null || view.limit === null) return used;

  return `${used}/${compactTokens(view.limit)}(${percentText(t, share)})`;
}

/** Ordered three-part tones matching the context page's composition bar. */
const CHIP_PART_SPECS: readonly {
  readonly key: ContextPartName;
  readonly tone: "accent" | "info" | "warning";
}[] = [
  { key: "system", tone: "accent" },
  { key: "tools", tone: "info" },
  { key: "messages", tone: "warning" },
];

type ChipSegment = {
  readonly key: string;
  readonly tone: "accent" | "info" | "warning" | "danger";
  readonly widthPercent: number;
};

/**
 * Resolve the visual segments and tooltip for a chip reading with a known ceiling.
 *
 * Inside the filled portion (`used / limit`), segments represent the 3-way
 * composition (`system`, `tools`, `messages`) when reported; otherwise a single
 * solid fill colored by occupancy threshold.
 */
function chipBarData(
  view: ContextPageView,
  share: number,
  t: ReturnType<typeof useT>,
): {
  readonly fillPercent: number;
  readonly overflow: boolean;
  readonly segments: readonly ChipSegment[];
  readonly title: string | undefined;
} {
  const clamped = Math.min(100, Math.max(0, share));
  const overflow = share > 100;

  const partLabels: Record<ContextPartName, string> = {
    system: t("page.context.parts.system"),
    tools: t("page.context.parts.tools"),
    messages: t("page.context.parts.messages"),
  };

  const positiveParts: {
    readonly key: ContextPartName;
    readonly tone: "accent" | "info" | "warning";
    readonly value: number;
  }[] = [];

  if (view.parts !== null) {
    for (const spec of CHIP_PART_SPECS) {
      const value = view.parts[spec.key];
      if (typeof value === "number" && Number.isFinite(value) && value > 0) {
        positiveParts.push({ key: spec.key, tone: spec.tone, value });
      }
    }
  }

  if (positiveParts.length > 0) {
    const partSum = positiveParts.reduce((sum, part) => sum + part.value, 0);
    const segments: ChipSegment[] = positiveParts.map((part) => ({
      key: part.key,
      tone: part.tone,
      widthPercent: (part.value / partSum) * 100,
    }));
    const title = positiveParts
      .map((part) => `${partLabels[part.key]}: ${compactTokens(part.value)}`)
      .join(" · ");

    return { fillPercent: clamped, overflow, segments, title };
  }

  const solidTone: ChipSegment["tone"] =
    share > 100 ? "danger" : share >= 85 ? "warning" : "accent";

  return {
    fillPercent: clamped,
    overflow,
    segments: [{ key: "total", tone: solidTone, widthPercent: 100 }],
    title: undefined,
  };
}

/**
 * Render one conversation's context occupancy.
 *
 * @param props the reading, the optional destination, and the usual element hooks
 * @returns the chip, or `null` when the reading has no figure
 */
export function ContextChip({
  view,
  onOpen,
  className,
  style,
  "data-testid": testId,
}: ContextChipProps): ReactElement | null {
  ensureStyles();

  const t = useT();
  const text = chipText(view, t);

  if (text === null || view === null) return null;

  const share = shareToShow(view);
  const barData =
    view.limit !== null && view.limit > 0 && share !== null ? chipBarData(view, share, t) : null;

  const classes = className === undefined ? BASE : `${BASE} ${className}`;
  const bar =
    barData === null ? null : (
      <span
        className={`${BASE}__bar`}
        aria-hidden="true"
        data-overflow={barData.overflow ? "true" : undefined}
      >
        <span className={`${BASE}__fill`} style={{ width: `${barData.fillPercent}%` }}>
          {barData.segments.map((segment) => (
            <span
              key={segment.key}
              className={`${BASE}__segment`}
              data-tone={segment.tone}
              style={{ width: `${segment.widthPercent}%` }}
            />
          ))}
        </span>
      </span>
    );

  if (onOpen === undefined) {
    return (
      <span className={classes} style={style} title={barData?.title} data-testid={testId}>
        {bar}
        {text}
      </span>
    );
  }

  return (
    <button
      type="button"
      className={`${classes} ${BASE}--button`}
      style={style}
      title={barData?.title}
      data-testid={testId ?? CHIP_TEST_ID}
      // The figure is the visible text, and the action is what pressing it does.
      // The name carries both: a name that only said "open" would hide the number
      // from a reader who cannot see the band, and a name that only said the
      // number would offer a control with no stated action.
      aria-label={`${text} ${t("a11y.contextChip.open")}`}
      onClick={onOpen}
    >
      {bar}
      {text}
    </button>
  );
}

/**
 * The chip as a toolbar slot, or `undefined` when there is nothing to draw.
 *
 * A page whose toolbar is an optional slot cannot ask {@link ContextChip}
 * whether it has anything: an element that renders `null` still makes the slot
 * present, so the surface would draw a bordered strip around nothing. The
 * decision therefore happens here, through the same {@link hasContextFigure}
 * rule the component uses.
 *
 * @param view the reading the host pushed, possibly absent
 * @param onOpen opens the page this figure belongs to; absent leaves the chip text
 * @returns the chip element, or `undefined` for a page with no figure
 */
export function contextChip(
  view: ContextPageView | null | undefined,
  onOpen?: () => void,
): ReactElement | undefined {
  if (!hasContextFigure(view)) return undefined;

  return <ContextChip view={view} {...(onOpen === undefined ? {} : { onOpen })} />;
}
