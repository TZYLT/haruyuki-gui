/**
 * Tests for pure usage analytics derived from `usage.aggregate` hourly buckets.
 */

import { describe, expect, it } from "vitest";

import {
  aggregateDailyBuckets,
  formatCompactCount,
  formatDetailCost,
  formatDurationMs,
  formatHitRate,
  summarizeUsageAnalytics,
} from "./usage-analytics.js";
import type { UsageHourlyBucket } from "./usage-presentation.js";

function bucket(tsHour: string, overrides: Partial<UsageHourlyBucket> = {}): UsageHourlyBucket {
  return {
    tsHour,
    turns: 2,
    steps: 4,
    prompt: 100,
    cachedInput: 300,
    cacheWrite: 50,
    completion: 50,
    reasoning: 20,
    wallMs: 4_000,
    apiMs: 2_500,
    cost: {
      input: 0.0001,
      cacheRead: 0.00003,
      cacheWrite: 0.00005,
      output: 0.0002,
      total: 0.00038,
    },
    ...overrides,
  };
}

describe("usage analytics aggregation", () => {
  it("folds multiple hourly buckets on the same day into one daily summary", () => {
    const byDay = aggregateDailyBuckets([
      bucket("2026-12-08T09"),
      bucket("2026-12-08T14", { prompt: 200, cachedInput: 600, turns: 3 }),
    ]);

    expect(byDay.size).toBe(1);
    const day = byDay.get("2026-12-08");
    expect(day).toMatchObject({
      dateKey: "2026-12-08",
      shortDate: "12-08",
      prompt: 300,
      cachedInput: 900,
      cacheWrite: 100,
      completion: 100,
      total: 1400,
      turns: 5,
    });
    expect(day?.cost).toBeCloseTo(0.00076, 6);
  });

  it("computes today metrics, streak, 4-week heatmap, and 14-day history", () => {
    const now = new Date(2026, 11, 8, 14, 0, 0); // 2026-12-08 Tuesday
    const summary = summarizeUsageAnalytics({
      buckets: { prompt: 500, cachedInput: 1500, cacheWrite: 100, completion: 100 },
      hourlyBuckets: [
        bucket("2026-12-06T10", { prompt: 200, cachedInput: 200, cacheWrite: 0, completion: 0 }),
        bucket("2026-12-07T10", { prompt: 100, cachedInput: 300, cacheWrite: 0, completion: 0 }),
        bucket("2026-12-08T10", {
          prompt: 200,
          cachedInput: 1000,
          cacheWrite: 100,
          completion: 100,
        }),
      ],
      now,
    });

    expect(summary.todayTokens).toBe(1400);
    expect(summary.todayTurns).toBe(2);
    expect(summary.todayCacheHitRate).toBeCloseTo(1000 / 1200, 5);
    expect(summary.overallCacheHitRate).toBeCloseTo(1500 / 2000, 5);
    expect(summary.streakDays).toBe(3);

    expect(summary.heatmap.weeks).toHaveLength(4);
    expect(summary.heatmap.weeks.every((row) => row.length === 7)).toBe(true);
    const todayCell = summary.heatmap.weeks.flat().find((cell) => cell.isToday);
    expect(todayCell?.dateKey).toBe("2026-12-08");
    expect(todayCell?.level).toBe(4);

    expect(summary.chartDays).toHaveLength(14);
    expect(summary.chartDays[13]?.dateKey).toBe("2026-12-08");
    expect(summary.tableDays.map((day) => day.dateKey)).toEqual([
      "2026-12-08",
      "2026-12-07",
      "2026-12-06",
    ]);
  });

  it("keeps yesterday's streak alive when today has no activity yet", () => {
    const now = new Date(2026, 11, 8, 14, 0, 0);
    const summary = summarizeUsageAnalytics({
      hourlyBuckets: [bucket("2026-12-06T10"), bucket("2026-12-07T10")],
      now,
    });

    expect(summary.todayTokens).toBe(0);
    expect(summary.streakDays).toBe(2);
  });

  it("formats compact counts, 5-decimal detail costs, hit rates, and durations", () => {
    expect(formatCompactCount(420)).toBe("420");
    expect(formatCompactCount(44_960)).toBe("45k");
    expect(formatCompactCount(1_280_000)).toBe("1.3M");
    expect(formatDetailCost(0.001234)).toBe("$ 0.00123");
    expect(formatDetailCost(0)).toBe("—");
    expect(formatDetailCost(null)).toBe("—");
    expect(formatHitRate(0.9124)).toBe("91.2%");
    expect(formatHitRate(null)).toBe("—");
    expect(formatDurationMs(850)).toBe("850ms");
    expect(formatDurationMs(4200)).toBe("4.2s");
    expect(formatDurationMs(125_000)).toBe("2m 5s");
  });
});
