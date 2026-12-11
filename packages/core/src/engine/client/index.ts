/**
 * The public surface of the engine client: everything this package owns, nothing
 * else.
 *
 * The entry point is export-only: it re-exports each layer's public surface,
 * including the frozen `Channel` / `ChannelPool` signatures.
 *
 * ## What this module is
 *
 * A consumer (an event merger, a capability gate, reconnect logic, typed helper
 * modules, a diagnostics panel) imports from here and nowhere else under
 * `client/`. The per-layer modules stay importable for their own tests, but the
 * surface is this file: it names what is promised, so a change to a layer module
 * that would leak through here has to be a deliberate edit here too.
 *
 * ## Why it is not a pure forwarding module
 *
 * {@link CLIENT_MODULE_NAME} is a real local declaration, and it is load-bearing
 * twice over:
 *
 * - `scripts/check-module-ownership.mjs` rejects a module whose every statement
 *   forwards (`isBarrel`), because a pure barrel hides the dependency edge and
 *   makes a cycle invisible. `barrels.allow` names only
 *   `packages/core/src/engine/index.ts`, so a pure barrel here fails `verify
 *   --full`.
 * - It follows the repository's own precedent: `packages/core/src/index.ts`
 *   exports `CORE_PACKAGE_NAME` and `packages/protocol/src/index.ts` exports
 *   `PROTOCOL_PACKAGE_NAME`. A barrel that identifies itself is a barrel a log
 *   line or an assertion can name.
 *
 * ## What is deliberately absent
 *
 * - **No wire vocabulary**: no frame field name, command id or event type
 *   appears anywhere under `client/`, this file included. A caller states a
 *   capability name; `send.ts` resolves the wire.
 * - **No `Engine` import.** This direction would be `client -> engine`, and the
 *   facade's own additions are kept outside `client/`. The wiring takes a
 *   structural `{ endpoint }` instead ({@link EndpointSource}), which the real
 *   `Engine` satisfies by construction.
 * - **No test doubles.** `*-test-support.ts`, `*-harness.ts` and every
 *   `*.test.ts` import these layers directly; they are not part of the promise.
 */

import { DREAM_SETTINGS_CAPABILITIES } from "./dream-capabilities";

/** The module's own name, for logs and for the barrel-ownership gate. */
export const CLIENT_MODULE_NAME = "@haruyuki/core/engine/client" as const;

/* ------------------------------------------------------------------------- */
/* Types: the frozen contract                                                */
/* ------------------------------------------------------------------------- */

export type {
  CapabilitySnapshot,
  Channel,
  ChannelPool,
  CommandRequest,
  CommandResult,
  DiagnosticKind,
  DiagnosticRecord,
  Endpoint,
  EngineEventEnvelope,
  EngineEventFrame,
  RuntimeScope,
} from "./types";
export { DIAGNOSTIC_KINDS } from "./types";

/* ------------------------------------------------------------------------- */
/* Failures                                                                  */
/* ------------------------------------------------------------------------- */

export { CODE_TO_KEY, ENGINE_CLIENT_ERROR_CODES, messageKeyFor } from "./errors";
export type { EngineClientError, EngineClientErrorCode } from "./errors";

/* ------------------------------------------------------------------------- */
/* Capability names                                                          */
/* ------------------------------------------------------------------------- */

export {
  CAPABILITIES,
  CAPABILITY_NAMES,
  CONVERSATION_ACTION_CAPABILITIES,
  SETTINGS_ROUTE_CAPABILITIES,
  capabilityEntry,
  completionOf,
  findCapability,
  hasOptionalRequestId,
  isCapabilityName,
  replyWireOf,
  scopeOf,
  shapeOf,
  tracksInFlight,
  tracksInFlightWith,
  wireIdOf,
} from "./capability-names";
export type { CapabilityEntry, CompletionMode } from "./capability-names";

/* ------------------------------------------------------------------------- */
/* Timeouts                                                                  */
/* ------------------------------------------------------------------------- */

