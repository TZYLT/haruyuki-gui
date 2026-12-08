/**
 * Pure usage analytics and formatting helpers derived from `usage.aggregate`.
 *
 * All aggregations (today's summary, active streak, 4-week heatmap, 14-day
 * history, and cache hit rate) read strictly from the host-provided hourly
 * buckets and totals without inventing unmeasured values.
 */

import { USAGE_COST_CURRENCY, type UsageBucketsReading } from "./contract.js";
import type { UsageHourlyBucket } from "./usage-presentation.js";

/** Number of weeks displayed in the activity heatmap (matching TUI). */
export const HEATMAP_WEEKS = 4;

/** Number of days in a week. */
export const HEATMAP_WEEKDAYS = 7;

/** Number of calendar days shown in the history chart & table. */
export const HISTORY_DAYS = 14;

/** Cost decimal precision for per-bucket and daily breakdowns (matching TUI). */
export const DETAIL_COST_DECIMALS = 5;

/** One calendar day's rolled-up token, turn, and cost counters. */
export interface DailyUsageBucket {
  readonly dateKey: string;
  readonly shortDate: string;
  readonly prompt: number;
  readonly cachedInput: number;
  readonly cacheWrite: number;
  readonly completion: number;
  readonly reasoning: number;
  readonly total: number;
  readonly turns: number;
  readonly steps: number;
  readonly wallMs: number;
  readonly apiMs: number;
  readonly cost: number | null;
}

/** One cell in the 4-week activity heatmap. */
export interface HeatmapCell {
  readonly dateKey: string;
  readonly tokens: number;
  readonly turns: number;
  readonly cost: number | null;
  readonly level: 0 | 1 | 2 | 3 | 4;
  readonly isToday: boolean;
  readonly isFuture: boolean;
}

/** Complete 4-week heatmap grid. */
export interface UsageHeatmapData {
  /** Oldest week first (`rows[0]`) to current week (`rows[3]`), Monday..Sunday. */
  readonly weeks: readonly (readonly HeatmapCell[])[];
  readonly maxTokens: number;
  readonly rangeLabel: string;
}

/** Today's figures and overall streak/cache analytics. */
export interface UsageAnalyticsSummary {
  readonly todayTokens: number;
  readonly todayTurns: number;
  readonly todayCost: number | null;
  readonly todayCacheHitRate: number | null;
  readonly overallCacheHitRate: number | null;
  readonly streakDays: number;
  readonly heatmap: UsageHeatmapData;
  /** Last 14 calendar days oldest → newest (for stacked bar chart). */
  readonly chartDays: readonly DailyUsageBucket[];
  /** Last 14 calendar days with activity, newest → oldest (for detail table). */
  readonly tableDays: readonly DailyUsageBucket[];
  readonly maxChartDayTokens: number;
}

/** Format a local Date as `YYYY-MM-DD`. */
export function localDayKey(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** Monday-based start of the week containing `date`, at local midnight. */
export function startOfWeek(date: Date): Date {
  const start = new Date(date.getTime());
  const weekday = (start.getDay() + 6) % 7;
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - weekday);
  return start;
}

function addDays(date: Date, days: number): Date {
  const next = new Date(date.getTime());
  next.setDate(next.getDate() + days);
  return next;
}

function levelFor(tokens: number, maxTokens: number): 0 | 1 | 2 | 3 | 4 {
  if (tokens <= 0 || maxTokens <= 0) return 0;
  return Math.min(4, Math.max(1, Math.ceil((tokens / maxTokens) * 4))) as 1 | 2 | 3 | 4;
}

/** Compact token/count formatting (`84k`, `1.3M`). */
export function formatCompactCount(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0";
  if (value < 1_000) return String(Math.round(value));

  const millions = value >= 1_000_000;
  const scaled = value / (millions ? 1_000_000 : 1_000);
  const rounded = Math.round(scaled * 10) / 10;
  const digits = Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1);
  return `${digits}${millions ? "M" : "k"}`;
}

