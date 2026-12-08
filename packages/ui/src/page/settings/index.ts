/**
 * Public surface of the assembled settings page.
 *
 * ## What this module is for
 *
 * Two packages delivered bodies: one for the provider, model, agent and session
 * settings, and one for the recall index and the read-only hidden-record
 * reader. Neither declared a page, because a body does not know what route it
 * answers to. This module is the one place that answers that question: it draws
 * the bodies as one page, declares the single-instance page definition, and
 * publishes the injection, the wording packs and the types a host needs to mount
 * it.
 *
 * ## How a shell wires it in
 *
 * 1. Register the page where the shell builds its page registry, adding its own
 *    placement (a dock host supplies `zone`/`minWidth` on the same object; the
 *    shared definition deliberately names no container).
 * 2. Mount `SettingsPageProvider` above the tree that renders pages, with the
 *    host's `actions`, its optional wording pack, the live `scope` and the
 *    `generation` it tracks. That number is not only the session read's: every
 *    recall and hidden-record action receives it as its final argument, and a new
 *    one makes those sections re-read. The provider is the injection boundary:
 *    see `provider.tsx` for why a missing one throws instead of drawing defaults.
 * 3. Mount `SettingsFirstRunSurface` on the shell's first-run route inside the
 *    same provider. It ends by calling the injected `openComposer`, so setup
 *    hands off to the ordinary conversation composer and never sends a turn.
 *
 * A host that cannot reach the recall index or the hidden-record read omits
 * that group from `actions`; the section is then not drawn at all, rather than
 * drawn disabled or announced as pending.
 *
 * ## Wording
 *
 * No sentence is hard-coded in this module: the packs are built from the shared
 * catalogue for the active locale, and a host-supplied `copy` or `recallCopy`
 * wins wholesale. That is what lets both shells draw the page in the reader's
 * language without either of them authoring the same sentences, and it keeps a
 * locale switch to a re-render.
 *
 * ## What this module deliberately does not do
 *
 * It adds no control, no verb and no sentence of its own beyond the shared
 * packs. The permission tier is the delivered body's decision: it offers an
 * editor only when the pack carries the optional `permissionModeEditor` wording
 * and the engine reports the session unlocked. The shared pack a shell draws
 * does carry that wording, so a shell that supplies nothing offers the tier on
 * an unlocked session; a host that wants the read-only row spreads
 * `DEFAULT_SETTINGS_PAGE_COPY`, which is editor-free by construction. Neither
 * presentation is described here as the finished permission surface.
 *
 * Hosts with one extra surface that belongs inside the settings (the desktop and
 * editor engine-home pickers) pass it as `SettingsPageInjection.engineSection`:
 * the page draws it as the body of the grouped layout's engine route, and states
 * nothing about it. A host that has no engine surface omits it and the route is
 * not offered.
 *
 * The type surface below is deliberately the host's whole view: the actions a
 * host implements, the shapes they carry, and the two copy packs. A shell should
 * never need to import the body packages directly.
 */

/** Identifies the assembled settings page in diagnostics. */
export const SETTINGS_PAGE_LAYER = "page/settings" as const;

