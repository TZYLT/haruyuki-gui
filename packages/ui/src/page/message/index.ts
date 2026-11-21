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
export type { MessageBlockListProps, MessageBlockProps } from "./dispatcher.js";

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
