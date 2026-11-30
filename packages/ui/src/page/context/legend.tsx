/**
 * The key under a composition bar.
 *
 * One row per category: the tone's swatch, the category's name, and its figure
 * with its share of the measured total. This is the text half of every stacked
 * bar on the page, and the half a reader gets when they cannot separate two hues
 * -- which is why the row exists at all rather than a colour key beside the bar.
 *
 * It is shared by both bars instead of written twice: the two are the same
 * drawing of different data, and two copies of this markup is how one of them
 * quietly loses its share column. `data-category` names the row so a test or a
 * stylesheet can reach one category without depending on the wording.
 */

import type { ReactElement } from "react";

import { SegmentSwatch } from "../../components/index.js";

import type { CompositionRow } from "./composition.js";

/**
 * The legend of one composition bar.
 *
 * @param props the rows, and the test hook for the list
 * @returns the list
 */
export function CompositionLegend({
  rows,
  "data-testid": testId,
}: {
  readonly rows: readonly CompositionRow[];
  readonly "data-testid"?: string;
}): ReactElement {
  return (
    <ul className="hz-context__legend" data-testid={testId}>
      {rows.map((row) => (
        <li className="hz-context__legend-row" key={row.key} data-category={row.key}>
          <SegmentSwatch tone={row.tone} />
          <span className="hz-context__legend-label">{row.label}</span>
          <span className="hz-context__legend-figures">
            <span
              className="hz-context__legend-value"
              data-unknown={row.value === null ? "true" : undefined}
            >
              {/* The row's own label already names the category, so the figure
                  cell only has to say it was not reported; writing the name
                  twice would read as two separate gaps. */}
              {row.valueText}
            </span>
            {row.shareText === null ? null : (
              <span className="hz-context__legend-share">{row.shareText}</span>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}
