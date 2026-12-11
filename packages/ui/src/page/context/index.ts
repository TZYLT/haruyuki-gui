/**
 * Public surface of the context page.
 *
 * A host mounts the page by registering `contextPage` where it builds its page
 * registry, and supplies each instance with a `ContextPageProvider` from inside
 * its frame `pageScope` component -- that component already receives the
 * instance's `params`, which is what tells two conversations apart. Everything
 * below the definition is here so a shell needs one import: the injection's
 * types, the four-state readings it can hand over, the instance-key rule the
 * frame uses to focus a tab, and the sheet the page injects.
 *
 * This module declares no data of its own: it draws no figure unless the host
 * supplied one, and the layer marker below exists because the module-ownership
 * gate treats a barrel with nothing local in it as a second copy of its sources.
 */

/** Identifies the context page in diagnostics. */
export const CONTEXT_PAGE_LAYER = "page/context" as const;

export { CONTEXT_PAGE_ID, ContextPage, contextPage } from "./page.js";
export { ContextPageProvider, useContextCopy, useContextPageInjection } from "./provider.js";
export type { ContextPageProviderProps } from "./provider.js";
export {
  CONTEXT_PAGE_STYLE_ELEMENT_ID,
  ensureContextPageStyles,
  CONTEXT_PAGE_CSS,
} from "./styles.js";
export {
  CONTEXT_PART_NAMES,
  CONTEXT_USAGE_SECTION_ID,
  USAGE_BUCKET_NAMES,
  USAGE_COST_CURRENCY,
  USAGE_COST_STEP,
  bucketFigure,
  contextInstanceKey,
  contextUsageSectionId,
  costText,
  costToShow,
  partFigure,
  partShareOf,
  printedPercent,
  shareToShow,
} from "./contract.js";
export type {
  ContextCompactionEntry,
  ContextConversation,
  ContextPageInjection,
  ContextPageParams,
  ContextPageSection,
  ContextPageView,
  ContextPartName,
  ContextPartsReading,
  ContextReading,
  UsageBucketName,
  UsageBucketsReading,
  UsageState,
} from "./contract.js";
export { usagePresentationOf, usageTotalOf } from "./usage-presentation.js";
export type {
  UsageCostBreakdown,
  UsageCounterReading,
  UsageHourlyBucket,
  UsagePresentation,
  UsageSnapshot,
} from "./usage-presentation.js";
export { readUsageReply, readUsageSnapshot } from "./usage-reading.js";

/**
 * The quota section's vocabulary and the rules it draws by.
 *
 * A host builds this state from the plan-usage read and hands it over through the
 * page injection. The boundary reader and the failure mapping are exported
 * because both shells narrow the same state, and the presentation rules are
 * exported because a test (or a second surface) must be able to ask the same
 * questions the section asks instead of re-deriving them.
 */
export {
  CONTEXT_QUOTA_HIDDEN,
  QUOTA_UNAVAILABLE_REASONS,
  durationOf,
  measuredWindowsOf,
  quotaStateOfFailure,
  quotaWindowsOf,
  readQuotaState,
  resetInstantOf,
  windowIsMeasured,
} from "./quota.js";
export type {
  ContextQuotaState,
  QuotaCredits,
  QuotaDuration,
  QuotaDurationUnit,
  QuotaIndividualLimit,
  QuotaReading,
  QuotaUnavailableReason,
  QuotaWindow,
} from "./quota.js";
export { QuotaSection } from "./quota-section.js";

/**
 * The pending-changes section's vocabulary.
 *
 * The state is the page's own three-arm reading of the host's answer: a report,
 * an answer that declined, or a read nobody answered. The host owns the
 * transport; the page owns what its answer means.
 */
export {
  CONTEXT_PENDING_HIDDEN,
  pendingStateOf,
  pendingSummaryOf,
  readPendingState,
} from "./pending.js";
export type {
  ContextPendingState,
  PendingHeadline,
  PendingMemoryVerdict,
  PendingSummary,
} from "./pending.js";
export { PendingSection } from "./pending-section.js";

/**
 * The memory-statistics section and the rules its three values are drawn by.
 *
 * A host builds this state from the agent's memory listing and repository
 * history and hands it over through the page injection; the boundary reader is
 * exported because a shell hands the state over as JSON and must narrow what it
 * receives.
 */
export {
  CONTEXT_MEMFS_EMPTY_REASONS,
  CONTEXT_MEMFS_HIDDEN,
  CONTEXT_MEMFS_RECENT_WINDOW_DAYS,
  CONTEXT_MEMFS_UNAVAILABLE_REASONS,
  memfsBytesText,
  readMemfsState,
} from "./memfs.js";
export type {
  ContextMemfsEmptyReason,
  ContextMemfsReading,
  ContextMemfsState,
  ContextMemfsUnavailableReason,
} from "./memfs.js";
export { MemfsSection } from "./memfs-section.js";

/**
 * The copy the two injected sections draw, and the translator the injection
 * carries. A host that owns the shared catalogue resolves these keys itself and
 * passes the sentences in; one that has not wired them yet gets the English
 * defaults.
 */
export { CONTEXT_COPY_DEFAULTS, contextTranslator, fillContextTemplate } from "./copy.js";
export type {
  ContextCopyKey,
  ContextCopyOverrides,
  ContextCopyValues,
  ContextTranslator,
} from "./copy.js";