export { defaultTimeoutMs, maxTimeoutMs, resolveTimeout, timeoutFamilyOf } from "./timeouts";
export type { ResolvedTimeout, TimeoutFamily } from "./timeouts";

/* ------------------------------------------------------------------------- */
/* Transport, kernel, send path                                              */
/* ------------------------------------------------------------------------- */

export { createTransport, openTransport } from "./transport";
export type { EngineTransport, InboundFrame, TransportWrite } from "./transport";

export { createChannel, EngineChannel } from "./channel";
export type { ChannelClock, ChannelOptions, ChannelReadiness, EngineFrameReader } from "./channel";

export { createFrameReader } from "./frame-reader";

export { buildFrame } from "./send";
export type { OutgoingFrame } from "./send";

/**
 * The answer to a waiting approval.
 *
 * It lives in this scope rather than beside the engine's other domain modules
 * because it names a payload kind, and wire vocabulary is only allowed here; see
 * the module header for why that is a placement rule rather than an accident.
 */
export {
  APPROVAL_ANSWER_PAYLOAD_KIND,
  APPROVAL_DENY_MESSAGE,
  buildApprovalAnswerPayload,
  sendApprovalAnswer,
} from "./approval-answer";
export type {
  ApprovalAnswer,
  ApprovalAnswerCall,
  ApprovalAnswerPayload,
  ApprovalAnswerResult,
  ApprovalAnswerSender,
} from "./approval-answer";

export { ENVELOPE_KEYS, envelopeOf } from "./envelope";

/* ------------------------------------------------------------------------- */
/* Diagnostics and dedupe                                                    */
/* ------------------------------------------------------------------------- */

export {
  DiagnosticLog,
  describeEndpoint,
  redactCredentialShapes,
  redactDiagnosticText,
  sanitizeDiagnosticRecord,
} from "./diagnostics";
export type { CredentialShapesOptions } from "./diagnostics";

export { DEDUPE_LIMIT, OutboundDedupe } from "./dedupe";
export type { DedupeVerdict } from "./dedupe";

/* ------------------------------------------------------------------------- */
/* Pool                                                                      */
/* ------------------------------------------------------------------------- */

export { ChannelPoolReentryError, createChannelPool, EngineChannelPool } from "./pool";
export type { ChannelFactory, ChannelOpenContext, PoolOptions } from "./pool";

/* ------------------------------------------------------------------------- */
/* Wiring: the one call the shell makes                                      */
/* ------------------------------------------------------------------------- */

export {
  createWiredChannelFactory,
  createWiredChannelPool,
  wiringStateOf,
  WIRING_STATE,
} from "./wiring";
export type {
  ConnectionClosed,
  EndpointSource,
  TransportOpener,
  WiredChannel,
  WiringOptions,
  WiringState,
} from "./wiring";

/* ------------------------------------------------------------------------- */
/* Settings actions: the shared surface both shells call                     */
/* ------------------------------------------------------------------------- */

/**
 * First-run provider, model and agent binding.
 *
 * The first-run guide and the settings page share these; a shell supplies one
 * command port and receives the seven actions.
 */
export {
  AGENT_PRESET_PERSONALITIES,
  FIRST_RUN_CONVERSATION_ID,
  FIRST_RUN_MODEL_ID,
  FIRST_RUN_PROVIDER_ID,
  LOCAL_PROVIDER_TARGET,
  agentsUsingModel,
  createProviderSettingsActions,
  decodeAgentList,
  decodeModelCatalog,
  decodeProviderCatalog,
  redactCredentialText,
  selectModel,
} from "./provider-settings";
export type {
  AgentBinding,
  AgentPresetCoverage,
  AgentPresetPersonality,
  AgentSummary,
  BindAgentRequest,
  BindPermissionMode,
  ConnectProviderRequest,
  CreatePresetRequest,
  CreatedAgent,
  Decoded,
  DecodeProblem,
  DisconnectProviderRequest,
  ListModelsRequest,
  ModelCatalog,
  ModelSelection,
  ModelSelectionFailure,
  ModelSummary,
  ProviderCatalog,
  ProviderCommandPort,
  ProviderFieldSummary,
  ProviderMutation,
  ProviderSettingsActions,
  ProviderSettingsFailure,
  ProviderSettingsFailureReason,
  ProviderSettingsResult,
  ProviderSummary,
  ProviderTarget,
} from "./provider-settings";
export { createAgentAdvancedSettings } from "./agent-advanced-settings";
export type {
  AgentAdvancedFailure,
  AgentAdvancedSettingsActions,
  AgentAdvancedSettingsPorts,
} from "./agent-advanced-settings";

