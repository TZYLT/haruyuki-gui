/**
 * Public surface of the page contract.
 *
 * A page, a host and a test all read the contract from this one entry, so the
 * layer's API is a thing somebody chose rather than whatever happens to be
 * reachable by a deep import. The renderer keeps the same rule one level up in
 * `packages/ui/src/index.ts`; this entry exists because the page half of that
 * surface has its own consumers (the shells' page catalogues) and its own
 * lifetime.
 *
 * `PAGE_LAYER` is a local declaration on purpose: a module that only forwards
 * other modules hides where its behaviour lives, and the ownership gate rejects
 * that shape.
 */

/** Identifies the page layer in diagnostics. */
export const PAGE_LAYER = "page" as const;

export {
  createConversationAttachments,
  type AttachmentPayload,
} from "./pages/conversation-attachments.js";

export { PAGE_IDS, unknownPageDefinitions } from "./contract.js";
export type { PageId } from "./contract.js";
export { PageSurface } from "./PageSurface.js";
export type { PageSurfaceProps } from "./PageSurface.js";
export {
  DEFAULT_DISPLAY_PREFS,
  DisplayPrefsProvider,
  useDisplayPrefs,
  type DisplayPrefs,
  type DisplayPrefsContextValue,
  type DisplayPrefsProviderProps,
} from "./display-prefs.js";
export {
  DEFAULT_RENDER_MATH,
  RenderMathPreference,
  RenderMathProvider,
  useRenderMath,
  useRenderMathPreference,
  type RenderMathPreferenceProps,
  type RenderMathProviderProps,
  type RenderMathReading,
} from "./render-math.js";
export { answeredApprovalUpdate, type AnsweredApproval } from "./approval-blocks.js";
export {
  ConversationFeedProvider,
  UNAVAILABLE_CONVERSATION_FEED,
  useConversationFeed,
  type ConversationFeedProviderProps,
  type ConversationFeedStatus,
  type ConversationFeedValue,
} from "./conversation-feed.js";
export {
  applyUpdate,
  blocksOf,
  EMPTY_LIVE_FEED,
  INITIAL_LIVE_STATE,
  isStreaming,
  hasInFlightTools,
  LiveFeedProvider,
  useLiveFeed,
  type LiveFeedProviderProps,
  type LiveFeedReading,
  type LiveFeedValue,
  type LiveState,
} from "./live-feed.js";
export {
  ConversationTransportProvider,
  UNAVAILABLE_TRANSPORT,
  useConversationTransport,
  type ConversationCommandTransport,
  type ConversationSettingsRoute,
  type ConversationTransport,
  type ConversationTransportProviderProps,
} from "./conversation-transport.js";
export type {
  ConversationModel,
  ConversationModelOption,
  ConversationModelResult,
  ConversationModelTransport,
  ModelEffort,
  ModelSelection,
} from "./conversation-model.js";
export type {
  CompactionTransport,
  ContextLimitTransport,
  ContextLimitWrite,
  ContextLimitWriteResult,
  ContextPendingReply,
  ContextPendingReport,
  ContextPendingTransport,
  ReloadCommandResult,
  ReloadCommandState,
  ReloadTransport,
} from "./conversation-transport.js";
export { conversationCommandScopeKey } from "./pages/conversation-command-run.js";
export type { ConversationCommandScope } from "./pages/conversation-command-run.js";
export {
  TOPIC_COMMAND_USAGE,
  TOPIC_LIST_USAGE,
  TOPIC_MARK_USAGE,
  TOPIC_SEARCH_USAGE,
  parseTopicCommandArgs,
  readTopicListArguments,
  readTopicMarkArguments,
  readTopicSearchKeyword,
  topicListHeading,
  topicListReceipt,
  topicDegradationCaveats,
  topicMarkMissingTitle,
  topicMarkReceipt,
  topicReceiptRowLine,
  topicSearchReceipt,
} from "./conversation-command-topic.js";
export type {
  TopicCommandListMode,
  TopicListArgumentReading,
  TopicMarkArguments,
  TopicMarkReadBack,
  TopicReceiptRow,
} from "./conversation-command-topic.js";
export {
  SEARCH_COMMAND_MODES,
  SEARCH_COMMAND_PATH,
  SEARCH_COMMAND_USAGE,
  SEARCH_COMMAND_WIDENING_REFUSED,
  readSearchCommandArguments,
  searchCommandMatchOf,
  searchCommandReceipt,
} from "./conversation-command-search.js";
export type {
  SearchCommandArgumentReading,
  SearchCommandArguments,
  SearchCommandMatch,
  SearchCommandMode,
  SearchCommandReading,
  SearchCommandRefusal,
  SearchCommandScope,
  SearchCommandText,
} from "./conversation-command-search.js";
export {
  MEMORY_MEMFS_COMMAND_PATH,
  MEMORY_MEMFS_USAGE,
  MEMORY_MEMFS_WORDS,
  MEMORY_REMOTE_COMMAND_PATH,
  MEMORY_REMOTE_NOT_STORED,
  MEMORY_REMOTE_USAGE,
  MEMORY_REMOTE_WORDS,
  MEMORY_STORE_COMMAND_PATHS,
  MEMORY_STORE_CONFIRMED_KINDS,
  isMemoryMemfsWord,
  isMemoryRemoteWord,
  memoryStoreCommandLabel,
  memoryStoreConfirmationOf,
  memoryStoreDeclinedReceipt,
  memoryStorePlanNeedsConfirmation,
  memoryStoreReceipt,
  readMemoryStoreCommandArguments,
} from "./conversation-command-memory-store.js";
export type {
  MemoryMemfsWord,
  MemoryRemoteWord,
  MemoryStoreCommandReading,
  MemoryStoreConfirmationFacts,
  MemoryStorePlan,
} from "./conversation-command-memory-store.js";
export {
  DREAM_CONFIG_PATH,
  DREAM_CONFIG_USAGE,
  dreamConfigHeldValue,
  dreamConfigReadBackAgrees,
  dreamConfigReadReceipt,
  dreamConfigRecordLines,
  dreamConfigWriteReceipt,
  readDreamConfigArguments,
} from "./conversation-command-dream-config.js";
export type {
  DreamConfigHeldValue,
  DreamConfigPlan,
  DreamConfigReadBack,
  DreamConfigWriteReceiptInput,
} from "./conversation-command-dream-config.js";
export {
  createDomainActionCatalog,
  DOMAIN_ACTION_KINDS,
  readDomainAction,
  type DomainAction,
  type DomainActionCatalog,
  type DomainActionEntry,
  type DomainActionGroup,
  type DomainActionKind,
  type DomainActionReading,
} from "./pages/domain-actions.js";
export {
  DRAFT_WRITE_DELAY_MS,
  useConversationLive,
  type ConversationLive,
  type ConversationLiveOptions,
} from "./pages/conversation-live.js";
export { mergeBlocks } from "./pages/conversation-history-live.js";
export { MessageBlock, MessageBlockList } from "./message/index.js";
export {
  Composer,
  COMPOSER_MAX_ROWS,
  type ComposerProps,
  type ComposerState,
} from "./composer/index.js";
export {
  createScrollFollower,
  FOLLOW_THRESHOLD_PX,
  type FollowState,
  type ScrollFollower,
  type ScrollTarget,
} from "./scroll-follow.js";
export {
  useComposerState,
  type ComposerController,
  type ComposerNotice,
  type SendOutcome,
  type UseComposerStateOptions,
} from "./use-composer.js";
export { createPageRegistry } from "./registry.js";
export { useSessionView, type SessionFacts, type SessionViewSource } from "./session-facts.js";
export {
  SubagentAnchor,
  TranscriptOverlay,
  type SubagentAnchorProps,
  type TranscriptOverlayProps,
  type TranscriptRun,
  type TranscriptState,
} from "./subagent/index.js";
export { TopicDivider, type TopicDividerProps } from "./topic/index.js";
export {
  ConversationReminderSurface,
  ReminderPreferenceProvider,
  SystemReminderPreference,
  useReminderPreferenceReading,
  type ConversationReminderSurfaceProps,
  type ReminderPreferenceProviderProps,
  type ReminderPreferenceReading,
  type SystemReminderPreferenceProps,
} from "./pages/system-reminder.js";
export { parseCompactionEntry, type CompactionEntry } from "./pages/compaction-entry.js";
export {
  COMPACTION_PANEL_LAYER,
  CompactionPanel,
  type CompactionPanelProps,
} from "./compaction/index.js";
export {
  createDraftShare,
  DRAFTS_LAYER,
  DraftShareProvider,
  useDraft,
  useDraftShare,
  useOptionalDraftShare,
  type DraftShare,
  type DraftShareProviderProps,
  type DraftValue,
} from "./drafts/index.js";
export {
  conversationPage,
  dreamPage,
  memoryPage,
  navPage,
  patternsPage,
  registerSamplePages,
  SAMPLE_PAGES,
  schedulePage,
  searchPage,
  topicsPage,
  treePage,
} from "./pages/index.js";

