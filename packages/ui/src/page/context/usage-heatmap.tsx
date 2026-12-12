/**
 * 4-week activity heatmap (Monday..Sunday × 4 weeks), matching TUI Overview.
 */

import type { ReactElement } from "react";

import { useT } from "../../i18n/index.js";

import { costText, costToShow } from "./contract.js";
import { formatCompactCount, type UsageHeatmapData } from "./usage-analytics.js";

const HEATMAP_LEVELS = [0, 1, 2, 3, 4] as const;

export function UsageHeatmap({ heatmap }: { readonly heatmap: UsageHeatmapData }): ReactElement {
  const t = useT();

  const weekdays = [
    t("page.context.usage.weekdayMon"),
    t("page.context.usage.weekdayTue"),
    t("page.context.usage.weekdayWed"),
    t("page.context.usage.weekdayThu"),
    t("page.context.usage.weekdayFri"),
    t("page.context.usage.weekdaySat"),
    t("page.context.usage.weekdaySun"),
  ];

  const weekCount = heatmap.weeks.length;
  const weekLabels = heatmap.weeks.map((_, index) => {
    const offset = weekCount - 1 - index;
    return offset === 0
      ? t("page.context.usage.weekNow")
      : t("page.context.usage.weekOffset", { count: offset });
  });

  return (
    <div className="hz-context__panel" data-testid="context-usage-heatmap">
      <div className="hz-context__panel-head">
        <span className="hz-context__panel-title">{t("page.context.usage.heatmapTitle")}</span>
        <span className="hz-context__meta">{heatmap.rangeLabel}</span>
      </div>

      <div
        className="hz-context__heatmap"
        role="grid"
        aria-label={t("page.context.usage.heatmapTitle")}
      >
        <div className="hz-context__heatmap-row" role="row">
          <span className="hz-context__heatmap-week" aria-hidden="true" />
          {weekdays.map((day, index) => (
            <span key={index} className="hz-context__heatmap-weekday" role="columnheader">
              {day}
            </span>
          ))}
        </div>

        {heatmap.weeks.map((week, weekIndex) => (
          <div key={weekIndex} className="hz-context__heatmap-row" role="row">
            <span className="hz-context__heatmap-week">{weekLabels[weekIndex]}</span>
            {week.map((cell) => {
              const cost = costToShow(cell.cost);
              const costPart = cost === null ? "" : ` · ${costText(cost)}`;
              const tooltip = t("page.context.usage.heatmapTooltip", {
                date: cell.dateKey,
                tokens: formatCompactCount(cell.tokens),
                turns: cell.turns,
                cost: costPart,
              });
              return (
                <span
                  key={cell.dateKey}
                  className="hz-context__heatmap-cell"
                  role="gridcell"
                  data-level={cell.level}
                  data-today={cell.isToday ? "true" : undefined}
                  data-future={cell.isFuture ? "true" : undefined}
                  title={tooltip}
                  aria-label={tooltip}
                />
              );
            })}
          </div>
        ))}
      </div>

      <div className="hz-context__heatmap-legend">
        <span>{t("page.context.usage.heatmapLess")}</span>
        <div className="hz-context__heatmap-swatches" aria-hidden="true">
          {HEATMAP_LEVELS.map((level) => (
            <span key={level} className="hz-context__heatmap-cell" data-level={level} />
          ))}
        </div>
        <span>{t("page.context.usage.heatmapMore")}</span>
      </div>
    </div>
  );
}