/**
 * The catalogue's context window: the last of the three denominator layers.
 *
 * Exported beside the catalogue decode because the window is a property of a
 * catalogue entry, and the layer only exists if a caller can file it. The
 * single-entry and single-model readings stay in their own module: only filing
 * has a caller outside it.
 */
export { catalogEntryWindow, fileCatalogWindow } from "./model-catalog-window";
export type { CatalogWindowReading, CatalogWindowWriter } from "./model-catalog-window";

/**
 * The usage aggregate.
 *
 * One read answers the ledger roll-up over the range the caller asked for: the
 * totals, one entry per run and one entry per hour. The reading keeps those two
 * breakdowns apart, because the hourly `buckets` and the per-run `runs` are
 * different cuts of the same rows and an empty one is an answer, not a failure.
 */
export { USAGE_AGGREGATE_MAX_ID_CHARS, createUsageAggregateReader } from "./usage-aggregate";
export type {
  UsageAggregateDecodeProblem,
  UsageAggregateDecoded,
  UsageAggregateFailure,
  UsageAggregateFailureCode,
  UsageAggregateHourBucket,
  UsageAggregatePorts,
  UsageAggregateReadRequest,
  UsageAggregateReader,
  UsageAggregateReading,
  UsageAggregateRunReading,
  UsageAggregateSettled,
  UsageAggregateTotalsReading,
} from "./usage-aggregate";

/**
 * The workflow execution list.
 *
 * One read answers the engine's retained runs for one confirmed
 * `(agent, conversation)` pair: the run list, its phases and log tail, and the
 * retention window every reply carries. The empty state travels as a reading with
 * `runs: []` and the window beside it, because "the registry lists nothing now"
 * is a different fact from "nothing ever ran here"; a refusal keeps the engine's
 * own sentence and is never decoded into that reading. The pair is required, and
 * the module refuses a read that names neither id rather than guessing at the
 * missing half.
 */
export {
  WORKFLOW_AGENT_STATUSES,
  WORKFLOW_EXECUTIONS_MAX_ID_CHARS,
  WORKFLOW_EXECUTIONS_MAX_RUNS,
  WORKFLOW_RUN_STATUSES,
  createWorkflowExecutionsReader,
  decodeWorkflowExecutionsReply,
  describeWorkflowExecutionsEmpty,
  workflowRetentionSentence,
} from "./workflow-executions";
export type {
  WorkflowAgentStatus,
  WorkflowExecutionsDecodeProblem,
  WorkflowExecutionsDecoded,
  WorkflowExecutionsFailure,
  WorkflowExecutionsFailureCode,
  WorkflowExecutionsPorts,
  WorkflowExecutionsReader,
  WorkflowExecutionsReading,
  WorkflowExecutionsScope,
  WorkflowExecutionsSettled,
  WorkflowRunAgentReading,
  WorkflowRunPhaseReading,
  WorkflowRunReading,
  WorkflowRunStatus,
} from "./workflow-executions";

/**
 * The vector recall index.
 *
 * Four actions cover the five registered capabilities: reading the status,
 * switching the index on or off, starting a build, and asking one to stop.
 */