/*
 * The domain page bodies.
 *
 * A shell that mounts one of these pages needs the body and the vocabulary its
 * props are written in: the search reading, the schedule task, the memory
 * injection, the topic list and the dream outcome. They are published here, and
 * so through the package entry, rather than reached by a deep path, so a shell
 * and the page it draws can move independently.
 *
 * Only the page's public contract is forwarded. Its stylesheet, its validation
 * helpers and its copy tables stay in the page's own directory: a host injects
 * wording and does not edit either, and a `t` typed by the key unions below is
 * the whole translation surface a host is meant to use.
 *
 * No name here collides with an existing export of this entry: every page
 * prefixes its own vocabulary, and `TopicDivider` was already published above.
 */
export {
  SearchPageBody,
  type SearchMessageKey,
  type SearchPageAgentChoices,
  type SearchPageAgentOption,
  type SearchPageBodyProps,
  type SearchPageCoverage,
  type SearchPageCoverageFailure,
  type SearchPageFailure,
  type SearchPageFailureKind,
  type SearchPageHit,
  type SearchPageReading,
  type SearchPageRequest,
  type SearchPageState,
  type SearchTranslate,
} from "./search/index.js";

export {
  SchedulePageBody,
  type SchedulePageActions,
  type SchedulePageBodyProps,
  type SchedulePageCreateAnswer,
  type SchedulePageCreateIssue,
  type SchedulePageDeleteReceipt,
  type SchedulePageFailure,
  type SchedulePageFailureCode,
  type SchedulePageKey,
  type SchedulePageNextRun,
  type SchedulePageOperation,
  type SchedulePagePauseReason,
  type SchedulePagePermission,
  type SchedulePageReadInput,
  type SchedulePageReadback,
  type SchedulePageResult,
  type SchedulePageRunEntry,
  type SchedulePageRunOutcome,
  type SchedulePageRunPage,
  type SchedulePageRunQuery,
  type SchedulePageStatus,
  type SchedulePageTarget,
  type SchedulePageTask,
  type SchedulePageTaskType,
  type SchedulePageTranslate,
  type SchedulePageTriggerOutcome,
  type SchedulePageValues,
  type SchedulePageWriteReceipt,
} from "./schedule/index.js";

