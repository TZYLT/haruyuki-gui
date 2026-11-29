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
  type ConversationTransport,
  type ConversationTransportProviderProps,
} from "./conversation-transport.js";
export type {
  CompactionTransport,
  ReloadCommandResult,
  ReloadCommandState,
  ReloadTransport,
} from "./conversation-transport.js";
export {
  DRAFT_WRITE_DELAY_MS,
  mergeBlocks,
  useConversationLive,
  type ConversationLive,
  type ConversationLiveOptions,
} from "./pages/conversation-live.js";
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
  parseCompactionEntry,
  type CompactionEntry,
  type CompactionEntryOutcome,
} from "./pages/compaction-entry.js";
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
  navPage,
  patternsPage,
  registerSamplePages,
  SAMPLE_PAGES,
  treePage,
} from "./pages/index.js";
export type {
  PageDefinition,
  PageExtension,
  PageProps,
  PageRegistry,
  PageRegistryHooks,
  PageRequirement,
} from "./types.js";