export {
  RECALL_NO_RUNTIME_PORT,
  RECALL_SCOPE_ID_MAX_LENGTH,
  createRecallSettingsActions,
  decodeRecallStatus,
  recallCountEvidenceOf,
} from "./recall-settings";
export type {
  RecallBuildAck,
  RecallBuildRequest,
  RecallBuildState,
  RecallCancelAck,
  RecallCancelRequest,
  RecallCommandPort,
  RecallCountEvidence,
  RecallDecodeProblem,
  RecallDecoded,
  RecallGpuRole,
  RecallIndexBuild,
  RecallIndexCalibration,
  RecallIndexDevice,
  RecallIndexSpace,
  RecallIndexStatus,
  RecallReceipt,
  RecallScope,
  RecallSettingsActions,
  RecallSettingsFailure,
  RecallSettingsFailureReason,
  RecallSettingsResult,
  RecallSwitchAck,
} from "./recall-settings";

/**
 * Passive recall's own settings: the lexical half of `/recall`.
 *
 * Three actions cover the lexical read, the lexical write and the dry-run
 * search. They read and write the ten scalar knobs a real turn consults —
 * separate from the vector index above, whose switch is a different fact. Every
 * write ends in the read that proves it, and the decoders refuse a reply this
 * build cannot read rather than filling in defaults.
 */
export {
  PASSIVE_RECALL_DISPLAYS,
  PASSIVE_RECALL_DIVERSITIES,
  PASSIVE_RECALL_FIELDS,
  PASSIVE_RECALL_QUERY_MAX_LENGTH,
  createPassiveRecall,
  decodePassiveRecallNow,
  decodePassiveRecallSnapshot,
  readPassiveRecallPatch,
  readPassiveRecallQuery,
} from "./passive-recall";
export type {
  PassiveRecallActions,
  PassiveRecallDisplay,
  PassiveRecallDiversity,
  PassiveRecallFailure,
  PassiveRecallField,
  PassiveRecallNowReading,
  PassiveRecallPassage,
  PassiveRecallPatch,
  PassiveRecallResult,
  PassiveRecallSnapshot,
  PassiveRecallVerdict,
  PassiveRecallWriteReading,
} from "./passive-recall";

/**
 * The transcript-index build: `/recall build`.
 *
 * One action covers `settings.buildRecallCorpus`, the whole-store rebuild of the
 * lexical corpus passive recall searches. It answers the engine's pass summary
 * and is deliberately not the vector index's build, whose action lives above.
 */
export { createRecallCorpus, decodeRecallCorpusBuildReply } from "./recall-corpus";
export type {
  RecallCorpusActions,
  RecallCorpusBuildFailure,
  RecallCorpusBuildRequest,
  RecallCorpusSummary,
} from "./recall-corpus";

/**
 * The vector index's stored settings: config, device, connection and profiles.
 *
 * Nine actions cover the nine registered capabilities the index lifecycle does
 * not touch. Every write ends in the read-back it reports, and the payload shapes
 * with their decoders live in their own module beside them.
 */
export { createEmbeddingSettingsActions } from "./embedding-settings";
export type {
  EmbeddingCommandPort,
  EmbeddingConfigReading,
  EmbeddingConfigWriteReading,
  EmbeddingConnectPatch,
  EmbeddingConnectReading,
  EmbeddingDeleteReading,
  EmbeddingDeleteRequest,
  EmbeddingFailure,
  EmbeddingFailureReason,
  EmbeddingProfileDeleteScope,
  EmbeddingProfileTarget,
  EmbeddingResult,
  EmbeddingScope,
  EmbeddingSelectReading,
  EmbeddingSettingsActions,
  EmbeddingTestReading,
} from "./embedding-settings";
export {
  decodeEmbeddingConfig,
  decodeEmbeddingConfigRows,
  decodeEmbeddingDevice,
  decodeEmbeddingProfiles,
  decodeEndpoint,
  readBackend,
  readEndpointKind,
} from "./embedding-settings-codec";

/**
 * The vector-space reset: the preview/confirm pair over a set of stored spaces.
 *
 * Its answer has a changed-target arm of its own, because the engine refuses that
 * call with two id sets and deleted nothing; folding it into the failure arm
 * would drop what the reader needs to decide whether to preview again.
 */
