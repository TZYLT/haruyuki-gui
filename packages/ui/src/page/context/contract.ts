/**
 * The context page's reading and its injection boundary.
 *
 * ## Where the numbers come from
 *
 * This page reads nothing. A host subscribes to the context view, decides
 * whether it has one, and hands the answer here; the usage section and the
 * compaction entry are injected the same way. The types in this module are
 * therefore the page's *inputs*: what a shell must supply for the four sections
 * to be drawn honestly.
 *
 * ## What is deliberately not a field of its own
 *
 * Every figure is named after the protocol's `ContextView`, and nothing about
 * where a ceiling came from is re-derived here: the source is the view's own
 * closed set, so a second vocabulary cannot appear between the data layer and
 * the screen.
 *
 * One shape is relaxed on purpose. `parts` is accepted as partial even though
 * `ContextView` declares all three counts: the value crosses a process boundary
 * as JSON, where a key a host cannot read is dropped rather than widened, and a
 * host that omitted a key must not be answered with a zero. Accepting the
 * partial shape is what lets the page *name* the component it was not given;
 * demanding the full one would force the host to fill the gap, and zero and "not
 * reported" are different facts.
 */

import type { ContextView } from "@haruyuki/protocol";

import type { ContextCopyOverrides } from "./copy.js";
import type { ContextMemfsState } from "./memfs.js";
import type { ContextPendingState } from "./pending.js";
import type { ContextQuotaState } from "./quota.js";

/** The three estimated components, in the order the page reads them. */
export const CONTEXT_PART_NAMES = ["system", "tools", "messages"] as const;

/** One component of the three-way estimate. */
export type ContextPartName = (typeof CONTEXT_PART_NAMES)[number];

/**
 * The four billed buckets the usage total is the sum of, in receipt order.
 *
 * They are the usage receipt's own counters, and they are mutually exclusive:
 * `total = prompt + cachedInput + cacheWrite + completion`. `reasoning` is not
 * among them because it is part of `completion`, so a fifth bucket would count
 * those tokens twice.
 */
export const USAGE_BUCKET_NAMES = ["prompt", "cachedInput", "cacheWrite", "completion"] as const;

/** One billed bucket. */
export type UsageBucketName = (typeof USAGE_BUCKET_NAMES)[number];

/**
 * The four buckets as a reading can contain them.
 *
 * Partial for the same reason the three parts are: the value crossed a process
 * boundary as JSON, and a key a host could not read is absent rather than zero.
 */
export type UsageBucketsReading = Partial<Record<UsageBucketName, number>>;

/**
 * The three-way estimate as a report can actually contain it.
 *
 * Each name is the protocol's; a component the report did not carry is absent,
 * never zero.
 */
export type ContextPartsReading = Partial<Record<ContextPartName, number>>;

/**
 * A context view whose parts may be partial.
 *
 * `Omit` plus a widened `parts` rather than a fresh interface: every field the
 * protocol has keeps the protocol's own name and shape, so one that moved there
 * would fail to compile here instead of drifting into a second vocabulary.
 *
 * The widening is not a claim that core produces a partial group -- its reader
 * answers all three or `null` -- but that this value crossed a process boundary
 * as JSON, where a key a host cannot read is dropped rather than widened. A
 * dropped key is then named by the page instead of being drawn as a zero.
 *
 * ## Two absences, two fields
 *
 * "The ceiling is unknown" and "the breakdown was not reported" are separate
 * facts and are carried by separate fields, never by one shared sentinel:
 * `limit === null` says no layer supplied a window, while `parts === null` says
 * the report carried no three-way estimate. A real report does one without the
 * other -- the engine's compaction-path usage rows carry token figures with no
 * breakdown at all -- so collapsing both into `null` would make the page unable
 * to say which one it is looking at.
 *
 * ## What `tokens` means
 *
 * `tokens` is the engine's own figure for the step, not a claim of precise
 * occupancy: it also counts output and cache reads, and a turn may report it
 * more than once. The page therefore presents it as the engine's report and
 * never derives "remaining room" from it by subtraction.
 */
export type ContextPageView = Omit<ContextView, "parts"> & {
  readonly parts: ContextPartsReading | null;
};

/**
 * What the page has to draw, as one closed set.
 *
 * `empty` is its own arm rather than "ready with zero figures": a conversation
 * that has reported nothing yet deserves an explanation, and drawing a bar at
 * zero would say it is full of nothing.
 *
 * `unavailable` is likewise separate from `error`: an error is a read that
 * failed and can be retried, while unavailable is a surface that cannot read
 * this at all. Neither draws a number.
 */
