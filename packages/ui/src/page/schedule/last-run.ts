/**
 * The one classification of a task's last finished run.
 *
 * The engine records two outcome spellings on a task, and neither alone answers
 * the row's question. The authoritative terminal outcome (`last_outcome_v2`)
 * knows `success`, but an older record does not carry it at all. The legacy
 * `last_run_outcome` enum predates it and records `null` for a success -- and for
 * a cancelled run too, because it could not express either. So this module reads
 * both, in one order, and the row has four words to say.
 *
 * The mapping, in the order it is applied:
 *
 * | authoritative outcome | legacy outcome | state     |
 * |-----------------------|----------------|-----------|
 * | `success`             | any            | `success` |
 * | `skipped`             | any            | `skipped` |
 * | `failed` / `timeout`  | any            | `failed`  |
 * | `cancelled`           | any            | `none`    |
 * | absent                | `failed`       | `failed`  |
 * | absent                | `skipped`      | `skipped` |
 * | absent                | anything else  | see below |
 *
 * "See below" is the one legacy case that needs a decision: the legacy enum
 * writes nothing for a success, so a timestamp with no outcome is a success by
 * that enum's own rule, and the row draws it as one. `none` is reserved for a
 * record with no run at all -- no timestamp, no outcome. A cancelled run is
 * `none` rather than `failed` on purpose: the run was stopped, not refused, and
 * the engine's own reason travels beside the state either way.
 */

import type { SchedulePageLastRun, SchedulePageLastRunState } from "./types.js";

/**
 * Classify one projected last run into the four states a row draws.
 *
 * @param lastRun the projection, or `null` when the record carried no run
 * @returns the state the row states
 */
export function scheduleLastRunStateOf(
  lastRun: SchedulePageLastRun | null | undefined,
): SchedulePageLastRunState {
  if (lastRun === null || lastRun === undefined) return "none";

  const outcome = lastRun.outcome;

  if (outcome === "success") return "success";
  if (outcome === "skipped") return "skipped";
  if (outcome === "failed" || outcome === "timeout") return "failed";
  if (outcome === "cancelled") return "none";

  const legacy = lastRun.legacyOutcome;

  if (legacy === "failed") return "failed";
  if (legacy === "skipped") return "skipped";
  if (legacy === "queued" || legacy === "missed") return "none";

  // The legacy enum records nothing for a success; a timestamp is the trace it
  // leaves. No timestamp and no outcome is the record of a task that never ran.
  return lastRun.at === null ? "none" : "success";
}
