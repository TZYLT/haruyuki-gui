/**
 * Public surface of the message Markdown renderer.
 *
 * The block renderer and the prose component are both exported because they have
 * different callers: the dispatcher draws one block, while a test or a preview
 * draws a string. The layer constant is local on purpose -- a module that only
 * forwards other modules owns no behaviour, which is what the repository's
 * ownership rule rejects.
 */

/** Identifies the Markdown renderer in diagnostics. */
export const MARKDOWN_LAYER = "page/message/markdown" as const;

export { MarkdownBlockView } from "./MarkdownBlock.js";
export type { MarkdownBlockViewProps } from "./MarkdownBlock.js";

export {
  MARKDOWN_CSS,
  MARKDOWN_STYLE_ELEMENT_ID,
  MarkdownContent,
  ensureMarkdownStyles,
  isAllowedLink,
} from "./renderer.js";
export type { MarkdownContentProps } from "./renderer.js";

export {
  HIGHLIGHT_CSS,
  HIGHLIGHT_STYLE_ELEMENT_ID,
  codeFigure,
  ensureHighlightStyles,
  fenceLanguage,
  highlightCode,
} from "./highlight.js";
export type { HighlightedCode } from "./highlight.js";

export {
  MATH_CSS,
  MATH_STYLE_ELEMENT_ID,
  ensureMathStyles,
  mathFigure,
  mathPlugin,
} from "./math.js";
