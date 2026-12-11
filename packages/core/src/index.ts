/**
 * @haruyuki/core
 *
 * Responsibility: the single shared core (domain logic and protocol-facing
 * services) consumed by both the desktop shell and the VSCode extension shell.
 *
 * Two surfaces are exported here and nowhere else, because a deep import into
 * `./engine/...` or `./port/...` is not part of the contract:
 *
 * - `./engine`: the engine facade (`Engine` in `engine/engine.ts`), its frozen
 *   state and error types from `engine/types.ts`, and the classification
 *   helpers in `engine/errors.ts`.
 * - `./port`: the `HostPortStartup` startup subset and the nine-item `HostPort`
 *   contract from `host-port.ts`, plus the headless implementation
 *   (`headless-host-port.ts`) that proves the contract is implementable
 *   without Electron.
 * - `./bridge`: the frame producer (`createFrameSender`) -- the serializer
 *   guard, the sequencer, the bounded queue, the pager, the batching window,
 *   the handshake and the sender that assembles them. The renderer's consumer
 *   half lives in `@haruyuki/ui/bridge`.
 * - `./supervision`: the runtime-marker, process-evidence and reclaim primitives
 *   shared by the desktop shell and, later, the VSCode shell. They are
 *   policy-free: the shell decides when to write a marker or kill a process.
 * - `./layout`: the layout store, validator, draft store, preference store and
 *   transport-neutral channel (`layout-store.ts`, `layout-validate.ts`,
 *   `draft-store.ts`, `prefs-store.ts`, `layout-channel.ts`). The document
 *   schema itself is in `@haruyuki/protocol`; this surface is the core half.
 * - `./merge`: the engine event merger -- ordered delivery, duplicate refusal,
 *   message assembly, terminal slicing and the diagnostics counters the shells
 *   and the reconnect path read.
 * - `./content`: the conversation content model facade (`createContentModel`)
 *   and its option/statistics/source types in `content/types.ts`. The block
 *   union and the update envelope stay in `@haruyuki/protocol`; the parsers and
 *   internal state types are module-local, not part of this surface.
 *
 * The placeholder constant stays: it is the package's self-identity, and removing
 * it would break the "not a barrel" shape this file has to keep (see
 * scripts/check-module-ownership.mjs).
 */
export const CORE_PACKAGE_NAME = "@haruyuki/core" as const;

export * from "./bridge/index.js";
export * from "./command/index.js";
export * from "./content/index.js";
export * from "./engine";
export * from "./engine/client/index.js";

/**
 * The queue-removal receipt: the id the engine echoed for one dropped queue row.
 *
 * Published from the package root rather than through
 * `./engine/client/index.js`: the client barrel's export list is the entry's own
 * verified promise, and this module is a later addition a shell mounts beside its
 * queue actions - the same placement the session-settings and hidden-record
 * actions below take. The capability name is command-layer vocabulary, so a shell
 * names this constant instead of the literal, and the wire it resolves to stays
 * the mapping table's business.
 */
export {
  QUEUE_REMOVE_CAPABILITY,
  QUEUE_REMOVE_MAX_ID_CHARS,
  decodeQueueRemoveReply,
} from "./engine/client/queue-remove.js";
export type {
  QueueRemoveDecoded,
  QueueRemoveDecodeProblem,
  QueueRemoveReceipt,
} from "./engine/client/queue-remove.js";

/**
 * Session settings and hidden records: the two action sets whose modules read
 * the merge layer.
 *
 * They are published from the package root rather than through
 * `./engine/client/index.js` on purpose. The merge layer type-imports
 * `EngineEventFrame` from that barrel, so routing these modules through it would
 * close the cycle `client/index -> module -> merge -> client/index`. The
 * direction here stays one-way: this entry imports the modules, the modules
 * import the merge layer, and the merge layer imports the client barrel - which
 * no longer re-exports them.
 */
export { createSessionSettings } from "./engine/client/conversation-settings.js";
export type {
  SessionCwdWriteRequest,
  SessionReadRequest,
  SessionRuleList,
  SessionSettingsActions,
  SessionSettingsChanges,
  SessionSettingsFailure,
  SessionSettingsFailureCode,
  SessionSettingsPhase,
  SessionSettingsPorts,
  SessionSettingsReading,
  SessionSettingsScope,
  SessionSettingsSettled,
  SessionSettingsTimers,
  SessionToolsetChoice,
  SessionToolsetList,
  SessionToolsetWriteRequest,
} from "./engine/client/conversation-settings.js";

