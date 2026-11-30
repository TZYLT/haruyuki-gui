/**
 * The figures every section of the context page prints.
 *
 * A `<dl>` of label/value cells, and the two formatters the cells are written
 * with. They live apart from the sections so one figure looks the same in all of
 * them: a token count is a token count whether it is the engine's total, one
 * component of the estimate or one billing bucket, and a share is rounded by the
 * contract's single rule no matter which section prints it.
 *
 * The `unknown` flag is a markup-level marker, not a second wording: the cell's
 * text says "not reported", and the flag only lets the stylesheet set that apart
 * from a measured figure. A component that guessed from the text would be a
 * second reader of the same fact.
 */

import type { ReactElement } from "react";

import type { Translator } from "../../i18n/index.js";

import { printedPercent } from "./contract.js";

/**
 * Render a count through the catalogue, so the digits and the noun stay one
 * message and a translation decides both.
 *
 * @param t the translator
 * @param value a token count
 * @returns the formatted sentence
 */
export function tokensText(t: Translator, value: number): string {
  return t("page.context.unit.tokens", { value });
}

/**
 * Render a share through the catalogue.
 *
 * Rounded by `printedPercent`, the contract's own rule, rather than here: the
 * context chip prints the same share and imports the same function, so the two
 * texts cannot drift apart. See that function for why the rounding is outside
 * the message and why the value is not clipped.
 *
 * @param t the translator
 * @param value a percentage, 0-100 or above
 * @returns the formatted sentence
 */
export function percentText(t: Translator, value: number): string {
  return t("page.context.unit.percent", { value: printedPercent(value) });
}

/**
 * One label/value pair.
 *
 * A wrapper per pair inside the section's `<dl>`: the label is the term and the
 * figure is the definition, which is what these are.
 *
 * @param props the pair and whether its figure is a figure at all
 * @returns one figure cell
 */
export function Figure({
  label,
  value,
  unknown = false,
  numeric = true,
}: {
  readonly label: string;
  readonly value: string;
  readonly unknown?: boolean;
  /** Whether the value is a number, which is set in the code face. */
  readonly numeric?: boolean;
}): ReactElement {
  return (
    <div className="hz-context__figure" data-numeric={numeric ? "true" : "false"}>
      <dt className="hz-context__label">{label}</dt>
      <dd className="hz-context__value" data-unknown={unknown ? "true" : undefined}>
        {value}
      </dd>
    </div>
  );
}