export { createEmbeddingSpaceResetActions } from "./embedding-space-reset";
export type {
  EmbeddingSpaceResetActions,
  EmbeddingSpaceResetAnswer,
  EmbeddingSpaceResetFact,
  EmbeddingSpaceResetReading,
  EmbeddingSpaceResetRequest,
  EmbeddingSpaceResetTarget,
} from "./embedding-space-reset";
export type {
  EmbeddingBackend,
  EmbeddingCalibration,
  EmbeddingConfig,
  EmbeddingConfigRow,
  EmbeddingDecodeProblem,
  EmbeddingDecoded,
  EmbeddingDevice,
  EmbeddingEndpoint,
  EmbeddingEndpointKind,
  EmbeddingGpuRole,
  EmbeddingProfile,
  EmbeddingQuantization,
} from "./embedding-settings-codec";

/**
 * The recall data plane: the status vocabulary and decoder, the pure state
 * machine, and the transport-bound actions.
 *
 * ## Why one namespace per module rather than flat exports
 *
 * This surface and the settings adapter above describe the same engine with
 * different words. `decodeRecallStatus`, `RecallBuildState`, `RecallBuildRequest`
 * and `RecallCancelRequest` name a different thing in each: the adapter decodes
 * the settings-shaped status the settings page draws, while the data plane decodes
 * the status the action surface settles on. Exporting both flat would either fail
 * to compile or silently let one shadow the other, so the data plane is reachable
 * under its own names and a caller states which vocabulary it means.
 *
 * ## What each namespace is
 *
 * - {@link recallData}: the status reading, the decoder, the shared failure
 *   constructors and the injected transport. It names capabilities, never wire
 *   ids.
 * - {@link recallDataState}: the pure gate. It answers which of the writes a
 *   decoded status permits and why one is not, and sends nothing.
 * - {@link recallDataActions}: the five verbs over one transport, each write
 *   ending in the re-read its receipt cannot promise.
 */
export * as recallData from "./recall";
export * as recallDataState from "./recall-state";
export * as recallDataActions from "./recall-actions";

/* ------------------------------------------------------------------------- */
/* Message search: the read a shell's search route mounts                    */
/* ------------------------------------------------------------------------- */

/**
 * The capability a shell's search route issues.
 *
 * A capability name is command-layer vocabulary, which is why it is exported
 * here rather than written down in a shell: `scripts/check-capabilities.mjs`
 * refuses the literal under `apps/desktop/src` and `apps/vscode/src`, and both
 * shells need to name this one when they compose the action over their command
 * invoker. It is not a wire id; `wireIdOf` still resolves that from the table.
 */
export const MESSAGE_SEARCH_CAPABILITY = "message.search" as const;

/**
 * The action, the ports and the wire request.
 *
 * One import site for the command: a shell composes {@link createMessageSearch}
 * over its own sender, and its route forwards what the action settled to. The
 * request vocabulary lives in `message-search-query.ts` and the answer decoder in
 * `message-search-results.ts`; both are re-exported from the action module.
 */
export {
  MESSAGE_SEARCH_DEFAULT_LIMIT,
  MESSAGE_SEARCH_DEFAULT_MODE,
  MESSAGE_SEARCH_MAX_LIMIT,
  MESSAGE_SEARCH_MIN_LIMIT,
  MESSAGE_SEARCH_MODES,
  buildMessageSearchRequest,
  createMessageSearch,
  decodeMessageSearchResponse,
} from "./message-search";
export type {
  MessageSearchAction,
  MessageSearchFailure,
  MessageSearchFailureCode,
  MessageSearchHit,
  MessageSearchPorts,
  MessageSearchReading,
  MessageSearchRequest,
  MessageSearchSettled,
  MessageSearchTransportReply,
  MessageSearchWireRequest,
} from "./message-search";

/**
 * The visible-text extraction a surface applies to a whole hit.
 *
 * Exported here for the same one-import-site reason: a page that renders search
 * results needs the snippet of a message it decoded, and the rule for what is
 * visible belongs beside the decode rather than in the page.
 */