export {
  createMemoryTranslator,
  MemoryGraphPanel,
  MemoryPage,
  memoryGraphStateOf,
  memoryFileStateOf,
  memoryHistoryStateOf,
  memoryLifecycleFactsOf,
  memoryListStateOf,
  memoryScopeKeyOf,
  type MemoryAck,
  type MemoryCommit,
  type MemoryCopyKey,
  type MemoryFailure,
  type MemoryFailureKind,
  type MemoryFileContent,
  type MemoryFileEntry,
  type MemoryFileResult,
  type MemoryFileState,
  type MemoryGraph,
  type MemoryGraphLink,
  type MemoryGraphMissing,
  type MemoryGraphNode,
  type MemoryGraphReading,
  type MemoryGraphRefusal,
  type MemoryGraphState,
  type MemoryHistoryResult,
  type MemoryHistoryState,
  type MemoryLink,
  type MemoryListReading,
  type MemoryListResult,
  type MemoryListState,
  type MemoryPageInjection,
  type MemoryPageProps,
  type MemoryLifecycleActions,
  type MemoryLifecycleFailure,
  type MemoryLifecycleFailureCode,
  type MemoryLifecycleFacts,
  type MemoryLifecycleNotice,
  type MemoryLifecycleOutcome,
  type MemoryLifecycleResult,
  type MemoryLifecycleState,
  type MemoryLifecycleVerb,
  type MemoryReadActions,
  type MemoryRemoteView,
  type MemoryResetPlanResult,
  type MemoryResetPlanView,
  type MemoryScope,
  type MemoryTranslator,
  type MemoryUnavailableFeature,
  type MemoryWriteActions,
} from "./memory/index.js";

