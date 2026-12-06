/**
 * Public surface of the memory page body.
 *
 * A shell that wires the memory surface imports the body, its injection, the
 * read and write verbs, the copy package and the stylesheet from here rather
 * than reaching into one file. The module is deliberately not part of the page
 * contract's shared export list and does not register a page definition: this
 * increment owns the body, and the host wiring packages own the registration and
 * the page's tab title. That split keeps a shared file from being edited by a
 * package that does not own it.
 *
 * The layer constant is local on purpose: a module that only forwards other
 * modules owns no behaviour, which is what the repository's ownership rule
 * rejects.
 */

/** Identifies the memory page body in diagnostics. */
export const MEMORY_PAGE_LAYER = "page/memory" as const;

export { MemoryPage, type MemoryPageProps } from "./memory-page.js";

export { MemoryLifecyclePanel, type MemoryLifecyclePanelProps } from "./lifecycle-panel.js";

export { MemoryGraphPanel } from "./graph-panel.js";

export { memoryGraphStateOf, type MemoryGraphState } from "./graph-state.js";

export { memoryLifecycleStateOf } from "./lifecycle-state.js";

export {
  MEMORY_LIFECYCLE_FAILURE_CODES,
  memoryLifecycleFailureKeyOf,
  memoryLifecycleOutcomeKey,
  type MemoryLifecycleActions,
  type MemoryLifecycleArmedVerb,
  type MemoryLifecycleFailure,
  type MemoryLifecycleFailureCode,
  type MemoryLifecycleFailureKey,
  type MemoryLifecycleFacts,
  type MemoryLifecycleNotice,
  type MemoryLifecycleOutcome,
  type MemoryLifecycleResult,
  type MemoryLifecycleState,
  type MemoryLifecycleVerb,
  type MemoryRemoteView,
  type MemoryResetPlanResult,
  type MemoryResetPlanView,
  type MemoryUnavailableFeature,
} from "./lifecycle.js";

export {
  memoryLifecycleFactsOf,
  memoryLifecycleOutcomeOf,
  memoryLifecycleStateOfOutcome,
  useMemoryLifecycle,
  type MemoryLifecycleController,
  type MemoryLifecycleHookInput,
} from "./use-memory-lifecycle.js";
export {
  useMemoryActions,
  type MemoryActionsController,
  type MemoryWriteKind,
} from "./use-memory-actions.js";

export {
  DEFAULT_MEMORY_COPY,
  MEMORY_COPY_KEYS,
  createMemoryTranslator,
  resolveMemoryCopy,
  type MemoryCopy,
  type MemoryCopyKey,
  type MemoryCopyOverrides,
  type MemoryTranslator,
} from "./copy.js";

export {
  MEMORY_SHORT_SHA_LENGTH,
  memoryBlockOf,
  memoryClearReasonOf,
  memoryFailureDetail,
  memoryFailureTitle,
  memoryFileSelectionOf,
  memoryFileStateOf,
  memoryHistoryStateOf,
  memoryListStateOf,
  memoryScopeKeyOf,
  memoryShortSha,
  memorySizeText,
  type MemoryBlock,
  type MemoryClearReason,
  type MemoryFileResult,
  type MemoryHistoryResult,
  type MemoryListResult,
} from "./memory-state.js";

export { MEMORY_PAGE_CSS, MEMORY_PAGE_STYLE_ELEMENT_ID, ensureMemoryPageStyles } from "./styles.js";

export type {
  MemoryAck,
  MemoryCommit,
  MemoryFailure,
  MemoryFailureKind,
  MemoryFileContent,
  MemoryFileEntry,
  MemoryFileState,
  MemoryGraph,
  MemoryGraphLink,
  MemoryGraphMissing,
  MemoryGraphNode,
  MemoryGraphReading,
  MemoryGraphRefusal,
  MemoryHistoryState,
  MemoryLink,
  MemoryListReading,
  MemoryListState,
  MemoryNotice,
  MemoryPageInjection,
  MemoryReadActions,
  MemoryReadings,
  MemoryScope,
  MemoryWriteActions,
} from "./types.js";