export {
  MESSAGE_SEARCH_SNIPPET_DEFAULT_MAX_CHARS,
  extractMessageSearchSnippet,
} from "./message-search-snippet";
export type {
  MessageSearchSnippet,
  MessageSearchSnippetOptions,
  MessageSearchSnippetReason,
} from "./message-search-snippet";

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
  MEMORY_CAPABILITIES,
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

/* ------------------------------------------------------------------------- */
/* Topics: the data plane a shell's topic route mounts                       */
/* ------------------------------------------------------------------------- */

/**
 * The capability a shell's topic write issues.
 *
 * A capability name is command-layer vocabulary, which is why it is exported here
 * rather than written down in a shell: the capability gate refuses the literal
 * under the shell trees. It is not a wire id; `wireIdOf` still resolves that from
 * the table. The read names its capability inside the data plane, because one
 * module already builds that request.
 */
export const TOPIC_MARK_CAPABILITY = "topic.mark" as const;

/**
 * The topic service, the list and write actions it composes, and the readings.
 *
 * A shell builds {@link createTopicService} over its five ports and hands the
 * mounted service to its route. The three list shapes, the agent-wide fan-out's
 * degradation reasons and the mark validation are the action's vocabulary; the
 * shell only forwards the verified claim's pair.
 */
export {
  TOPIC_ALL_MAX_CONVERSATIONS,
  TOPIC_INDEX_MAX_PAGES,
  TOPIC_INDEX_PAGE_LIMIT,
  TOPIC_MARK_SUMMARY_MAX_CHARS,
  TOPIC_MARK_TITLE_MAX_CHARS,
  createTopicService,
  createTopicTitleIndexReader,
  createTopicTranscriptReader,
  listTopics,
  markTopic,
  validateTopicMarkRequest,
} from "./topic";
export type {
  TopicAllDegradation,
  TopicAllDegradationReason,
  TopicAllMarkerRow,
  TopicAllReading,
  TopicBlockRow,
  TopicBlocksReading,
  TopicContextReading,
  TopicConversationsRead,
  TopicFailure,
  TopicFailureCode,
  TopicListMode,
  TopicListReading,
  TopicListRequest,
  TopicMarkBody,
  TopicMarkInput,
  TopicMarkReceipt,
  TopicMarkRequest,
  TopicMarkSent,
  TopicMarkerRow,
  TopicPorts,
  TopicService,
  TopicSettled,
  TopicShowReading,
  TopicShowRequest,
  TopicTitleIndexEntry,
  TopicTitleIndexRead,
  TopicTranscriptPage,
  TopicTranscriptPageRead,
  TopicTranscriptPageRequest,
  TopicTranscriptRow,
} from "./topic";

/* ------------------------------------------------------------------------- */
/* Schedule: the data plane a shell's scheduled-task route mounts            */
/* ------------------------------------------------------------------------- */

/**
 * The schedule action, its port and the readings it settles to.
 *
 * A shell composes {@link createScheduleActions} over its own command port and
 * hands the functions to its route; the action owns the payload shapes and which
 * refusals mean "no such task", so a shell never spells a wire id.
 */
export {
  SCHEDULE_MODULE_NAME,
  createScheduleActions,
  resolveScheduleTaskRef,
  scheduleShortId,
} from "./schedule";
export type {
  ScheduleAction,
  ScheduleActions,
  ScheduleCommandPort,
  ScheduleFailure,
  ScheduleRefResolution,
  ScheduleTaskView,
  ScheduleTriggerReceipt,
} from "./schedule";

/**
 * The `/schedule add` flag grammar: one source for the command surface and for a
 * page that draws the same options.
 *
 * The flag table, the required groups and the value validators are exported as a
 * unit because a consumer that parses a line needs the same vocabulary to explain
 * a refusal; re-stating either half elsewhere is the drift this module exists to
 * prevent. `parseScheduleAdd` is pure and takes the clock as an input, so a shell
 * can validate a draft without writing anything.
 */
