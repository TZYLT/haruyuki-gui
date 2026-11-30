/**
 * The two composition bars' shared rules: a category's tone, its legend row, and
 * the sentence that stands in for the bar when it cannot be seen.
 *
 * Both bars on this page are one drawing -- a measured total split into named
 * categories -- so the rules that make them honest are written once here instead
 * of twice beside the markup:
 *
 * - the denominator is the measured total, through `partShareOf`, never the sum
 *   of the categories;
 * - a category the report did not carry keeps its row and says so, and gets no
 *   slice: an absent value is not a zero;
 * - every category repeats its figure and its share as text, so no meaning is
 *   carried by colour alone.
 *
 * ## The tones are positional, not evaluative
 *
 * Each bar consumes the ramp in its own reading order: the first category takes
 * the first rung. The order belongs to the legend, not to an assessment of the
 * data, which is why `danger` is not on the ramp at all -- no category of a
 * measurement is a problem, and a red slice would be a judgement the receipt
 * never made.
 *
 * The two bars share the rungs for their leading categories on purpose: the
 * reader learns "the leftmost slice is blue" once, and each bar still carries its
 * own legend, so no colour has to mean anything across sections.
 */

import type { StackedBarTone } from "../../components/index.js";
import type { Translator } from "../../i18n/index.js";

import {
  CONTEXT_PART_NAMES,
  USAGE_BUCKET_NAMES,
  bucketFigure,
  partFigure,
  partShareOf,
  type ContextPartName,
  type ContextPartsReading,
  type UsageBucketName,
  type UsageBucketsReading,
} from "./contract.js";
import { percentText, tokensText } from "./figure.js";

/** The tone each component of the estimate takes, in reading order. */
export const PART_TONES: Readonly<Record<ContextPartName, StackedBarTone>> = {
  system: "accent",
  tools: "info",
  messages: "warning",
};

/** The tone each billed bucket takes, in receipt order. */
export const USAGE_BUCKET_TONES: Readonly<Record<UsageBucketName, StackedBarTone>> = {
  prompt: "accent",
  cachedInput: "info",
  cacheWrite: "warning",
  completion: "success",
};

/**
 * One category as both the bar and the legend need it.
 *
 * The figure and the share are carried twice -- as numbers for the bar's
 * geometry and as finished text for the legend -- because the two audiences need
 * different things and deriving the text again at the call site would be a
 * second place that decides how a count is written.
 */
export interface CompositionRow {
  /** Stable identity, and the value the legend's row names in `data-*`. */
  readonly key: string;
  /** The category's translated name. */
  readonly label: string;
  /** The tone its slice and its swatch are painted with, or `null` if unreported. */
  readonly tone: StackedBarTone | null;
  /** Its figure, or `null` when the report did not carry it. */
  readonly value: number | null;
  /** The figure as the legend prints it. */
  readonly valueText: string;
  /** Its share of the measured total, or `null` when there is none to print. */
  readonly shareText: string | null;
}

/**
 * One component of the three-way estimate's name.
 *
 * A switch rather than a table from the name to its catalogue id: the catalogue
 * gate only counts a literal reference, so a table would leave these keys looking
 * declared-but-unused, and the alternative -- repeating the literal at each call
 * site -- is the second spelling this indirection exists to avoid.
 *
 * @param t the translator
 * @param name the component
 * @returns its name
 */
export function partLabel(t: Translator, name: ContextPartName): string {
  switch (name) {
    case "system":
      return t("page.context.parts.system");
    case "tools":
      return t("page.context.parts.tools");
    case "messages":
      return t("page.context.parts.messages");
  }
}

/**
 * One billed bucket's name.
 *
 * The four are the engine's own counters, so the labels say what it charges for
 * rather than restating the addition. Same switch, same reason as {@link partLabel}.
 *
 * @param t the translator
 * @param name the bucket
 * @returns its name
 */
export function bucketLabel(t: Translator, name: UsageBucketName): string {
  switch (name) {
    case "prompt":
      return t("page.context.usage.prompt");
    case "cachedInput":
      return t("page.context.usage.cachedInput");
    case "cacheWrite":
      return t("page.context.usage.cacheWrite");
    case "completion":
      return t("page.context.usage.completion");
  }
}

/**
 * The rows of the parts bar, in reading order.
 *
 * @param t the translator
 * @param parts the estimate, possibly partial or absent
 * @param tokens the measured total every share is a ratio of
 * @returns one row per component, reported or not
 */
export function partRows(
  t: Translator,
  parts: ContextPartsReading | null,
  tokens: number | null,
): CompositionRow[] {
  return CONTEXT_PART_NAMES.map((name) => {
    const value = partFigure(parts, name);
    const share = partShareOf(tokens, value);

    return {
      key: name,
      label: partLabel(t, name),
      tone: value === null ? null : PART_TONES[name],
      value,
      valueText: value === null ? t("page.context.ratio.notReported") : tokensText(t, value),
      shareText: share === null ? null : percentText(t, share),
    };
  });
}

/**
 * The rows of the usage bar, in receipt order.
 *
 * The total is the host's own sum of these four, so when every bucket arrived the
 * shares fill the bar exactly. A bucket the payload did not carry keeps its row
 * and its "not reported" cell, and leaves a visible gap in the strip rather than
 * being folded into the others.
 *
 * @param t the translator
 * @param buckets the four buckets, when the host sent them
 * @param total the aggregate the engine reported
 * @returns one row per bucket, reported or not
 */
export function bucketRows(
  t: Translator,
  buckets: UsageBucketsReading | null | undefined,
  total: number,
): CompositionRow[] {
  return USAGE_BUCKET_NAMES.map((name) => {
    const value = bucketFigure(buckets, name);
    const share = partShareOf(total, value);

    return {
      key: name,
      label: bucketLabel(t, name),
      tone: value === null ? null : USAGE_BUCKET_TONES[name],
      value,
      valueText: value === null ? t("page.context.ratio.notReported") : tokensText(t, value),
      shareText: share === null ? null : percentText(t, share),
    };
  });
}

/**
 * The sentence a composition bar is announced with.
 *
 * What the picture *shows*, which is not the same as every row of its legend: a
 * category the report did not carry has no slice, so announcing it would describe
 * something that is not in the drawing. The legend immediately after says so in
 * words, which is where an absence belongs.
 *
 * The figures are joined with punctuation rather than a template, because each
 * one is already a finished message from the catalogue and a wrapper sentence
 * bought nothing but a ninth key.
 *
 * @param title the bar's own name, from the catalogue
 * @param rows the rows the bar was drawn from
 * @returns the accessible name
 */
export function compositionSummary(title: string, rows: readonly CompositionRow[]): string {
  const spoken = rows
    .filter((row) => row.value !== null)
    .map((row) =>
      row.shareText === null
        ? `${row.label} ${row.valueText}`
        : `${row.label} ${row.valueText} (${row.shareText})`,
    );

  return `${title}: ${spoken.join("; ")}`;
}
