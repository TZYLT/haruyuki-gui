/**
 * The usage section's arithmetic: the total, and the narrowing of one reading.
 *
 * ## Why this module exists
 *
 * The reading crosses three layers (engine receipt, the state a shell holds,
 * page contract), and a decision about what the number *means* is easy to spread
 * across all three: the sum in the transport, the grain in the host, the wording
 * in the page. Then a single change to the meaning is three edits in three
 * files, and the two that were missed are the ones nobody tests. So every such
 * decision is here, and both shells' transports and hosts only consume it.
 *
 * This module lives in the shared page package rather than in either shell for
 * that reason: the desktop window and the editor panel draw the same section
 * from the same reading, and two copies of the sum would eventually print two
 * different totals for one engine.
 *
 * ## The figure is agent-cumulative, and the catalogue says so
 *
 * The reading the main process holds is one agent's ledger roll-up, not one
 * conversation's: the engine's aggregate is filtered by `agent_id`, and a
 * conversation page that printed it as "this conversation" would be stating a
 * scope the receipt never had. The page therefore states the agent's cumulative
 * usage, and the sentences that say so are the catalogue's: `usage.total` names
 * the agent, and the empty arm says that no reading has answered yet -- the one
 * fact `never-read` supports -- rather than claiming the agent used nothing.
 *
 * If the upstream terminal client's comparison changes that grain, the keys to
 * change are those sentences rather than a constant here: this module carries no
 * grain it cannot draw.
 *
 * ## The total, and why `reasoning` is not in it
 *
 * `total = prompt + cachedInput + cacheWrite + completion`.
 *
 * `reasoning` is a subset of `completion`, not a fourth bucket, so adding it
 * would count those tokens twice. The formula matches the engine's own context
 * figure on real frames: `context_tokens == total_tokens == prompt + cached +
 * cacheWrite + completion`. The counter list is the contract's
 * `USAGE_BUCKET_NAMES`, one array for both the total and the composition, so the
 * two cannot name different buckets.
 *
 * ## The buckets cross to the page, and the total is still this module's
 *
 * The page draws the composition of the figure, so the four buckets cross with
 * the total -- and the total stays the only sum in the system. Sending the parts
 * and letting the page add them would be a second arithmetic that could disagree
 * with the first, and there would be no way to tell which one the reader was
 * looking at. `cost` crosses for the same reason: the engine's own money estimate
 * is a reading, not something this layer or the page could compute.
 */

import type { UsageState } from "./contract.js";

/** Engine-reported USD breakdown across billing buckets. */
export interface UsageCostBreakdown {
  readonly input: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly output: number;
  readonly total: number;
}

/** One hourly ledger bucket emitted by `usage.aggregate`. */
export interface UsageHourlyBucket {
  readonly tsHour: string;
  readonly turns: number;
  readonly steps: number;
  readonly prompt: number;
  readonly cachedInput: number;
  readonly cacheWrite: number;
  readonly completion: number;
  readonly reasoning: number;
  readonly wallMs: number;
  readonly apiMs: number;
  readonly cost: UsageCostBreakdown | null;
}

/** The counters this module needs from one reading. */
export interface UsageCounterReading {
  readonly prompt: number;
  readonly cachedInput: number;
  readonly cacheWrite: number;
  readonly completion: number;
  /** Read so a test can prove it is not added; never part of the total. */
  readonly reasoning: number;
  /**
   * The engine's own money estimate for the reading, or `null`.
   *
   * The engine omits the split when it has no price for the model, so `null` is
   * "not priced" rather than "free". It is not a counter and takes no part in
   * {@link usageTotalOf}: tokens and money are two units, and one total cannot be
   * the sum of both.
   */
  readonly cost: number | null;
  readonly turns?: number;
  readonly steps?: number;
  readonly wallMs?: number;
  readonly apiMs?: number;
  readonly costBreakdown?: UsageCostBreakdown | null;
}

/**
 * One reading as it crossed the bridge, narrowed by the transport.
 *
 * The three arms are the store's, not this module's invention: a failed read
 * carries the engine's own sentence, and `never-read` is a distinct fact from an
 * all-zero reading. This module maps them to the page's arms and never folds a
 * failure into a zero.
 */
