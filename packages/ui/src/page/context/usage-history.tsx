/**
 * 14-day daily usage stacked column chart and compact history table,
 * matching TUI Detail History.
 */

import type { ReactElement } from "react";

import { useT } from "../../i18n/index.js";

import { formatCompactCount, formatDetailCost, type DailyUsageBucket } from "./usage-analytics.js";

export function UsageHistory({
  chartDays,
  tableDays,
  maxDayTokens,
}: {
  readonly chartDays: readonly DailyUsageBucket[];
  readonly tableDays: readonly DailyUsageBucket[];
  readonly maxDayTokens: number;
}): ReactElement {
  const t = useT();

  const promptLabel = t("page.context.usage.prompt");
  const hitLabel = t("page.context.usage.cachedInput");
  const writeLabel = t("page.context.usage.cacheWrite");
  const outLabel = t("page.context.usage.completion");

  return (
    <div className="hz-context__panel" data-testid="context-usage-history">
      <div className="hz-context__panel-head">
        <span className="hz-context__panel-title">{t("page.context.usage.historyTitle")}</span>
      </div>

      {tableDays.length === 0 ? (
        <p className="hz-context__note">{t("page.context.usage.historyEmpty")}</p>
      ) : (
        <>
          <div
            className="hz-context__history-chart"
            role="img"
            aria-label={t("page.context.usage.historyTitle")}
          >
            {chartDays.map((day, index) => {
              const heightPct =
                maxDayTokens > 0 && day.total > 0 ? (day.total / maxDayTokens) * 100 : 0;
              const segments = [
                { key: "completion", tone: "success", value: day.completion },
                { key: "cacheWrite", tone: "warning", value: day.cacheWrite },
                { key: "cachedInput", tone: "info", value: day.cachedInput },
                { key: "prompt", tone: "accent", value: day.prompt },
              ].filter((segment) => segment.value > 0);
              const showLabel = index === 0 || index === chartDays.length - 1 || index % 3 === 0;
              const tip = t("page.context.usage.historyTooltip", {
                date: day.dateKey,
                total: formatCompactCount(day.total),
                promptLabel,
                prompt: formatCompactCount(day.prompt),
                hitLabel,
                hit: formatCompactCount(day.cachedInput),
                writeLabel,
                write: formatCompactCount(day.cacheWrite),
                outLabel,
                out: formatCompactCount(day.completion),
              });

              return (
                <div key={day.dateKey} className="hz-context__history-col" title={tip}>
                  <div className="hz-context__history-bar-slot">
                    {day.total > 0 ? (
                      <div className="hz-context__history-bar" style={{ height: `${heightPct}%` }}>
                        {segments.map((segment) => (
                          <span
                            key={segment.key}
                            className="hz-context__history-segment"
                            data-tone={segment.tone}
                            style={{ height: `${(segment.value / day.total) * 100}%` }}
                          />
                        ))}
                      </div>
                    ) : (
                      <div className="hz-context__history-empty-bar" />
                    )}
                  </div>
                  <span className="hz-context__history-label">
                    {showLabel ? day.shortDate : ""}
                  </span>
                </div>
              );
            })}
          </div>

          <div className="hz-context__table-wrap">
            <table className="hz-context__table">
              <thead>
                <tr>
                  <th scope="col">{t("page.context.usage.colDate")}</th>
                  <th scope="col" className="hz-context__table-num">
                    {t("page.context.usage.colMiss")}
                  </th>
                  <th scope="col" className="hz-context__table-num">
                    {t("page.context.usage.colHit")}
                  </th>
                  <th scope="col" className="hz-context__table-num">
                    {t("page.context.usage.colWrite")}
                  </th>
                  <th scope="col" className="hz-context__table-num">
                    {t("page.context.usage.colOut")}
                  </th>
                  <th scope="col" className="hz-context__table-num">
                    {t("page.context.usage.colTurns")}
                  </th>
                  <th scope="col" className="hz-context__table-num">
                    {t("page.context.usage.colCost")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {tableDays.map((day) => (
                  <tr key={day.dateKey}>
                    <td>{day.shortDate}</td>
                    <td className="hz-context__table-num">{formatCompactCount(day.prompt)}</td>
                    <td className="hz-context__table-num">{formatCompactCount(day.cachedInput)}</td>
                    <td className="hz-context__table-num">{formatCompactCount(day.cacheWrite)}</td>
                    <td className="hz-context__table-num">{formatCompactCount(day.completion)}</td>
                    <td className="hz-context__table-num">{day.turns}</td>
                    <td className="hz-context__table-num">{formatDetailCost(day.cost)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
