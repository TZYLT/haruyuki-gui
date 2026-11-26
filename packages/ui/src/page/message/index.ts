/**
 * Public surface of the message-block renderers.
 *
 * A page imports the dispatcher from here rather than reaching into one file per
 * block family, so the way a block becomes a renderer is a thing somebody chose
 * rather than whatever internal module happens to be reachable. The layer
 * constant is local on purpose: a module that only forwards other modules owns
 * no behaviour, which is what the repository's ownership rule rejects.
 */

/** Identifies the message-block renderers in diagnostics. */
export const MESSAGE_BLOCKS_LAYER = "page/message" as const;

export { MessageBlock, MessageBlockList } from "./dispatcher.js";
export type {
  MessageBlockListProps,
  MessageBlockProps,
  MessageCollapseProps,
} from "./dispatcher.js";

/**
 * The long-answer rule and the state a pane keeps for it.
 *
 * Published because a page owns the expansion set: the renderer reads it but
 * does not remember it, and a caller that kept its own copy of "more than forty
 * lines collapses" would be a second place the product rule could drift.
 */
export {
  COLLAPSE_LINE_THRESHOLD,
  countContentLines,
  decideCollapse,
  withExpanded,
} from "./collapse.js";
export type { CollapseDecision, CollapseQuery, ExpandedMessageIds } from "./collapse.js";

/**
 * The mark a compaction leaves where it folded the history.
 *
 * Published beside the renderers because a host that composes the page's blocks
 * itself -- an exported transcript, a second pane -- needs the same mark in the
 * same place, and reaching one level below this layer for it would make the
 * wording a thing two modules own.
 */
export { CompactionBoundary } from "./compaction-boundary.js";
export { compactionCutsFor, dividersFor, groupByMessage } from "./grouping.js";
export type { GroupDivider, MessageGroup, TopicBoundary } from "./grouping.js";

/**
 * The Markdown renderer is reachable from here as well as from its own directory.
 *
 * A host that wants to draw a Markdown string without a block around it -- a
 * preview pane, an exported transcript -- should not have to reach two levels
 * below the layer it is asking about, and the prose renderer is part of what this
 * layer promises rather than an implementation detail of `text.tsx`.
 */
export {
  HIGHLIGHT_STYLE_ELEMENT_ID,
  MARKDOWN_STYLE_ELEMENT_ID,
  MarkdownBlockView,
  MarkdownContent,
  ensureMarkdownStyles,
  ensureHighlightStyles,
  fenceLanguage,
  highlightCode,
  isAllowedLink,
} from "./markdown/index.js";
export type {
  HighlightedCode,
  MarkdownBlockViewProps,
  MarkdownContentProps,
} from "./markdown/index.js";