export type ContextReading =
  | { readonly status: "loading" }
  | { readonly status: "empty" }
  | { readonly status: "error"; readonly detail: string }
  | { readonly status: "unavailable" }
  | { readonly status: "ready"; readonly view: ContextPageView };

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

/**
 * The usage section's state.
 *
 * `hidden` is the first arm and the default a host should choose when the
 * capability behind this section is not ready: the entry is then not drawn at
 * all, which is the required treatment instead of a disabled control or a
 * "coming soon" line.
 *
 * `total` is the engine's own receipt for the conversation -- not a sum this page
 * could compute. A turn may report usage more than once (a tool turn does), and
 * adding those frames would produce a figure no report ever contained; the host
 * that reads them owns which one is the total, and this page only draws it.
 *
 * `buckets` and `cost` are optional on the ready arm because they are a *finer*
 * reading of the same receipt, not a second one. A host that can only read the
 * aggregate still draws the total, which is the figure the section exists for;
 * one that read the buckets adds the composition, and one that read a price adds
 * the estimate. Neither ever replaces `total`: a page that summed the buckets
 * itself could print a figure the engine never sent.
 */
export type UsageState =
  | { readonly status: "hidden" }
  | { readonly status: "loading" }
  | { readonly status: "empty" }
  | { readonly status: "error"; readonly detail: string }
  | {
      readonly status: "ready";
      /** The aggregate the engine's usage receipt reported. */
      readonly total: number;
      /**
       * Whether the total already includes per-run figures.
       *
       * `null` when the host cannot say. Nothing draws it today: the only
       * producer always sent `null`, so the scope row it fed was unreachable in
       * production and was removed with its three catalogue keys. The field stays
       * at the boundary rather than being dropped, so a host that can answer is
       * not silently stripped of the fact; no surface prints it yet.
       */
      readonly includesPerRun: boolean | null;
      /**
       * The four billed buckets whose sum is {@link total}.
       *
       * Absent when the host read only the aggregate. The page draws the
       * composition from these and never adds them: the number and the bar must
       * stay one claim, and the host is the layer that made the sum.
       */
      readonly buckets?: UsageBucketsReading;
      /**
       * The engine's own money estimate for the reading.
       *
       * Absent or `null` when the engine did not price this reading; a measured
       * `0` is treated the same way by {@link costToShow}. The page never draws
       * a cost row it was not given, and never derives one from tokens.
       */
      readonly cost?: number | null;
      /** Total conversational turns in the aggregate ledger rows. */
      readonly turns?: number;
      /** Total model calls across those turns. */
      readonly steps?: number;
      /** Reasoning tokens (a subset of `completion`, never added to `total`). */
      readonly reasoning?: number;
      /** Wall-clock milliseconds spent across the aggregate rows. */
      readonly wallMs?: number;
      /** Model API milliseconds spent across the aggregate rows. */
      readonly apiMs?: number;
      /** Per-bucket USD cost breakdown when priced by the engine. */
      readonly costBreakdown?: UsageCostBreakdown | null;
      /** Sparse local-hour ledger buckets (`YYYY-MM-DDTHH`) for heatmap & history. */
      readonly hourlyBuckets?: readonly UsageHourlyBucket[];
    };

/** The compaction entry's action, injected so the page starts no compaction. */
export interface ContextCompactionEntry {
  /** Open the delivered compaction panel for the conversation this page shows. */
  open(): void;
}

/**
 * Whether this tab was opened for a conversation it can name.
 *
 * `none` is the state a row that could vouch for no conversation opens: the page
 * has nothing to report *about a conversation*, and saying "no figures yet"
 * would claim there is one. The sections scoped to the agent -- the cost -- are
 * the figures such a tab can still state, and `none` is what lets the page draw
 * them without naming or inventing a conversation.
 *
 * Optional because it is a statement about the target, not part of the reading:
 * a host that does not state it is one that only opens this page for a named
 * conversation, which is every host before this arm existed.
 */
export type ContextConversation = "named" | "none";

/**
 * Everything a host must supply for this page.
 *
 * `retry` is optional because a host with no re-read has nothing to offer: the
 * error block then carries the engine's own text and no button that would do
 * nothing.
 *
 * Three members are optional because they are sections a host may not have a
 * route to: `quota` is the ChatGPT plan usage read, `pending` is the
 * conversation's registered-but-unapplied report, and `copy` is the replacement
 * wording for the two sections the shared catalogue does not cover yet. An absent
 * one is the section's `hidden` arm - the section is not drawn at all - which is
 * the required treatment for a capability this host cannot reach, and it keeps a
 * shell that has not wired the route compiling instead of forcing it to state a
 * reading it does not have.
 */
