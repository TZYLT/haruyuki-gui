/**
 * The three-way breakdown, as a picture and its key.
 *
 * The bar is the composition of the engine's reported total: each component takes
 * a slice sized by its share of `tokens`, and the part the estimate does not
 * cover simply stays empty at the end of the track. That gap is the point of the
 * drawing -- a stack scaled to its own sum would look complete and would say the
 * three components explain the total, which they do not.
 *
 * Under the bar is the same information as text, one row per component, because
 * the strip may not be the way a reader receives it: the row carries the
 * component's name, its figure and its share, and a component the report did not
 * carry says so instead of drawing a zero-width slice.
 *
 * The sentence under the rows explains the difference between the estimate and
 * the total. It appears only beside figures, since with nothing reported there is
 * nothing that could fail to add up.
 *
 * ## One breakdown, two arrangements
 *
 * The rows, the slices and the qualifiers are computed once; both arrangements
 * share the same markup. Only in `grouped` -- the presentation a host opts into
 * -- is the estimate marker and its sentence drawn under the legend, beside the
 * rows they describe. In `classic`, the default, the share section places that
 * marker beside the figures, and this section draws the breakdown alone. The
 * branch only decides whether that one block is present, so the two arrangements
 * cannot disagree about a figure, a share or a wording.
 */

import { useId, type ReactElement } from "react";

import { StackedBar, Tag } from "../../components/index.js";
import { useT } from "../../i18n/index.js";

import { compositionSummary, partRows } from "./composition.js";
import type { ContextPagePresentation, ContextPageView } from "./contract.js";
import { CompositionLegend } from "./legend.js";

/**
 * The three-way breakdown of a context reading.
 *
 * @param props the view the page is drawing and the chosen arrangement
 * @returns the section
 */
export function PartsSection({
  view,
  presentation,
}: {
  readonly view: ContextPageView;
  readonly presentation: ContextPagePresentation;
}): ReactElement {
  const t = useT();
  const headingId = useId();
  const { parts, tokens, estimated } = view;
  const rows = partRows(t, parts, tokens);
  const reported = rows.filter((row) => row.value !== null);
  // A figure that arrived is measured, and a missing one is named. Both
  // qualifiers below describe reported figures: with no figure there is nothing
  // that could be an estimate and nothing whose sum could miss the total.
  const hasFigures = reported.length > 0;
  // A slice needs a figure *and* a tone, and the two arrive together: `partRows`
  // gives an unreported component no tone. Filtering instead of coercing keeps
  // that invariant in one expression rather than behind a fallback colour that
  // would paint a measured component as if it were the empty slot.
  const slices = rows.flatMap((row) =>
    row.tone === null || row.value === null
      ? []
      : [{ key: row.key, tone: row.tone, value: row.value }],
  );

  return (
    <section
      className="hz-context__section"
      aria-labelledby={`${headingId}-heading`}
      data-testid="context-parts-section"
    >
      <h2 className="hz-context__heading" id={`${headingId}-heading`}>
        {t("page.context.parts.heading")}
      </h2>

      {/* A report with no breakdown at all is its own sentence: three rows each
          saying "not reported" would repeat the same fact, and a bar drawn from
          nothing would claim an emptiness the engine never measured. */}
      {parts === null ? (
        <p className="hz-context__note" data-testid="context-parts-missing">
          {t("page.context.parts.absent")}
        </p>
      ) : (
        <>
          <StackedBar
            slices={slices}
            total={tokens}
            label={compositionSummary(t("page.context.parts.chart"), rows)}
            data-testid="context-parts-bar"
          />
          <CompositionLegend rows={rows} data-testid="context-parts" />

          {/* The estimate marker belongs to these rows, not to the engine's
              total: it is the breakdown above that is estimated, so the badge and
              the sentence stay in the same block as the breakdown they qualify.
              Only the grouped arrangement draws it here; in the classic one the
              share section places it beside the figures. */}
          {presentation === "grouped" && estimated && hasFigures ? (
            <div className="hz-context__notes" data-testid="context-parts-estimate">
              <Tag text={t("page.context.ratio.estimated")} data-testid="context-estimated-tag" />
              <p className="hz-context__note">{t("page.context.ratio.estimatedNote")}</p>
            </div>
          ) : null}
        </>
      )}

      {/* The difference sentence only makes sense beside the three figures: with
          no breakdown there is nothing that could fail to add up, and showing it
          would explain an absence instead of stating it. */}
      {hasFigures ? <p className="hz-context__note">{t("page.context.parts.difference")}</p> : null}
    </section>
  );
}