export {
  isValidCronExpression,
  isValidScheduleTimeZone,
  parseScheduleAdd,
  SCHEDULE_ADD_FLAG_NAMES,
  SCHEDULE_ADD_REQUIRED_FLAGS,
  SCHEDULE_ADD_VISIBILITY_FLAGS,
} from "./schedule-syntax";
export type {
  ScheduleAddDraft,
  ScheduleAddParseOptions,
  ScheduleAddParseResult,
  ScheduleAddSchedule,
  ScheduleSyntaxError,
  ScheduleSyntaxErrorCode,
} from "./schedule-syntax";

/**
 * The capability names the dream route issues.
 *
 * One shell's route sends these six commands; spelling them there would put
 * command-layer vocabulary inside a shell tree, which the capability gate
 * refuses. The two settings names come from {@link DREAM_SETTINGS_CAPABILITIES},
 * which is also the entry a command-channel caller reads, so the spellings exist
 * once. Frozen so a caller cannot widen the list by accident.
 */
export const DREAM_CAPABILITIES = Object.freeze({
  status: "settings.getDreamStatus",
  settings: DREAM_SETTINGS_CAPABILITIES.read,
  setSettings: DREAM_SETTINGS_CAPABILITIES.write,
  run: "settings.dreamRun",
  notes: "queue.dreamNotesList",
  appendNote: "queue.dreamNoteAppend",
  removeNote: "queue.dreamNoteRemove",
  clearNotes: "queue.dreamNotesClear",
} as const);

/**
 * The dream settings capability names and the request bodies a caller builds.
 *
 * A shell that reaches the engine through the shared command channel — rather
 * than through the dream route — needs the name and the body shape; publishing
 * them here keeps one table for both callers.
 */
export {
  DREAM_SETTINGS_CAPABILITIES,
  dreamSettingsReadRequest,
  dreamSettingsWriteRequest,
} from "./dream-capabilities";
export type { DreamSettingsCapability, DreamSettingsRequest } from "./dream-capabilities";

/* ------------------------------------------------------------------------- */
/* Dream: the protocol a shell's dream route validates with                 */
/* ------------------------------------------------------------------------- */

/**
 * The dream protocol's bounds and validators.
 *
 * Dream's route composes its own requests over a sender, so this layer publishes
 * the limits and the pure validators rather than an action: a value the route
 * must refuse is refused here, once, instead of in every shell.
 */
export {
  DREAM_BUDGET_UNSUPPORTED_SENTENCE,
  DREAM_MAX_OVER_BUDGET_APPROVALS,
  DREAM_MAX_SILENCE_MINUTES,
  DREAM_NOTE_MAX_QUEUE,
  DREAM_NOTE_MAX_TEXT_CHARS,
  DREAM_QUEUE_FULL_SENTENCE,
  DREAM_RUN_BUDGET_MAX_TOKENS,
  DREAM_TRANSPORT_FAILED_SENTENCE,
  dreamRuntimeOf,
  validateDreamNoteText,
  validateDreamRunBudget,
  validateDreamSettingsPatch,
} from "./dream";
export { isUsableDreamId } from "./dream-protocol";
export type { DreamLink, DreamResult, DreamScope, DreamSettingsPatch, DreamStatus } from "./dream";

/* ------------------------------------------------------------------------- */
/* MCP servers: one agent's stored server list                               */
/* ------------------------------------------------------------------------- */

/**
 * The stored list read and the whole-list write.
 *
 * A settings surface composes {@link createMcpServers} over its own channel and
 * gets two actions: the list the engine holds for one agent, and the replacement
 * that answers the list as stored. The decoders are exported because a host that
 * has already received a list (from a cache, or another surface) validates it the
 * same way this module does; the env and headers pass through untouched.
 */
