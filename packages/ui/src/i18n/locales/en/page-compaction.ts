/**
 * The compaction panel.
 *
 * Collapse and summarise the conversation's older turns.
 *
 * One part of the English catalogue; `en` in `../en.js` spreads it, and that
 * catalogue is the type source for `MessageKey`. A part is split by the key
 * prefixes it owns, so a new key is an edit to its own surface's module.
 */

export const pageCompaction = {
  // The compaction panel's copy. There is one failure sentence per failure kind
  // because the panel branches on the kind; the three downgrade sentences are
  // kept apart for the same reason -- "the model refused" and "the structured
  // output was unavailable" are different problems, and one merged "summary
  // failed" would hide which one happened.
  "page.compaction.title": "Context compaction",
  "page.compaction.preparing": "Preparing the compaction…",
  "page.compaction.committing": "Compacting…",
  "page.compaction.cancel": "Cancel",
  "page.compaction.confirm": "Confirm compaction",
  "page.compaction.retry": "Try again",
  "page.compaction.reprepare": "Prepare again",
  "page.compaction.close": "Close",
  "page.compaction.overview.heading": "Overview",
  "page.compaction.overview.expand": "Show more",
  "page.compaction.overview.collapse": "Show less",
  // The message feed labels where retained content begins with this; it is
  // declared here because the compaction surface owns the boundary's wording.
  "page.compaction.boundary.kept": "Everything below is kept",
  "page.compaction.failedHeading": "The compaction could not finish",
  "page.compaction.failure.nothingToCompact": "There is no history to compact",
  "page.compaction.failure.cancelled": "The compaction was cancelled; the context is unchanged",
  "page.compaction.failure.prepareExpired": "This preview has expired. Prepare it again",
  "page.compaction.failure.blockIndexOutOfRange": "That cut point is not in this preview",
  "page.compaction.failure.backendUnsupported": "This engine cannot compact",
  "page.compaction.failure.busy": "Another compaction is already running",
  "page.compaction.failure.unknown": "The compaction did not finish",
  "page.compaction.failure.noRowChosen": "Choose a cut point first",
  "page.compaction.degraded.refusal":
    "This summary is degraded: the model refused or was unavailable",
  "page.compaction.degraded.format":
    "This summary is degraded: structured output was unavailable twice",
  "page.compaction.degraded.unknown": "This summary is degraded, and the cause is unknown",
  "page.compaction.receipt.executed": "Compaction complete",
  "page.compaction.receipt.notExecuted": "Nothing was written this time",
  "page.compaction.receipt.requested": "Your chosen cut: {title}",
  "page.compaction.receipt.folded": "Topics folded",
  "page.compaction.receipt.messages": "Messages: {before} → {after}",
  "page.compaction.column.index": "#",
  "page.compaction.column.title": "Title",
  "page.compaction.column.messages": "Messages",
  "page.compaction.column.tokens": "Tokens",
  "page.compaction.column.by": "Marked by",
  "page.compaction.column.startsAt": "Started",
  "page.compaction.untitled": "Current topic, not marked as ended",
  "page.compaction.suggested": "Suggested",
  "page.compaction.sparse": "Only one message — compacting it alone gains little",
  "page.compaction.by.agent": "Agent",
  "page.compaction.by.user": "You",
  "page.compaction.by.summarizer": "Summarizer",
};
