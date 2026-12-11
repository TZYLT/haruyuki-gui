/**
 * Public surface of the recall settings bodies.
 *
 * A shell that wires settings imports the two panels, their hooks, the injected
 * action types and the stylesheet from here rather than reaching into one file.
 * The module is deliberately not added to the page contract's shared export
 * list: this increment owns the body and the host wiring packages own the
 * registration and the export entry, and that split keeps a shared file from
 * being edited by a package that does not own it.
 *
 * The layer constant is local on purpose: a module that only forwards other
 * modules owns no behaviour, which is what the repository's ownership rule
 * rejects.
 */

/** Identifies the recall settings bodies in diagnostics. */
export const SETTINGS_RECALL_LAYER = "page/settings-recall" as const;

export { RecallIndexPanel, type RecallIndexPanelProps } from "./recall-index-panel.js";
export { useRecallIndex, type RecallIndexController } from "./use-recall-index.js";
export {
  commandNotice,
  initialRecallIndexState,
  isBuildRunning,
  isIndexEmpty,
  readStateOf,
  scopeKeyOf,
  type RecallBusy,
  type RecallCommandKind,
  type RecallIndexState,
  type RecallNotice,
  type RecallReadState,
} from "./index-state.js";

export { HiddenRecordsPanel, type HiddenRecordsPanelProps } from "./hidden-records-panel.js";
export { useHiddenRecords, type HiddenRecordsController } from "./use-hidden-records.js";
export {
  HIDDEN_PAGE_STALLED,
  HIDDEN_SCOPE_MISMATCH,
  appendedHiddenListState,
  hiddenListStateOf,
  hiddenTranscriptStateOf,
  initialHiddenRecordsState,
  nextCursorOf,
  type HiddenListState,
  type HiddenPageAppend,
  type HiddenRecordsState,
  type HiddenTargetState,
  type HiddenTranscriptState,
} from "./hidden-records-state.js";
export {
  HIDDEN_ORIGIN_KEYS,
  HIDDEN_RUN_STATUS_KEYS,
  HIDDEN_TARGET_TIME_WINDOW_MS,
  filteredConversations,
  matchesOriginFilter,
  originOf,
  resolveHiddenTarget,
  runStatusKey,
  type HiddenTargetMatch,
  type HiddenTargetMiss,
  type HiddenTargetResolution,
} from "./provenance.js";

export {
  DEFAULT_RECALL_COPY,
  RECALL_COPY_KEYS,
  resolveRecallCopy,
  type RecallCopy,
  type RecallCopyKey,
  type RecallCopyOverrides,
} from "./copy.js";

export {
  SETTINGS_RECALL_CSS,
  SETTINGS_RECALL_STYLE_ELEMENT_ID,
  ensureSettingsRecallStyles,
} from "./styles.js";

export type {
  HiddenConversationOrigin,
  HiddenConversationRecord,
  HiddenConversationSummary,
  HiddenListResult,
  HiddenOriginFilter,
  HiddenReadResult,
  HiddenRecordsActions,
  HiddenRecordsTarget,
  RecallAck,
  RecallActions,
  RecallBuildPhase,
  RecallBuildView,
  RecallCalibrationView,
  RecallDeviceView,
  RecallFailure,
  RecallReadResult,
  RecallScope,
  RecallSpaceView,
  RecallStatusView,
} from "./types.js";