export {
  MCP_SERVERS_CAPABILITIES,
  MCP_SERVERS_NAME_MAX_CHARS,
  createMcpServers,
  decodeMcpServers,
  readMcpServerList,
} from "./mcp-servers";
export type {
  McpRemoteServerConfig,
  McpServerConfig,
  McpServersActions,
  McpServersDecoded,
  McpServersFailure,
  McpServersFailureCode,
  McpServersPort,
  McpServersResult,
  McpStdioServerConfig,
} from "./mcp-servers";

/* ------------------------------------------------------------------------- */
/* Hooks configuration: three stored layers, edited by scope                 */
/* ------------------------------------------------------------------------- */

/**
 * The layer read and the whole-layer write.
 *
 * A settings surface composes {@link createHooksConfig} over its own channel and
 * gets two actions: one layer named by scope, and the replacement that answers
 * the layer the engine read back. The scope union is the surface's only selector
 * -- no path is accepted or produced -- and saving is configuration only, so
 * neither action can run a hook.
 */
export {
  HOOKS_CONFIG_CAPABILITIES,
  HOOKS_CONFIG_SCOPES,
  HOOKS_EVENT_KEYS,
  HOOKS_SIMPLE_EVENTS,
  HOOKS_TOOL_EVENTS,
  createHooksConfig,
  decodeHooksLayer,
  isHooksConfigScope,
  readHooksLayerConfig,
} from "./hooks-config";
export type {
  HooksCommandHookConfig,
  HooksConfigActions,
  HooksConfigDecoded,
  HooksConfigFailure,
  HooksConfigFailureCode,
  HooksConfigPort,
  HooksConfigResult,
  HooksConfigScope,
  HooksEventKey,
  HooksHookConfig,
  HooksLayerConfig,
  HooksLayerFailureReason,
  HooksPromptHookConfig,
  HooksSimpleMatcherConfig,
  HooksToolMatcherConfig,
} from "./hooks-config";

/**
 * Sleep-time reflection settings: the read and the patch a `/memory config`
 * surface needs.
 *
 * Two actions cover the two registered capabilities the record has. The read
 * answers the record the engine holds, with the optional members it did not send
 * kept as `null` rather than defaulted; the write sends a patch and then reads
 * the record back, so the value a surface prints as "what the engine holds" is an
 * answer the engine gave after the write and never the request echoed back.
 */
export {
  REFLECTION_MERGE_MODES,
  REFLECTION_SETTINGS_CAPABILITIES,
  REFLECTION_SETTINGS_SCOPES,
  REFLECTION_SCOPE_ID_MAX_LENGTH,
  REFLECTION_TRIGGERS,
  createReflectionSettings,
  decodeReflectionReadReply,
  decodeReflectionSettings,
  decodeReflectionWriteReply,
  readReflectionPatch,
} from "./reflection-settings";
export type {
  ReflectionDecoded,
  ReflectionScope,
  ReflectionSettingsActions,
  ReflectionSettingsFailure,
  ReflectionSettingsFailureReason,
  ReflectionSettingsPatch,
  ReflectionSettingsPort,
  ReflectionSettingsReading,
  ReflectionSettingsResult,
  ReflectionSettingsScope,
  ReflectionTrigger,
  ReflectionWriteReading,
} from "./reflection-settings";

export * from "./workspace-tree";
export {
  CHATGPT_USAGE_MAX_PROVIDER_CHARS,
  CHATGPT_USAGE_TARGETS,
  chatGPTUsageFailureOf,
  createChatGPTUsageReader,
  decodeChatGPTUsageReply,
} from "./chatgpt-usage";
export type {
  ChatGPTUsageDecoded,
  ChatGPTUsageDecodeProblem,
  ChatGPTUsageCreditsReading,
  ChatGPTUsageFailure,
  ChatGPTUsageFailureCode,
  ChatGPTUsageIndividualLimitReading,
  ChatGPTUsagePorts,
  ChatGPTUsageReadRequest,
  ChatGPTUsageReader,
  ChatGPTUsageReading,
  ChatGPTUsageSettled,
  ChatGPTUsageTarget,
  ChatGPTUsageWindowReading,
} from "./chatgpt-usage";
