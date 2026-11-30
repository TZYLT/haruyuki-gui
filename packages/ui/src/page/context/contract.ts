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
 * `ContextView` declares all three counts, because the engine expands the three
 * `context*_tokens` fields conditionally: a report can arrive with two of them.
 * Accepting the partial shape is what lets the page *name* the missing
 * component; demanding the full one would force the host to fill the gap with a
 * zero, and zero and "not reported" are different facts.
 */

import type { ContextView } from "@haruyuki/protocol";

/** The three estimated components, in the order the page reads them. */
export const CONTEXT_PART_NAMES = ["system", "tools", "messages"] as const;

/** One component of the three-way estimate. */
export type ContextPartName = (typeof CONTEXT_PART_NAMES)[number];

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
 * `missingParts` is the single addition, and it is added because the protocol
 * cannot express it -- a filled-in zero and a measured zero are the same number
 * there; see that field's own note.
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
  /**
   * The components the data layer did not report, when it says which ones.
   *
   * Optional because a host that omits an unreported component instead of
   * filling it leaves nothing to correct, and the page can read the absence
   * from `parts` itself. A host that *does* fill the gap has to answer here:
   * a zero written by the engine and a zero the engine measured are the same
   * number in `parts`, so only the layer that filled it can tell the page
   * which one it is drawing.
   */
  readonly missingParts?: readonly ContextPartName[];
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
       * `null` when the host cannot say: the page then states nothing about the
       * scope rather than guessing it.
       */
      readonly includesPerRun: boolean | null;
    };

/** The compaction entry's action, injected so the page starts no compaction. */
export interface ContextCompactionEntry {
  /** Open the delivered compaction panel for the conversation this page shows. */
  open(): void;
}

/**
 * Everything a host must supply for this page.
 *
 * `retry` is optional because a host with no re-read has nothing to offer: the
 * error block then carries the engine's own text and no button that would do
 * nothing.
 */
export interface ContextPageInjection {
  readonly reading: ContextReading;
  readonly usage: UsageState;
  /** `null` hides the compaction entry, for a host whose capability is not ready. */
  readonly compaction: ContextCompactionEntry | null;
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

/** @param value a raw count @returns whether it is a usable figure */
function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/**
 * The components the report did not carry.
 *
 * An absent component is named rather than zeroed: a bar drawn from a zero
 * would say the engine measured nothing, which is a different statement from
 * "the engine did not report it". Real reports do this -- a compaction-path usage
 * row carries a token figure but no breakdown at all -- so "no breakdown" has to
 * be a drawable state rather than an impossibility.
 *
 * @param parts the estimate, possibly partial, possibly absent
 * @returns the missing names, in reading order
 */
export function missingParts(parts: ContextPartsReading | null): ContextPartName[] {
  return CONTEXT_PART_NAMES.filter((name) => !isCount(parts?.[name]));
}

/**
 * The components this view did not report, trusting the layer that knows.
 *
 * `parts` alone cannot answer this question. A data layer that fills an
 * unreported component with `0` -- the engine does exactly that for a report
 * that named only some of the three -- leaves a measured zero and a fabricated
 * zero looking identical, so a page that read absence from the figure would
 * print "0" where the engine said nothing. Only the layer that did the filling
 * can say which zero is a gap, and `missingParts` on the view is where it says
 * it.
 *
 * The fallback is for a host that omits an unreported component instead of
 * zeroing it: there the absence is already in `parts`, and the answer is exact.
 *
 * @param view the reading to inspect
 * @returns the unreported names, in reading order
 */
export function unreportedParts(view: ContextPageView): ContextPartName[] {
  const named = view.missingParts;

  if (named === undefined) return missingParts(view.parts);

  return CONTEXT_PART_NAMES.filter((name) => named.includes(name));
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
 * @param total the engine-reported total, when it reported one
 * @param figure the component's estimate
 * @returns the share to display, or `null` when either figure is unusable
 */
export function partShareOf(total: number | null, figure: number | null): number | null {
  if (!isCount(total) || total <= 0) return null;
  if (figure === null || !isCount(figure)) return null;

  return (figure / total) * 100;
}
