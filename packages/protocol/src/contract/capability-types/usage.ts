/**
 * Capability IO for the `usage` family.
 *
 * `usage.aggregate` folds ledger rows into totals, one entry per hour and one
 * entry per run; `usage.chatgpt` reads the subscription windows, which is a
 * different shape on purpose (windows and credits, not tokens).
 */

import type {
  ChatGPTUsageReadErrorPayload,
  ChatGPTUsageReadTarget,
  ChatGPTUsageSnapshotPayload,
  UsageAggregateRun,
  UsageAggregateTotals,
} from "./engine-domain.js";

export interface UsageAggregateInput {
  readonly agent_id: string;
  readonly from?: string;
  readonly run_id?: string;
  readonly session_id?: string;
  readonly to?: string;
}

export interface UsageChatgptInput {
  readonly target: ChatGPTUsageReadTarget;
  readonly provider_name?: string;
  readonly force_refresh?: boolean;
}

/**
 * One hour of the aggregate: the ledger rows whose hour key is `tsHour`.
 *
 * `tsHour` is the engine's own hour key (`YYYY-MM-DDTHH`, with no minutes and no
 * zone), so it is a label the response is grouped by rather than an instant this
 * build may reconstruct.
 *
 * The counters are the totals' own set, not a subset of it: a bucket reports the
 * same ten counters `totals` reports, added up over one hour, so this row extends
 * {@link UsageAggregateTotals} rather than restating the list. A counter that
 * came to zero is reported as `0` and never dropped, so an hour that spent
 * nothing still carries all ten keys.
 *
 * This is not a run: `buckets` is the hourly breakdown and `runs` is the per-run
 * one, and a response may carry either, both, or neither.
 */
export interface UsageAggregateBucket extends UsageAggregateTotals {
  readonly tsHour: string;
}

export interface UsageAggregateOutput {
  /** Totals over every row that matched the filters (not just `runs`). */
  readonly totals: UsageAggregateTotals;
  /**
   * Per-run totals, one entry per run; empty when no run matched.
   *
   * An entry is matched against the ledger row's own run id, and the current
   * ledger format records a session id but no run id, so a `run_id` filter
   * matches nothing and this list is empty in practice. That is reported as it
   * is: the hourly `buckets` is where the rows actually are, and an empty list
   * here is not a breakdown this build failed to read.
   */
  readonly runs: readonly UsageAggregateRun[];
  /**
   * Hourly totals, oldest hour first; empty when no row matched.
   *
   * Empty is a legitimate answer - the same read both filters and time bounds
   * may match nothing - so a caller must not read "no buckets" as a failure.
   */
  readonly buckets: readonly UsageAggregateBucket[];
}

export interface UsageChatgptOutput {
  readonly target: ChatGPTUsageReadTarget;
  readonly usage?: ChatGPTUsageSnapshotPayload;
  readonly error?: ChatGPTUsageReadErrorPayload;
}

export interface UsageIo {
  readonly "usage.aggregate": {
    readonly input: UsageAggregateInput;
    readonly output: UsageAggregateOutput;
  };
  readonly "usage.chatgpt": {
    readonly input: UsageChatgptInput;
    readonly output: UsageChatgptOutput;
  };
}