export {
  DreamPage,
  type DreamCopyKey,
  type DreamCopyValues,
  type DreamFailureKind,
  type DreamFailureView,
  type DreamInstantFormatter,
  type DreamLastRunView,
  type DreamNoteView,
  type DreamOutcome,
  type DreamPageActions,
  type DreamPageProps,
  type DreamReading,
  type DreamRunReceipt,
  type DreamRunningView,
  type DreamSettingsPatch,
  type DreamSettingsView,
  type DreamStatusView,
  type DreamTranslate,
} from "./dream/index.js";

export {
  TopicPageBody,
  type TopicAllMarkerView,
  type TopicAllReadingView,
  type TopicAuthorView,
  type TopicBlockView,
  type TopicBlocksReadingView,
  type TopicContextReadingView,
  type TopicCopyKey,
  type TopicCopyValues,
  type TopicDegradationReason,
  type TopicDegradationView,
  type TopicFailureView,
  type TopicListMode,
  type TopicListReadingView,
  type TopicListState,
  type TopicMarkControls,
  type TopicMarkRequestView,
  type TopicMarkState,
  type TopicMarkerView,
  type TopicPageBodyProps,
  type TopicShowControls,
  type TopicShowRequestView,
  type TopicShowState,
  type TopicShowTargetView,
  type TopicShowView,
  type TopicTranslator,
  type TopicUnreadableConversationView,
} from "./topic/index.js";

