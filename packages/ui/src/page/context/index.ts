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
export { ContextPageProvider, useContextPageInjection } from "./provider.js";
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
  missingParts,
  partFigure,
  partShareOf,
  printedPercent,
  shareToShow,
} from "./contract.js";
export type {
  ContextCompactionEntry,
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
export {
  USAGE_COPY,
  USAGE_GRAIN,
  USAGE_TOTAL_COUNTERS,
  usagePresentationOf,
  usageTotalOf,
} from "./usage-presentation.js";
export type {
  UsageCounterReading,
  UsageGrain,
  UsagePresentation,
  UsageSnapshot,
} from "./usage-presentation.js";
export { readUsageReply, readUsageSnapshot } from "./usage-reading.js";
