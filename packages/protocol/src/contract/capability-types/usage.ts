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
  UsageCost,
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
 * build may reconstruct. The counters are the same ones `totals` reports, added
 * up over that one hour.
 *
 * This is not a run: `buckets` is the hourly breakdown and `runs` is the per-run
 * one, and a response may carry either, both, or neither.
 */
export interface UsageAggregateBucket {
  readonly tsHour: string;
  readonly turns: number;
  readonly prompt: number;
  readonly wallMs: number;
  readonly apiMs: number;
  readonly cost: UsageCost;
}

export interface UsageAggregateOutput {
  /** Totals over every row that matched the filters (not just `runs`). */
  readonly totals: UsageAggregateTotals;
  /**
   * Per-run totals, one entry per run; empty when no filter selects runs.
   *
   * A read narrowed by `run_id` answers one run here, and that run may carry an
   * all-zero entry: a run that spent nothing is reported, not omitted.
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