export type UsageSnapshot =
  | { readonly status: "never-read"; readonly agentId: string }
  | {
      readonly status: "read";
      readonly agentId: string;
      readonly totals: UsageCounterReading;
      readonly hourlyBuckets?: readonly UsageHourlyBucket[];
    }
  | { readonly status: "failed"; readonly agentId: string; readonly message: string };

/** What the host injects: the arm the page draws. */
export interface UsagePresentation {
  /** The arm the page draws. `hidden` until the transport holds a reading. */
  readonly usage: UsageState;
}

/**
 * Sum one agent's reading.
 *
 * The four billed buckets only: see the module note for why `reasoning` is
 * excluded.
 *
 * @param totals the counters one reading carried
 * @returns the total tokens the page draws
 */
export function usageTotalOf(totals: UsageCounterReading): number {
  return totals.prompt + totals.cachedInput + totals.cacheWrite + totals.completion;
}

/**
 * Map one bridge reading to the page's arm.
 *
 * `null` is the transport's "nothing to draw": either the channel is not there
 * or the answer was not a reading. That is `hidden`, never `empty`, because the
 * section has not earned a place on the page until a reading exists.
 *
 * @param snapshot the narrowed reading, or `null`
 * @returns the page's arm
 */
export function usagePresentationOf(snapshot: UsageSnapshot | null): UsagePresentation {
  if (snapshot === null) {
    return { usage: { status: "hidden" } };
  }

  if (snapshot.status === "never-read") {
    // The engine has not answered for this agent yet. This is not zero usage, so
    // it draws the page's "no reading" arm and no figure.
    return { usage: { status: "empty" } };
  }

  if (snapshot.status === "failed") {
    // The engine's own sentence is the detail: it is the only text that can say
    // why the read was refused, and the page offers a retry beside it.
    return { usage: { status: "error", detail: snapshot.message } };
  }

  const hasExtended =
    snapshot.totals.turns !== undefined ||
    snapshot.totals.steps !== undefined ||
    snapshot.totals.wallMs !== undefined ||
    snapshot.totals.apiMs !== undefined ||
    snapshot.totals.costBreakdown !== undefined ||
    (snapshot.hourlyBuckets !== undefined && snapshot.hourlyBuckets.length > 0);

  return {
    usage: {
      status: "ready",
      total: usageTotalOf(snapshot.totals),
      // The aggregate is a roll-up, not a per-run selection. The reading never
      // claimed either way, and no surface draws the scope today, so it says
      // nothing rather than guessing.
      includesPerRun: null,
      // The same reading, kept split: the page draws the composition and never
      // adds these up itself. Sending the four is what makes the bar and the
      // total one claim -- both are this module's arithmetic, done once.
      buckets: {
        prompt: snapshot.totals.prompt,
        cachedInput: snapshot.totals.cachedInput,
        cacheWrite: snapshot.totals.cacheWrite,
        completion: snapshot.totals.completion,
      },
      // `null` when the engine did not price the reading, so the page draws no
      // cost row at all rather than a zero it would have to explain.
      cost: snapshot.totals.cost,
      ...(snapshot.totals.turns !== undefined ? { turns: snapshot.totals.turns } : {}),
      ...(snapshot.totals.steps !== undefined ? { steps: snapshot.totals.steps } : {}),
      ...(hasExtended ? { reasoning: snapshot.totals.reasoning } : {}),
      ...(snapshot.totals.wallMs !== undefined ? { wallMs: snapshot.totals.wallMs } : {}),
      ...(snapshot.totals.apiMs !== undefined ? { apiMs: snapshot.totals.apiMs } : {}),
      ...(snapshot.totals.costBreakdown !== undefined
        ? { costBreakdown: snapshot.totals.costBreakdown }
        : {}),
      ...(snapshot.hourlyBuckets !== undefined && snapshot.hourlyBuckets.length > 0
        ? { hourlyBuckets: snapshot.hourlyBuckets }
        : {}),
    },
  };
}