/**
 * Hidden conversations: read-only listing and transcripts, each bound to one
 * agent.
 *
 * There is no write verb and no transcript mutation in this surface: the module
 * carries the engine's hidden filter and refuses a record that is not hidden or
 * not the agent's own.
 */
export { createHiddenTranscripts } from "./engine/client/hidden-transcript.js";
export type {
  HiddenConversationView,
  HiddenFailure,
  HiddenFailureCode,
  HiddenListRequest,
  HiddenListSettled,
  HiddenReadRequest,
  HiddenTranscriptActions,
  HiddenTranscriptPorts,
  HiddenTranscriptSettled,
} from "./engine/client/hidden-transcript.js";

export * from "./layout/index.js";
export * from "./merge/index.js";
export * from "./port/host-port";
export * from "./port/headless-host-port";

/**
 * The session store: one copy of the domain state a renderer folds, the
 * selectors that read it, and the subscription table that answers pages.
 *
 * The types a caller renders are in `@haruyuki/protocol`; this surface is the
 * half that owns the state and the rules derived from it.
 */
export * from "./session/store.js";
export * from "./session/burst-scheduler.js";
export * from "./session/capability-gate.js";

/**
 * The queue's departure readings: why each row that left the queue left it.
 *
 * The engine states the reason beside the removal (`dequeued` when the row's turn
 * started, `cancelled` when it was withdrawn). The renderer's `QueueEntity` is
 * the contract's list of what is still queued and has no slot for a transition
 * that already happened, so the reading is published separately: a shell folds
 * the same change through {@link queueDeparturesOf}, or takes the store's
 * `onQueueDepartures` sink, and forwards the reason beside the list it draws.
 * Nothing is retained across frames - a reading describes one payload.
 */
export { QUEUE_DEPARTURE_DISPOSITIONS, queueDeparturesOf } from "./session/queue.js";
export type {
  QueueDeparture,
  QueueDepartureDisposition,
  QueueDeparturesReading,
} from "./session/queue.js";

/**
 * The conversation reply mappings: one copy of how a command reply becomes the
 * shape a renderer draws.
 *
 * Both shells used to carry their own copy of each of these, and the copies were
 * byte-identical, which meant a fix in one was silently absent from the other.
 * They live here now, and each shell keeps only the adapter that knows its own
 * transport.
 */
export * from "./conversation/history.js";
export * from "./conversation/topics.js";
export * from "./conversation/attachment-receipt.js";
export * from "./conversation/attachments.js";
export * from "./conversation/context-limit.js";
export * from "./conversation/context-pending.js";
export * from "./conversation/identity.js";
export * from "./conversation/model.js";
export * from "./conversation/send.js";
export * from "./conversation/start.js";
export {
  deleteConversationCall,
  forkConversationCall,
  renameConversationCall,
} from "./conversation/session-write-calls.js";
export * from "./conversation/agent-command-actions.js";
export * from "./conversation/agent-extension-actions.js";
export * from "./conversation/mod-command-actions.js";
export * from "./conversation/maintenance-command-actions.js";

/**
 * The engine's background processes, read as rows a surface can name.
 *
 * The session's device row keeps only a count (its payload is a settings dump
 * that does not fit the row's byte ceiling), so this is the separate, larger,
 * read-only projection: one row per running process, what stopping it would end,
 * and the stop action that sends `queue.stopMonitor` back under the same scope.
 */
export * from "./maintenance/background-processes.js";

/**
 * The local feedback report the desktop shell writes when a reader asks for one.
 *
 * The report is built from what the shell already records for diagnostics, and
 * every string in it is masked here before it can reach a file. It stays in core
 * because the rule "no credential and no absolute path leaves the machine" is a
 * statement about the product, not about one shell's file system.
 */
export * from "./maintenance/feedback-export.js";
export type { ModCatalog, ModCatalogSnapshot } from "./session/mod-commands.js";
export type { SkillCatalogSnapshot } from "./session/skill-declarations.js";