export {
  CONTEXT_PAGE_LAYER,
  CONTEXT_PAGE_ID,
  CONTEXT_PAGE_STYLE_ELEMENT_ID,
  CONTEXT_PART_NAMES,
  ContextPage,
  ContextPageProvider,
  contextInstanceKey,
  contextPage,
  ensureContextPageStyles,
  partFigure,
  partShareOf,
  readUsageReply,
  readUsageSnapshot,
  shareToShow,
  usagePresentationOf,
  usageTotalOf,
  useContextPageInjection,
  type ContextCompactionEntry,
  type ContextConversation,
  type ContextPageInjection,
  type ContextPageParams,
  type ContextPageProviderProps,
  type ContextPageView,
  type ContextPartName,
  type ContextPartsReading,
  type ContextReading,
  type UsageCounterReading,
  type UsagePresentation,
  type UsageSnapshot,
  type UsageState,
} from "./context/index.js";
export {
  AutostartSection,
  DEFAULT_EMBEDDING_COPY,
  DEFAULT_RECALL_COPY,
  DEFAULT_SETTINGS_PAGE_COPY,
  EMBEDDING_COPY_KEYS,
  EMBEDDING_COPY_LAYER,
  EMBEDDING_SECTION_LAYER,
  embeddingScopeKey,
  embeddingResetReducer,
  embeddingSectionReducer,
  EmbeddingResetBlock,
  EmbeddingSettingsSection,
  ensureSettingsPageStyles,
  INITIAL_EMBEDDING_RESET_STATE,
  INITIAL_EMBEDDING_STATE,
  resetModelOf,
  useEmbeddingReset,
  isUnavailable,
  noticeOf,
  resolveEmbeddingCopy,
  settingsEmbeddingCopy,
  useEmbeddingSection,
  normalizeGeneration,
  RECALL_COPY_KEYS,
  resolveSettingsPageCopy,
  SETTINGS_PAGE_COPY_LAYER,
  SETTINGS_PAGE_ID,
  SETTINGS_PAGE_LAYER,
  SETTINGS_PAGE_STYLE_ELEMENT_ID,
  settingsCopyFor,
  settingsMainCopy,
  settingsPage,
  settingsRecallCopy,
  SettingsFirstRunSurface,
  SettingsPage,
  SettingsPageProvider,
  useSettingsPageInjection,
  type AgentCreateReply,
  type AgentCreateRequest,
  type AgentPersonality,
  type AgentRow,
  type AllowAllNoticeState,
  type AutostartActions,
  type AutostartDrawnState,
  type AutostartMachineState,
  type AutostartReading,
  type AutostartSectionProps,
  type AutostartState,
  type CredentialField,
  type EmbeddingActions,
  type EmbeddingBusy,
  type EmbeddingCalibrationView,
  type EmbeddingConfigReadingView,
  type EmbeddingConfigRowView,
  type EmbeddingConfigView,
  type EmbeddingConfigWriteReadingView,
  type EmbeddingConnectPatchView,
  type EmbeddingConnectReadingView,
  type EmbeddingCopy,
  type EmbeddingCopyKey,
  type EmbeddingCopyOverrides,
  type EmbeddingDeleteReadingView,
  type EmbeddingDeleteRequestView,
  type EmbeddingDeviceView,
  type EmbeddingEndpointView,
  type EmbeddingFailure,
  type EmbeddingNotice,
  type EmbeddingProfileTargetView,
  type EmbeddingProfileView,
  type EmbeddingRead,
  type EmbeddingResetAction,
  type EmbeddingResetBlockProps,
  type EmbeddingResetChange,
  type EmbeddingResetConfirmRequestView,
  type EmbeddingResetController,
  type EmbeddingResetFactView,
  type EmbeddingResetNotice,
  type EmbeddingResetNoticeKind,
  type EmbeddingResetOptions,
  type EmbeddingResetPhase,
  type EmbeddingResetPreview,
  type EmbeddingResetRead,
  type EmbeddingResetReadingView,
  type EmbeddingResetRequestView,
  type EmbeddingResetState,
  type EmbeddingResetTargetView,
  type EmbeddingReadState,
  type EmbeddingScope,
  type EmbeddingSectionAction,
  type EmbeddingSectionController,
  type EmbeddingSectionProps,
  type EmbeddingSectionState,
  type EmbeddingSelectReadingView,
  type EmbeddingTestReadingView,
  type HiddenConversationRecord,
  type HiddenConversationSummary,
  type HiddenListResult,
  type HiddenReadResult,
  type HiddenRecordsActions,
  type ModelEntry,
  type PermissionModeChoice,
  type PermissionModeEditorCopy,
  type PermissionRuleView,
  type ProviderConnectRequest,
  type ProviderRow,
  type ProviderVerification,
  type RecallAck,
  type RecallActions,
  type RecallBuildPhase,
  type RecallBuildView,
  type RecallCalibrationView,
  type RecallCopy,
  type RecallDeviceView,
  type RecallCopyOverrides,
  type RecallFailure,
  type RecallReadResult,
  type RecallScope,
  type RecallSpaceView,
  type RecallStatusView,
  type RuleList,
  type SessionCwdWriteRequest,
  type SessionModeLock,
  type SessionModeWriteRequest,
  type SessionReading,
  type SessionReadRequest,
  type SessionScope,
  type SessionToolsetWriteRequest,
  type SettingsFailure,
  type SettingsFailurePhase,
  type SettingsMainActions,
  type SettingsMainCopy,
  type SettingsPageActions,
  type SettingsPageCopyPack,
  type SettingsPageInjection,
  type SettingsPageParams,
  type SettingsPageProviderProps,
  type Settled,
  type ToolsetChoice,
  type ToolsetList,
} from "./settings/index.js";
export {
  autostartStateText,
  autostartStatusOutcome,
  autostartWriteOutcome,
  readScheduleAutostartPlan,
  SCHEDULE_AUTOSTART_PATH,
  SCHEDULE_AUTOSTART_USAGE,
} from "./schedule-autostart-command.js";
export type {
  ScheduleAutostartOutcome,
  ScheduleAutostartPlan,
  ScheduleAutostartWord,
} from "./schedule-autostart-command.js";
export type {
  PageDefinition,
  PageExtension,
  PageProps,
  PageRegistry,
  PageRegistryHooks,
  PageRequirement,
} from "./types.js";
