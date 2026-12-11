/**
 * Public surface of the topic page.
 *
 * A shell that wires the topic page imports the divider, the page body and their
 * types from here rather than reaching into one file, so the way a topic is drawn
 * is a thing somebody chose.
 *
 * The module is deliberately not added to the page contract's shared export list:
 * this increment owns the body and the host wiring packages own the registration
 * and the export entry, and that split keeps a shared file from being edited by a
 * package that does not own it.
 *
 * Two surfaces live here and they are not alternatives: {@link TopicDivider} is
 * the mark a conversation draws between two topics, and {@link TopicPageBody} is
 * the page that lists and writes markers. They share a directory because they
 * share a vocabulary, not a container.
 *
 * The layer constant is local on purpose: a module that only forwards other
 * modules owns no behaviour, which is what the repository's ownership rule
 * rejects.
 */

/** Identifies the topic page in diagnostics. */
export const TOPIC_LAYER = "page/topic" as const;

export { TopicCurrent, TopicDivider } from "./divider.js";
export type { TopicCurrentProps, TopicDividerProps } from "./divider.js";

export { ensureTopicStyles, TOPIC_CSS, TOPIC_STYLE_ELEMENT_ID } from "./styles.js";

export { TopicPageBody } from "./page.js";
export { TopicListView, type TopicListViewProps } from "./list-view.js";
export {
  sameTopicJump,
  topicJumpCandidates,
  topicJumpRequestOfBlock,
  topicJumpRequestOfMarker,
} from "./jump.js";
export { TopicMarkForm, type TopicMarkFormProps } from "./mark-form.js";
export { TopicShowPanel, type TopicShowPanelProps } from "./show-panel.js";
export {
  checkTopicMarkTitle,
  collapseTopicTitle,
  type TopicTitleCheck,
  type TopicTitleProblem,
} from "./validate.js";
export {
  DEFAULT_TOPIC_TRANSLATOR,
  fillTopicTemplate,
  TOPIC_COPY_DEFAULTS,
  TOPIC_COPY_KEYS,
  topicTranslator,
  type TopicCopyKey,
  type TopicCopyValues,
  type TopicTranslator,
} from "./copy.js";
export { authorLabelKey, degradationReasonKey, modeHintKey, modeLabelKey } from "./labels.js";
export {
  ensureTopicPageStyles,
  TOPIC_PAGE_CSS,
  TOPIC_PAGE_STYLE_ELEMENT_ID,
} from "./page-styles.js";
export {
  TOPIC_DEGRADATION_REASONS,
  TOPIC_LIST_MODES,
  TOPIC_MARK_TITLE_MAX,
  type TopicAllMarkerView,
  type TopicAllReadingView,
  type TopicAuthorView,
  type TopicBlockView,
  type TopicBlocksReadingView,
  type TopicContextReadingView,
  type TopicDegradationReason,
  type TopicDegradationView,
  type TopicFailureView,
  type TopicJumpControls,
  type TopicJumpLanding,
  type TopicJumpRequestView,
  type TopicJumpState,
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
  type TopicUnreadableConversationView,
} from "./types.js";
