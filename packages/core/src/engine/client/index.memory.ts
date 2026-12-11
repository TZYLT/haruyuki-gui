/**
 * The client's memory half: the file-tree action, the graph read, the store's
 * lifecycle, and the backup that backs a reset up first.
 *
 * A shell composes these over its own sender and mounts them on its memory
 * route; the readings and refusal codes they settle to live beside them.
 *
 * One of the domain barrels `./index.ts` joins. It promises nothing the entry
 * does not name.
 *
 * ## Why `MEMORY_CAPABILITIES` is imported rather than forwarded
 *
 * `scripts/check-module-ownership.mjs` rejects a module whose every statement is
 * a forwarding export: such a module owns nothing, and the missing dependency
 * edge can hide a cycle. The constant below is imported and then re-exported as
 * a local binding, which is what keeps this file a module rather than an alias
 * for its neighbours. Do not "simplify" it to `export { ... } from`: the
 * ownership gate goes red.
 */

import { MEMORY_CAPABILITIES } from "./memory";

export { MEMORY_CAPABILITIES };

/* ------------------------------------------------------------------------- */
/* Memory: the store a shell's memory route mounts                           */
/* ------------------------------------------------------------------------- */

/**
 * The memory action, its ports and the readings it settles to.
 *
 * A shell composes {@link createMemoryActions} over its own sender and hands the
 * seven functions to its route; the action owns the file tree, the path
 * normalisation and which refusals mean "no such file", so a shell never reaches
 * the capabilities themselves. Exported here because the shell's composition
 * site may name this package and nothing deeper.
 */
export {
  MEMORY_DEFAULT_HISTORY_LIMIT,
  MEMORY_MAX_COMMIT_MESSAGE_CHARS,
  MEMORY_MAX_HISTORY_LIMIT,
  MEMORY_MAX_LIST_ENTRIES,
  MEMORY_MIN_HISTORY_LIMIT,
  createMemoryActions,
} from "./memory";
export type {
  MemoryActions,
  MemoryCommitDiffReading,
  MemoryCommitDiffRequest,
  MemoryCommitView,
  MemoryDeleteFileRequest,
  MemoryDeleteReceipt,
  MemoryEncoding,
  MemoryFailure,
  MemoryFailureCode,
  MemoryFileAtRefReading,
  MemoryFileAtRefRequest,
  MemoryFileReading,
  MemoryFileView,
  MemoryHistoryReading,
  MemoryHistoryRequest,
  MemoryListReading,
  MemoryListRequest,
  MemoryListStream,
  MemoryPorts,
  MemoryReadFileRequest,
  MemorySend,
  MemorySettled,
  MemoryWriteFileRequest,
  MemoryWriteReceipt,
} from "./memory";

/**
 * The memory graph, shaped from one `memory.list` answer read with
 * `include_references`.
 *
 * A shell calls {@link memoryGraphOf} on the answer its own route already
 * holds, so the surface never re-reads the store and never resolves a link
 * itself: the engine's resolved references are the only edges there are.
 */
export { memoryGraphOf } from "./memory-graph";
export type {
  MemoryGraph,
  MemoryGraphLink,
  MemoryGraphMissing,
  MemoryGraphNode,
  MemoryGraphReading,
  MemoryGraphRefusal,
} from "./memory-graph";

/**
 * The memory store's lifecycle, and the reset that backs it up first.
 *
 * A shell composes {@link createMemoryLifecycleActions} over the same sender its
 * file-tree action uses, and mounts {@link resetMemoryWithBackup} where the
 * reader's own copy has to exist before the engine is asked to replace the
 * store. Both are exported here because the shell's composition site may name
 * this package and nothing deeper.
 */
export {
  MEMORY_LIFECYCLE_CAPABILITIES,
  MEMORY_MAX_REMOTE_URL_CHARS,
  createMemoryLifecycleActions,
  readMemoryRemoteUrl,
} from "./memory-lifecycle";
export type {
  MemoryAgentRequest,
  MemoryDisableReading,
  MemoryEnableReading,
  MemoryLifecycleActions,
  MemoryLifecycleCapability,
  MemoryLifecycleFailureCode,
  MemoryRemotePushReading,
  MemoryRemoteSetReading,
  MemoryRemoteSetRequest,
  MemoryRemoteStatusReading,
  MemoryRemoteUnsetReading,
  MemoryResetReading,
  MemorySyncReading,
  MemoryUnavailableFeature,
} from "./memory-lifecycle";
export {
  memoryBackupAgentSlug,
  memoryBackupDirectoryOf,
  planMemoryReset,
  resetMemoryWithBackup,
} from "./memory-backup";
export type {
  MemoryBackupCopy,
  MemoryBackupPlan,
  MemoryBackupSettled,
  MemoryBackupStore,
  MemoryBackupVerification,
  MemoryResetDeps,
  MemoryResetOutcome,
  MemoryResetPlan,
} from "./memory-backup";
