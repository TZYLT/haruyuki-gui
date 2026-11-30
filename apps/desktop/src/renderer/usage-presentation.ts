/**
 * The usage section's one place for its meaning: the grain, the total, and the
 * copy the page draws with.
 *
 * ## Why this module exists
 *
 * The reading crosses three layers (engine receipt, main process state, page
 * contract), and a decision about what the number *means* is easy to spread
 * across all three: the sum in the transport, the grain in the host, the wording
 * in the page. Then a single change to the meaning is three edits in three
 * files, and the two that were missed are the ones nobody tests. So every such
 * decision is here, and the transport and the host only consume it.
 *
 * ## The grain is agent-cumulative, and that is a temporary decision
 *
 * The reading the main process holds is one agent's ledger roll-up, not one
 * conversation's: the engine's aggregate is filtered by `agent_id`, and a
 * conversation page that printed it as "this conversation" would be stating a
 * scope the receipt never had. The page therefore states the agent's cumulative
 * usage.
 *
 * This grain is recorded as {@link USAGE_GRAIN} rather than written into the
 * page: the upstream terminal client is the authority on how the figure is
 * labelled and scoped, and its reading has not been compared yet. When it lands,
 * this constant and {@link USAGE_COPY} are the two things to change.
 *
 * The page component itself has no grain row today; its copy keys are listed in
 * {@link USAGE_COPY} and the locale owner words them. In particular, the key
 * behind the `never-read` arm still reads as a conversation scope and has to be
 * reworded to the agent scope by whoever owns the catalogue.
 *
 * ## The total, and why `reasoning` is not in it
 *
 * `total = prompt + cachedInput + cacheWrite + completion`.
 *
 * `reasoning` is a subset of `completion`, not a fourth bucket, so adding it
 * would count those tokens twice. The formula matches the engine's own context
 * figure on real frames: `context_tokens == total_tokens == prompt + cached +
 * cacheWrite + completion`. The counter list is a constant so a test can pin it
 * and a later grain change edits one array.
 */

import type { UsageState } from "@haruyuki/ui";

/** The scope this build labels the figure with. Temporary until upstream is compared. */
export type UsageGrain = "agent";

/** One agent's cumulative usage, not one conversation's. */
export const USAGE_GRAIN: UsageGrain = "agent";

/**
 * The counters that make up the total, in receipt order.
 *
 * `reasoning` is deliberately absent: it is already counted inside `completion`.
 * The engine's context figure agrees with exactly this sum on a real frame.
 */
export const USAGE_TOTAL_COUNTERS = ["prompt", "cachedInput", "cacheWrite", "completion"] as const;

/** The counters this module needs from one reading. */
export interface UsageCounterReading {
  readonly prompt: number;
  readonly cachedInput: number;
  readonly cacheWrite: number;
  readonly completion: number;
  /** Read so a test can prove it is not added; never part of the total. */
  readonly reasoning: number;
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
  | { readonly status: "read"; readonly agentId: string; readonly totals: UsageCounterReading }
  | { readonly status: "failed"; readonly agentId: string; readonly message: string };

/**
 * The i18n keys the page draws with.
 *
 * Listed here so the copy the section depends on is one table rather than
 * literals in the host: the locale files own the wording, this module owns which
 * keys the section needs. No key for an agent scope exists yet; see the module
 * note.
 */
export const USAGE_COPY = {
  heading: "page.context.usage.heading",
  total: "page.context.usage.total",
  empty: "page.context.usage.empty",
  emptyHint: "page.context.usage.emptyHint",
  error: "page.context.usage.error",
  tokens: "page.context.unit.tokens",
} as const;

/** What the host injects, plus the two decisions above it. */
export interface UsagePresentation {
  /** The arm the page draws. `hidden` until the transport holds a reading. */
  readonly usage: UsageState;
  /** The scope the number is stated in. */
  readonly grain: UsageGrain;
  /** The keys the page draws the section with. */
  readonly copy: typeof USAGE_COPY;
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
 * @returns the page's arm and the two decisions beside it
 */
export function usagePresentationOf(snapshot: UsageSnapshot | null): UsagePresentation {
  if (snapshot === null) {
    return { usage: { status: "hidden" }, grain: USAGE_GRAIN, copy: USAGE_COPY };
  }

  if (snapshot.status === "never-read") {
    // The engine has not answered for this agent yet. This is not zero usage, so
    // it draws the page's "no reading" arm and no figure.
    return { usage: { status: "empty" }, grain: USAGE_GRAIN, copy: USAGE_COPY };
  }

  if (snapshot.status === "failed") {
    // The engine's own sentence is the detail: it is the only text that can say
    // why the read was refused, and the page offers a retry beside it.
    return {
      usage: { status: "error", detail: snapshot.message },
      grain: USAGE_GRAIN,
      copy: USAGE_COPY,
    };
  }

  return {
    usage: {
      status: "ready",
      total: usageTotalOf(snapshot.totals),
      // The aggregate is a roll-up, not a per-run selection. The page's scope row
      // answers "does this include per-run turns", which this reading never
      // claimed either way, so it says nothing rather than guessing.
      includesPerRun: null,
    },
    grain: USAGE_GRAIN,
    copy: USAGE_COPY,
  };
}