/**
 * The content stream both shells feed their pages from: the end decision, the
 * body shape, the frame envelope and the per-conversation bookkeeping.
 *
 * The two shells were not identical here - a divergence that had already needed
 * one fix on `main` to stop them disagreeing about when a message ended - so the
 * shared mechanism moved and each shell's remaining differences are now an
 * explicit policy value rather than a copied implementation.
 */
export * from "./frame/content-stream.js";

/**
 * The control channel's per-frame ceiling, and the session-side wiring that
 * turns merged changes into store publishes and answers `session.view`.
 *
 * The ceiling lives here rather than in a shell because there must be exactly
 * one answer to "how large may a pushed frame be": a frame over it is dropped,
 * not truncated, so two copies of the number are two ways for a pending
 * approval to vanish without anyone noticing.
 */
export * from "./frame/limit.js";
export * from "./session/wiring.js";

/**
 * Reading a compaction preview and its receipt.
 *
 * Pure: the command reply goes in and the view model comes out, so the panel, the
 * store and the tests share one reading of the engine's answer. The reading is
 * here rather than beside the panel because what the engine means by "executed",
 * "kept" and "degraded" is a property of the wire, not of a window.
 */
export * from "./compaction/parse.js";
export * from "./compaction/types.js";

/**
 * Turning the bar's answer into a command, and sending it.
 *
 * The bar's shape and the wire's shape are kept apart on purpose: the page has no
 * business naming `selected_permission_suggestion_ids`, and the wire has no
 * business knowing about the discriminator the page uses to keep "accept this
 * offer" and "refuse" from collapsing into each other.
 */
export * from "./session/approval-answer.js";

export * from "./supervision/index.js";

/**
 * The engine-home lock's structured surface.
 *
 * Both shells need the same facts about a home another process holds: who holds
 * it, which child engine that host started, whether the claim is stale, and
 * whether it came from an older build that recorded no engine. The refusal error
 * already carried a sentence; these names carry the fields, so a conflict surface
 * can be built without parsing prose. The only primitive allowed to kill the
 * recorded engine is `takeOverStaleHome` in `./supervision`, which refuses when
 * the evidence does not identify that pid.
 *
 * `isEngineHomeClaimed` is the separate, smaller question a shell asks first:
 * is the claim directory still there? It is exported so the claim's directory
 * name has one owner instead of one copy per shell; `inspectHomeLock` answers
 * the structured version of the same question.
 */
export {
  acquireHomeLock,
  HOME_LOCK_DIR_NAME,
  HOME_LOCK_HELD,
  HomeLockHeldError,
  inspectHomeLock,
  isEngineHomeClaimed,
  isEngineHomeClaimedSync,
  isHomeLockHeldError,
} from "./engine/home-lock.js";
export type {
  EngineClaimFacts,
  HomeLockHandle,
  HomeLockHolder,
  HomeLockIdentity,
  HomeLockInspection,
  HomeLockMode,
  HomeLockOptions,
  HomeLockReadOptions,
  HomeLockReclaimEvent,
  HomeLockShell,
} from "./engine/home-lock.js";

// The capability availability verdict (`availabilityOf` and its
// `CapabilityAvailability` result). Exported by name rather than by wildcard:
// `isVersionAtLeast` and `isOffered` are the module's own helpers, and widening
// them to the package contract would promise two things nobody asked for. The
// consumer is the command gate, which lives in a later item; until then this
// row is the contract, not a rendering.
export { availabilityOf } from "./engine/capability/availability.js";
export type { CapabilityAvailability } from "./engine/capability/availability.js";

// What the engine may do without asking, and how a shell says so when it starts a
// runtime. Exported because the field name is the part that goes silently wrong:
// sent inside `body` instead of beside the scope ids, the engine ignores it and
// the result is indistinguishable from never having sent a mode at all.
export {
  asPermissionMode,
  DEFAULT_PERMISSION_MODE,
  PERMISSION_MODE_FIELD,
} from "./engine/permission-mode.js";
export type { PermissionMode } from "./engine/permission-mode.js";

// Whether a bind asks the engine to hand back the approvals it is still holding.
// Exported for the same reason as the mode above: both shells issue the same
// `runtime_start`, and the value has one correct answer. A copy in each shell
// would be two answers, and the one that drifts is the one nobody reads.
export { RECOVER_APPROVALS_ON_BIND } from "./engine/recover-approvals.js";