export interface ContextPageInjection {
  readonly reading: ContextReading;
  readonly usage: UsageState;
  /** The ChatGPT plan quota section; absent means the host has no route to it. */
  readonly quota?: ContextQuotaState;
  /** The registered-but-unapplied changes of this conversation; absent means hidden. */
  readonly pending?: ContextPendingState;
  /** The agent's memory statistics; absent means the section is not drawn. */
  readonly memfs?: ContextMemfsState;
  /** Replacement sentences for the quota and pending sections, by key. */
  readonly copy?: ContextCopyOverrides;
  /** `null` hides the compaction entry, for a host whose capability is not ready. */
  readonly compaction: ContextCompactionEntry | null;
  /** Whether the tab names a conversation; absent means it does. */
  readonly conversation?: ContextConversation;
  readonly retry?: () => void;
}

/**
 * A section a request may ask the page to land on.
 *
 * A closed set rather than a string: the page can only land where it draws
 * something, and an unknown name would be a request it silently ignores -- so
 * the value is checked by the compiler instead of being discovered as a no-op.
 */
export type ContextPageSection = "usage";

/** The params a host persists for one context tab. */
export type ContextPageParams = {
  /** The conversation this tab reads; absent means "whatever the window shows". */
  readonly conversationId?: string;
  /**
   * Where to land when the tab opens.
   *
   * Absent means "start at the top and leave the reader where they are". A
   * request that names a section asks the page to bring it into view and take
   * focus there, which is what makes a command such as "show me the usage"
   * reach the section instead of only opening the tab.
   */
  readonly section?: ContextPageSection;
};

/** The prefix of the usage section's element id. */
export const CONTEXT_USAGE_SECTION_ID = "context-usage";

/**
 * The usage section's element id, scoped to one page instance.
 *
 * A constant would be simpler, but this page may be open twice -- two
 * conversations in two panes -- and two elements sharing one id leave
 * `getElementById`, a fragment link and the accessibility tree resolving to
 * whichever mounted first. The instance id is the page's only stable name for
 * itself, so the anchor is scoped by it and stays the same across a remount.
 *
 * @param instanceId the frame's id for this page instance
 * @returns the section's id
 */
export function contextUsageSectionId(instanceId: string): string {
  return `${CONTEXT_USAGE_SECTION_ID}-${instanceId}`;
}

/**
 * The instance key a host uses to focus an existing tab instead of opening a
 * second one.
 *
 * Every params shape names an instance, so this never returns `null`: a tab with
 * no conversation follows the window, and two "whatever the window shows"
 * requests are one tab rather than two. The window's key is marked so it cannot
 * collide with an engine-provided id.
 *
 * @param params the page's own params, without the tab's routing key
 * @returns the instance key
 */
export function contextInstanceKey(params: Partial<ContextPageParams>): string {
  const conversationId =
    typeof params.conversationId === "string" && params.conversationId !== ""
      ? params.conversationId
      : null;

  return conversationId ?? "\u0000window#context";
}

/**
 * The share to draw, or `null` when there is no ceiling to be a share of.
 *
 * The ratio is computed from the two figures the page prints, `tokens / limit`,
 * rather than read from the view's own `percentage` field. That is a deliberate
 * trade: the field would be a third number the page cannot check, while the
 * division lets the reader verify the share against the two numbers beside it,
 * and it makes the strip impossible to drive from the three-part estimate -- a
 * view whose percentage was derived from the estimate's sum still draws the
 * engine's own ratio.
 *
 * The guard is here rather than at the call site because it is the page's most
 * important honesty rule: no ceiling means no percentage, and no measured total
 * means no percentage either. A ceiling of zero is not a ceiling to divide by,
 * so it is treated as absent.
 *
 * @param view the reading to inspect
 * @returns the percentage to display, or `null`
 */
export function shareToShow(view: ContextPageView): number | null {
  if (view.limit === null || view.tokens === null) return null;
  if (!Number.isFinite(view.limit) || view.limit <= 0) return null;
  if (!Number.isFinite(view.tokens) || view.tokens < 0) return null;

  return (view.tokens / view.limit) * 100;
}