export {
  SETTINGS_PAGE_ID,
  SettingsPage,
  settingsPage,
  type SettingsPageParams,
} from "./settings-page.js";
export { SettingsFirstRunSurface } from "./first-run-surface.js";
export {
  SettingsPageProvider,
  useSettingsPageInjection,
  type SettingsPageProviderProps,
} from "./provider.js";
export {
  DEFAULT_SETTINGS_PAGE_COPY,
  resolveSettingsPageCopy,
  SETTINGS_PAGE_COPY_LAYER,
  settingsCopyFor,
  settingsEmbeddingCopy,
  settingsMainCopy,
  settingsRecallCopy,
  type SettingsPageCopyPack,
} from "./copy.js";
export { SETTINGS_PAGE_STYLE_ELEMENT_ID, ensureSettingsPageStyles } from "./styles.js";
export { DisplaySettingsSection } from "./display-section.js";
export { AutostartSection, type AutostartSectionProps } from "./autostart-section.js";
export {
  MCP_SERVERS_SECTION_LAYER,
  McpServersSection,
  type McpServersSectionProps,
} from "./mcp-servers-section.js";
export { HOOKS_SECTION_LAYER, HooksSection, type HooksSectionProps } from "./hooks-section.js";
export {
  EMBEDDING_SECTION_LAYER,
  EmbeddingSettingsSection,
  type EmbeddingSectionProps,
} from "./embedding-section.js";
export { EmbeddingResetBlock, type EmbeddingResetBlockProps } from "./embedding-reset-section.js";
export {
  INITIAL_EMBEDDING_RESET_STATE,
  embeddingResetReducer,
  resetModelOf,
  useEmbeddingReset,
  type EmbeddingResetAction,
  type EmbeddingResetChange,
  type EmbeddingResetController,
  type EmbeddingResetNotice,
  type EmbeddingResetNoticeKind,
  type EmbeddingResetOptions,
  type EmbeddingResetPhase,
  type EmbeddingResetPreview,
  type EmbeddingResetState,
} from "./embedding-reset-state.js";
export {
  DEFAULT_EMBEDDING_COPY,
  EMBEDDING_COPY_KEYS,
  EMBEDDING_COPY_LAYER,
  resolveEmbeddingCopy,
  type EmbeddingCopy,
  type EmbeddingCopyKey,
  type EmbeddingCopyOverrides,
} from "./embedding-copy.js";
export {
  INITIAL_EMBEDDING_STATE,
  embeddingScopeKey,
  embeddingSectionReducer,
  isUnavailable,
  noticeOf,
  useEmbeddingSection,
  type EmbeddingActions,
  type EmbeddingBusy,
  type EmbeddingCalibrationView,
  type EmbeddingConfigReadingView,
  type EmbeddingConfigRowView,
  type EmbeddingConfigView,
  type EmbeddingConfigWriteReadingView,
  type EmbeddingConnectPatchView,
  type EmbeddingConnectReadingView,
  type EmbeddingDeleteReadingView,
  type EmbeddingDeleteRequestView,
  type EmbeddingDeviceView,
  type EmbeddingEndpointView,
  type EmbeddingFailure,
  type EmbeddingNotice,
  type EmbeddingProfileTargetView,
  type EmbeddingProfileView,
  type EmbeddingRead,
  type EmbeddingResetConfirmRequestView,
  type EmbeddingResetFactView,
  type EmbeddingResetRead,
  type EmbeddingResetReadingView,
  type EmbeddingResetRequestView,
  type EmbeddingResetTargetView,
  type EmbeddingReadState,
  type EmbeddingScope,
  type EmbeddingSectionAction,
  type EmbeddingSectionController,
  type EmbeddingSectionState,
  type EmbeddingSelectReadingView,
  type EmbeddingTestReadingView,
} from "./embedding-state.js";
export type {
  AutostartActions,
  AutostartDrawnState,
  AutostartMachineState,
  AutostartReading,
  AutostartState,
} from "./autostart-state.js";
export { normalizeGeneration } from "./contract.js";
export type { SettingsPageActions, SettingsPageInjection } from "./contract.js";

/*
 * The host's action contract, re-exported so a shell implements it from one
 * import. These are type-only: nothing here pulls the body packages into a
 * host's value graph.
 */
export type {
  AgentCreateReply,
  AgentCreateRequest,
  AgentPersonality,
  AgentRow,
  AllowAllNoticeState,
  CredentialField,
  ModelEntry,
  PermissionModeChoice,
  PermissionModeEditorCopy,
  PermissionRuleView,
  ProviderConnectRequest,
  ProviderRow,
  ProviderVerification,
  RuleList,
  SessionCwdWriteRequest,
  SessionModeLock,
  SessionModeWriteRequest,
  SessionReading,
  SessionReadRequest,
  SessionScope,
  SessionToolsetWriteRequest,
  SettingsFailure,
  SettingsFailurePhase,
  SettingsMainActions,
  SettingsMainCopy,
  Settled,
  ToolsetChoice,
  ToolsetList,
} from "../settings-main/index.js";

export type {
  HiddenConversationRecord,
  HiddenConversationSummary,
  HiddenListResult,
  HiddenReadResult,
  HiddenRecordsActions,
  RecallAck,
  RecallActions,
  RecallBuildPhase,
  RecallBuildView,
  RecallCalibrationView,
  RecallCopy,
  RecallDeviceView,
  RecallCopyOverrides,
  RecallFailure,
  RecallReadResult,
  RecallScope,
  RecallSpaceView,
  RecallStatusView,
} from "../settings-recall/index.js";

export { DEFAULT_RECALL_COPY, RECALL_COPY_KEYS } from "../settings-recall/index.js";
export type {
  CompactionReadRequest,
  CompactionScope,
  CompactionSettingsActions,
  CompactionWriteRequest,
} from "./compaction-settings-state.js";
export type { ExperimentSettingsActions } from "./experiment-settings-state.js";
export type { SecretSettingsActions } from "./secret-settings-state.js";
export {
  MCP_SERVERS_STATE_LAYER,
  type McpRemoteServerRow,
  type McpSecretDraft,
  type McpServerDraft,
  type McpServerRow,
  type McpServersActions,
  type McpServersSaveRequest,
  type McpStdioServerRow,
  type McpVisibleSecret,
} from "./mcp-servers-state.js";
export {
  HOOKS_STATE_LAYER,
  type HooksActions,
  type HooksChangeSummary,
  type HooksCommandItem,
  type HooksConfirmRequest,
  type HooksEditorDraft,
  type HooksEntryDraft,
  type HooksEventName,
  type HooksHookDraft,
  type HooksHookItem,
  type HooksLayer,
  type HooksLayerAccess,
  type HooksLayerConfig,
  type HooksPromptItem,
  type HooksSaveRequest,
  type HooksSimpleEntry,
  type HooksToolEntry,
} from "./hooks-state.js";