/** High-precision cost formatting for breakdowns (`$ 0.00123`, or `—` when unpriced). */
export function formatDetailCost(cost: number | null | undefined): string {
  if (typeof cost !== "number" || !Number.isFinite(cost) || cost <= 0) return "—";
  return `${USAGE_COST_CURRENCY} ${cost.toFixed(DETAIL_COST_DECIMALS)}`;
}

/** Format duration in milliseconds cleanly (`820ms`, `4.2s`, `2m 15s`). */
export function formatDurationMs(ms: number | undefined): string | null {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) return null;
  if (ms < 1_000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1_000).toFixed(1)}s`;
  const totalSec = Math.round(ms / 1_000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
}

/** Format a ratio in `0..1` as a compact percentage string (`92.1%`). */
export function formatHitRate(rate: number | null | undefined): string {
  if (rate === null || rate === undefined || !Number.isFinite(rate)) return "—";
  const pct = Math.round(rate * 1000) / 10;
  return `${Number.isInteger(pct) ? pct.toFixed(0) : pct.toFixed(1)}%`;
}

/**
 * Fold sparse `YYYY-MM-DDTHH` buckets into per-day buckets keyed by `YYYY-MM-DD`.
 */
export function aggregateDailyBuckets(
  hourlyBuckets: readonly UsageHourlyBucket[],
): Map<string, DailyUsageBucket> {
  interface MutableDay {
    prompt: number;
    cachedInput: number;
    cacheWrite: number;
    completion: number;
    reasoning: number;
    turns: number;
    steps: number;
    wallMs: number;
    apiMs: number;
    costSum: number;
    hasCost: boolean;
  }

  const acc = new Map<string, MutableDay>();
  for (const bucket of hourlyBuckets) {
    const dateKey = bucket.tsHour.slice(0, 10);
    if (dateKey.length !== 10) continue;

    let day = acc.get(dateKey);
    if (day === undefined) {
      day = {
        prompt: 0,
        cachedInput: 0,
        cacheWrite: 0,
        completion: 0,
        reasoning: 0,
        turns: 0,
        steps: 0,
        wallMs: 0,
        apiMs: 0,
        costSum: 0,
        hasCost: false,
      };
      acc.set(dateKey, day);
    }

    day.prompt += bucket.prompt;
    day.cachedInput += bucket.cachedInput;
    day.cacheWrite += bucket.cacheWrite;
    day.completion += bucket.completion;
    day.reasoning += bucket.reasoning;
    day.turns += bucket.turns;
    day.steps += bucket.steps;
    day.wallMs += bucket.wallMs;
    day.apiMs += bucket.apiMs;
    if (bucket.cost !== null && bucket.cost.total > 0) {
      day.costSum += bucket.cost.total;
      day.hasCost = true;
    }
  }

  const result = new Map<string, DailyUsageBucket>();
  for (const [dateKey, day] of acc.entries()) {
    result.set(dateKey, {
      dateKey,
      shortDate: dateKey.slice(5),
      prompt: day.prompt,
      cachedInput: day.cachedInput,
      cacheWrite: day.cacheWrite,
      completion: day.completion,
      reasoning: day.reasoning,
      total: day.prompt + day.cachedInput + day.cacheWrite + day.completion,
      turns: day.turns,
      steps: day.steps,
      wallMs: day.wallMs,
      apiMs: day.apiMs,
      cost: day.hasCost ? day.costSum : null,
    });
  }

  return result;
}

function countStreakDays(byDay: ReadonlyMap<string, DailyUsageBucket>, now: Date): number {
  const isActive = (key: string): boolean => {
    const day = byDay.get(key);
    return day !== undefined && (day.total > 0 || day.turns > 0);
  };

  const cursor = new Date(now.getTime());
  cursor.setHours(0, 0, 0, 0);
  if (!isActive(localDayKey(cursor))) {
    cursor.setDate(cursor.getDate() - 1);
  }

  let streak = 0;
  while (isActive(localDayKey(cursor))) {
    streak += 1;
    cursor.setDate(cursor.getDate() - 1);
  }
  return streak;
}

function emptyDay(dateKey: string): DailyUsageBucket {
  return {
    dateKey,
    shortDate: dateKey.slice(5),
    prompt: 0,
    cachedInput: 0,
    cacheWrite: 0,
    completion: 0,
    reasoning: 0,
    total: 0,
    turns: 0,
    steps: 0,
    wallMs: 0,
    apiMs: 0,
    cost: null,
  };
}

/**
 * Compute all Overview + Detail analytics from ready usage telemetry.
 */
export function summarizeUsageAnalytics(input: {
  readonly buckets?: UsageBucketsReading;
  readonly hourlyBuckets?: readonly UsageHourlyBucket[];
  readonly now?: Date;
}): UsageAnalyticsSummary {
  const now = input.now ?? new Date();
  const todayKey = localDayKey(now);
  const byDay = aggregateDailyBuckets(input.hourlyBuckets ?? []);

  const todayBucket = byDay.get(todayKey);
  const todayTokens = todayBucket?.total ?? 0;
  const todayTurns = todayBucket?.turns ?? 0;
  const todayCost = todayBucket?.cost ?? null;
  const todayBilledInput = (todayBucket?.prompt ?? 0) + (todayBucket?.cachedInput ?? 0);
  const todayCacheHitRate =
    todayBilledInput > 0 ? (todayBucket?.cachedInput ?? 0) / todayBilledInput : null;

  const overallPrompt = input.buckets?.prompt ?? 0;
  const overallCached = input.buckets?.cachedInput ?? 0;
  const overallBilledInput = overallPrompt + overallCached;
  const overallCacheHitRate = overallBilledInput > 0 ? overallCached / overallBilledInput : null;

  const streakDays = countStreakDays(byDay, now);

  const currentWeekStart = startOfWeek(now);
  const firstWeekStart = addDays(currentWeekStart, -7 * (HEATMAP_WEEKS - 1));
  const rawWeeks: Array<
    Array<{
      dateKey: string;
      tokens: number;
      turns: number;
      cost: number | null;
      isToday: boolean;
      isFuture: boolean;
    }>
  > = [];
  let maxTokens = 0;

  for (let week = 0; week < HEATMAP_WEEKS; week += 1) {
    const row: (typeof rawWeeks)[number] = [];
    for (let weekday = 0; weekday < HEATMAP_WEEKDAYS; weekday += 1) {
      const date = addDays(firstWeekStart, week * 7 + weekday);
      const dateKey = localDayKey(date);
      const bucket = byDay.get(dateKey);
      const tokens = bucket?.total ?? 0;
      const isFuture = dateKey > todayKey;
      if (!isFuture) maxTokens = Math.max(maxTokens, tokens);
      row.push({
        dateKey,
        tokens,
        turns: bucket?.turns ?? 0,
        cost: bucket?.cost ?? null,
        isToday: dateKey === todayKey,
        isFuture,
      });
    }
    rawWeeks.push(row);
  }

  const weeks: HeatmapCell[][] = rawWeeks.map((row) =>
    row.map((cell) => ({
      ...cell,
      level: cell.isFuture ? 0 : levelFor(cell.tokens, maxTokens),
    })),
  );

  const heatmap: UsageHeatmapData = {
    weeks,
    maxTokens,
    rangeLabel: `${localDayKey(firstWeekStart)} – ${todayKey}`,
  };

  const todayMidnight = new Date(now.getTime());
  todayMidnight.setHours(0, 0, 0, 0);
  const chartDays: DailyUsageBucket[] = [];
  let maxChartDayTokens = 0;
  for (let offset = HISTORY_DAYS - 1; offset >= 0; offset -= 1) {
    const dayKey = localDayKey(addDays(todayMidnight, -offset));
    const day = byDay.get(dayKey) ?? emptyDay(dayKey);
    maxChartDayTokens = Math.max(maxChartDayTokens, day.total);
    chartDays.push(day);
  }

  const tableDays = [...chartDays].reverse().filter((day) => day.total > 0 || day.turns > 0);

  return {
    todayTokens,
    todayTurns,
    todayCost,
    todayCacheHitRate,
    overallCacheHitRate,
    streakDays,
    heatmap,
    chartDays,
    tableDays,
    maxChartDayTokens,
  };
}