/**
 * A share as the page and the context chip both print it.
 *
 * One decimal, rounded here rather than in a message: the ICU number format has
 * no portable way to pin a maximum fraction length, and a share that rendered as
 * `2.3163%` on one surface and `2.3%` on the other would be two claims about one
 * measurement.
 *
 * This is the package's only rounding rule for a share. The chip imports it
 * instead of rounding on its own, so the two texts are equal by construction
 * rather than by two copies that happen to agree today.
 *
 * The value is deliberately not clipped to 100. A reading over its ceiling has
 * to reach the reader as it is -- `125%` is the figure that explains what
 * happened -- so the clip belongs to whatever draws the strip, never to the
 * number.
 *
 * @param value a share in percent, possibly above 100
 * @returns the figure to print
 */
export function printedPercent(value: number): number {
  return Math.round(value * 10) / 10;
}

/** @param value a raw count @returns whether it is a usable figure */
function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/**
 * One component's figure, or `null` when it was not reported.
 *
 * @param parts the estimate
 * @param name the component to read
 * @returns its count, or `null`
 */
export function partFigure(
  parts: ContextPartsReading | null,
  name: ContextPartName,
): number | null {
  const value = parts?.[name];

  return isCount(value) ? value : null;
}

/**
 * One component's share of the reported total, in percent.
 *
 * This is a ratio against `tokens` -- the engine's own figure for the step -- and
 * never against the sum of the three. The three do not add up to that total (the
 * total also carries output and cache reads, and the difference is not even
 * consistently positive), so a share computed from their sum would be a
 * percentage of a number that does not exist.
 *
 * The stacked bar in the parts section is drawn from exactly these shares, which
 * is why the rule is stated once, here: the number beside a component and the
 * width of its slice are one computation, and a bar scaled to the sum would put
 * two different denominators on one screen.
 *
 * @param total the engine-reported total, when it reported one
 * @param figure the component's estimate
 * @returns the share to display, or `null` when either figure is unusable
 */
export function partShareOf(total: number | null, figure: number | null): number | null {
  if (!isCount(total) || total <= 0) return null;
  if (figure === null || !isCount(figure)) return null;

  return (figure / total) * 100;
}

/**
 * One billed bucket's figure, or `null` when the reading did not carry it.
 *
 * Same rule as {@link partFigure}: an absent key is named, never zeroed. A host
 * that read only the aggregate leaves all four absent, which is why the page
 * asks this rather than indexing `buckets` and coercing.
 *
 * @param buckets the bucket reading, when the host sent one
 * @param name the bucket to read
 * @returns its count, or `null`
 */
export function bucketFigure(
  buckets: UsageBucketsReading | null | undefined,
  name: UsageBucketName,
): number | null {
  const value = buckets?.[name];

  return isCount(value) ? value : null;
}

/** The currency symbol the engine's cost figures are already denominated in. */
export const USAGE_COST_CURRENCY = "$";

/** The step the engine's cost figures are reported at: one cent. */
export const USAGE_COST_STEP = 0.01;

/**
 * The cost figure to draw, or `null` when there is none to draw.
 *
 * Two absences are folded into one answer here, deliberately: the engine omits
 * `cost` when it has no price for the model, and it reports `0` when the reading
 * was priced at nothing. Both mean "there is no money figure to show", and both
 * are answered by *drawing nothing* -- which is what makes the fold honest. It
 * chooses between a number and a sentence, never between two numbers, so no
 * reader is shown a figure that the engine did not report.
 *
 * @param cost the reading's cost, when it carried one
 * @returns the figure to print, or `null` when the row should not exist
 */
export function costToShow(cost: number | null | undefined): number | null {
  if (typeof cost !== "number" || !Number.isFinite(cost) || cost <= 0) return null;

  return cost;
}

/**
 * Format a cost figure the way the engine already writes one.
 *
 * Two decimals, and a figure below half a cent printed as `<0.01` rather than
 * rounded to `0.00`: "spent almost nothing" and "spent nothing" are different
 * facts about a receipt, and the second one is what a reader would take away from
 * a `$ 0.00`. The symbol and the step are constants rather than parameters
 * because the engine owns both; a second currency here would be this page's
 * invention.
 *
 * @param value the figure to print, already positive
 * @returns the formatted amount
 */
export function costText(value: number): string {
  if (value > 0 && value < USAGE_COST_STEP / 2) {
    return `${USAGE_COST_CURRENCY} <${USAGE_COST_STEP.toFixed(2)}`;
  }

  return `${USAGE_COST_CURRENCY} ${value.toFixed(2)}`;
}
