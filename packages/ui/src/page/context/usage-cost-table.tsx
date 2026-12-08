/**
 * Detailed 4-bucket billing table + runtime efficiency summary, mirroring TUI Detail.
 */

import type { ReactElement } from "react";

import { useT } from "../../i18n/index.js";

import { bucketRows, compositionSummary } from "./composition.js";
import { USAGE_BUCKET_NAMES, type UsageBucketName, type UsageBucketsReading } from "./contract.js";
import { tokensText } from "./figure.js";
import { formatCompactCount, formatDetailCost, formatDurationMs } from "./usage-analytics.js";
import type { UsageCostBreakdown } from "./usage-presentation.js";
import { UsageProportionBar } from "./usage-proportion-bar.js";

function bucketCostValue(
  costBreakdown: UsageCostBreakdown | null | undefined,
  name: UsageBucketName,
): number | null {
  if (!costBreakdown) return null;
  switch (name) {
    case "prompt":
      return costBreakdown.input;
    case "cachedInput":
      return costBreakdown.cacheRead;
    case "cacheWrite":
      return costBreakdown.cacheWrite;
    case "completion":
      return costBreakdown.output;
  }
}

export function UsageCostTable({
  total,
  buckets,
  cost,
  costBreakdown,
  turns,
  steps,
  reasoning,
  wallMs,
  apiMs,
}: {
  readonly total: number;
  readonly buckets?: UsageBucketsReading | undefined;
  readonly cost?: number | null | undefined;
  readonly costBreakdown?: UsageCostBreakdown | null | undefined;
  readonly turns?: number | undefined;
  readonly steps?: number | undefined;
  readonly reasoning?: number | undefined;
  readonly wallMs?: number | undefined;
  readonly apiMs?: number | undefined;
}): ReactElement {
  const t = useT();
  const rows = bucketRows(t, buckets, total);
  const totalCost = costBreakdown?.total ?? (typeof cost === "number" && cost > 0 ? cost : null);
  const wallFormatted = formatDurationMs(wallMs);
  const apiFormatted = formatDurationMs(apiMs);

  return (
    <div className="hz-context__panel" data-testid="context-usage-cost-table">
      <div className="hz-context__panel-head">
        <span className="hz-context__panel-title">{t("page.context.usage.costTableTitle")}</span>
        <span className="hz-context__meta">{formatDetailCost(totalCost)}</span>
      </div>

      {buckets === undefined ? null : (
        <UsageProportionBar
          rows={rows}
          total={total}
          label={compositionSummary(t("page.context.usage.chart"), rows)}
          data-testid="context-usage-detail-bar"
        />
      )}

      <div className="hz-context__table-wrap">
        <table className="hz-context__table">
          <thead>
            <tr>
              <th scope="col">{t("page.context.usage.colBucket")}</th>
              <th scope="col" className="hz-context__table-num">
                {t("page.context.usage.colTokens")}
              </th>
              <th scope="col" className="hz-context__table-num">
                {t("page.context.usage.colShare")}
              </th>
              <th scope="col" className="hz-context__table-num">
                {t("page.context.usage.colCost")}
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => {
              const bucketKey = USAGE_BUCKET_NAMES[index]!;
              const bucketCost = bucketCostValue(costBreakdown, bucketKey);
              return (
                <tr key={row.key}>
                  <td>
                    <span className="hz-context__table-label">
                      <span
                        className="ui-stacked-bar__swatch"
                        data-tone={row.tone ?? "empty"}
                        aria-hidden="true"
                      />
                      <span>{row.label}</span>
                    </span>
                  </td>
                  <td className="hz-context__table-num">
                    {row.value === null ? row.valueText : formatCompactCount(row.value)}
                  </td>
                  <td className="hz-context__table-num">{row.shareText ?? "—"}</td>
                  <td className="hz-context__table-num">{formatDetailCost(bucketCost)}</td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">{t("page.context.usage.colTotal")}</th>
              <td className="hz-context__table-num">{tokensText(t, total)}</td>
              <td className="hz-context__table-num">100%</td>
              <td className="hz-context__table-num">{formatDetailCost(totalCost)}</td>
            </tr>
          </tfoot>
        </table>
      </div>

      {turns !== undefined ||
      steps !== undefined ||
      reasoning !== undefined ||
      wallFormatted !== null ||
      apiFormatted !== null ? (
        <div className="hz-context__meta-grid">
          {turns !== undefined ? (
            <span className="hz-context__meta">
              {t("page.context.usage.turns")}: {turns}
            </span>
          ) : null}
          {steps !== undefined ? (
            <span className="hz-context__meta">
              {t("page.context.usage.steps")}: {steps}
            </span>
          ) : null}
          {reasoning !== undefined && reasoning > 0 ? (
            <span className="hz-context__meta">
              {t("page.context.usage.reasoning")}: {formatCompactCount(reasoning)}
            </span>
          ) : null}
          {wallFormatted !== null ? (
            <span className="hz-context__meta">
              {t("page.context.usage.wallTime")}: {wallFormatted}
            </span>
          ) : null}
          {apiFormatted !== null ? (
            <span className="hz-context__meta">
              {t("page.context.usage.apiTime")}: {apiFormatted}
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
