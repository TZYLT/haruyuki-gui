/**
 * Public surface of the concurrent-work page.
 *
 * A shell mounts {@link ConcurrencyPage} by registering {@link concurrencyPage}
 * and supplying each instance with a {@link ConcurrencyPageProvider} from inside
 * its frame's `pageScope` component. The two sections are also forwarded on their
 * own: a conversation footer may show the queue without the page, and a shell may
 * mount the run list somewhere else, so the pair is exported together while each
 * half stays usable alone.
 *
 * The layer constant is a local declaration rather than a forwarded name, so this
 * module owns something and the repository's barrel rule can tell it apart from a
 * module that only re-exports other modules.
 */

/** Identifies the concurrent-work page in diagnostics. */
export const CONCURRENCY_LAYER = "page/concurrency" as const;

export { CONCURRENCY_PAGE_ID } from "./contract.js";
export type {
  ConcurrencyFailure,
  ConcurrencyFailureKind,
  ConcurrencyPageInjection,
  QueueDisposition,
  QueueReading,
  QueueRemovalOutcome,
  QueuedTurnView,
  SubagentReading,
  SubagentRunView,
  SubagentStatus,
  TranscriptReading,
} from "./contract.js";

export { ConcurrencyPage, concurrencyPage } from "./page.js";
export { ConcurrencyPageProvider, useConcurrencyPageInjection } from "./provider.js";
export type { ConcurrencyPageProviderProps } from "./provider.js";

export { QueueSection } from "./queue-section.js";
export { queueItemIdOf, queuedTurnOf, queuedTurnsOf } from "./queue-model.js";
export type { QueueSectionProps } from "./queue-section.js";

export { SubagentsSection } from "./subagents-section.js";
export type { SubagentsSectionProps } from "./subagents-section.js";

export {
  CONCURRENCY_COPY_DEFAULTS,
  CONCURRENCY_COPY_KEYS,
  DEFAULT_CONCURRENCY_TRANSLATOR,
  concurrencyTranslator,
  fillConcurrencyTemplate,
} from "./copy.js";
export type { ConcurrencyCopyKey, ConcurrencyCopyValues, ConcurrencyTranslator } from "./copy.js";

export {
  CONCURRENCY_CSS,
  CONCURRENCY_STYLE_ELEMENT_ID,
  ensureConcurrencyStyles,
} from "./styles.js";
